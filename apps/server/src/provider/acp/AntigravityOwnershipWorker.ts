// oxlint-disable effecttsgo/node-builtin-import -- Dedicated read-only Node worker, also embedded in the CLI.
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeURL from "node:url";
import * as NodeWorkerThreads from "node:worker_threads";
import { normalizeUuid, UUID_GLOBAL_PATTERN } from "./AntigravityConversationId.ts";

const BLOB_HASH_PATTERN = /^[a-f0-9]{64}$/;
const BRAIN_IMAGE_PATH_PATTERN =
  /(?:file:\/\/\/?|\/|[A-Za-z]:[\\/])[^\s"'<>\\|]*antigravity-acp[\\/]brain[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[\\/][^\s"'<>|]+\.(?:png|jpe?g|webp|gif|avif|bmp)/gi;

const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);
const IDLE_PROVIDER_THREAD_STATUSES = new Set([
  "idle",
  "stopped",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);
const REQUIRED_OWNERSHIP_TABLES = [
  "orchestration_v2_projection_threads",
  "orchestration_v2_projection_provider_threads",
  "orchestration_v2_projection_provider_sessions",
  "orchestration_v2_projection_runs",
  "orchestration_v2_projection_runtime_requests",
  "orchestration_v2_projection_subagents",
  "orchestration_v2_effect_outbox",
] as const;

interface ThreadRecord {
  readonly threadId: string;
  readonly deletedAt: string | null;
  readonly archivedAt: string | null;
  readonly pinnedAt: string | null;
  readonly settledAt: string | null;
  readonly settledOverride: string | null;
  readonly snoozedUntilMs: number | null;
  readonly updatedAtMs: number;
}

export interface DatabaseOwnershipSnapshot {
  readonly threads: ReadonlyMap<string, ThreadRecord>;
  readonly conversationToThreads: ReadonlyMap<string, ReadonlySet<string>>;
  readonly runtimeProtectedThreads: ReadonlySet<string>;
  readonly unsnapshottedImagesByConversation: ReadonlyMap<string, number>;
}

function parseTimestampMs(value: unknown): number {
  if (typeof value !== "string" || value.trim().length === 0) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractNativeId(value: unknown): string | null {
  if (typeof value === "string") return normalizeUuid(value);
  if (value !== null && typeof value === "object" && "nativeId" in value) {
    const nativeId = (value as { readonly nativeId?: unknown }).nativeId;
    if (typeof nativeId === "string") return normalizeUuid(nativeId);
  }
  return null;
}

function parseJsonObject(raw: unknown, context: string): Record<string, unknown> {
  if (typeof raw !== "string") {
    throw new Error(`Expected JSON string for ${context}`);
  }
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object for ${context}`);
  }
  return parsed as Record<string, unknown>;
}

function normalizeMediaReferencePath(raw: string): string | null {
  let candidate = raw.trim();
  if (candidate.length === 0 || candidate.includes("\0")) return null;
  if (/^file:/i.test(candidate)) {
    try {
      candidate = NodeURL.fileURLToPath(candidate);
    } catch {
      return null;
    }
  } else {
    candidate = candidate.replace(/^\/{2,}/, "/");
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep literal path if it contains unescaped percent signs.
    }
  }
  return NodePath.resolve(candidate);
}

function sha256Hex(value: string): string {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

async function hasValidMediaSnapshot(
  mediaSnapshotsDir: string,
  candidatePaths: ReadonlyArray<string>,
): Promise<boolean> {
  const indexDir = NodePath.join(mediaSnapshotsDir, "index");
  const blobsDir = NodePath.join(mediaSnapshotsDir, "blobs");
  for (const candidatePath of candidatePaths) {
    const hash = sha256Hex(candidatePath);
    const indexPath = NodePath.join(indexDir, `${hash}.json`);
    const raw = await NodeFSP.readFile(indexPath, "utf8").catch(() => undefined);
    if (raw === undefined) continue;
    try {
      const parsed = JSON.parse(raw) as { readonly blobHash?: unknown };
      if (typeof parsed.blobHash !== "string" || !BLOB_HASH_PATTERN.test(parsed.blobHash)) {
        continue;
      }
      const blobStat = await NodeFSP.stat(NodePath.join(blobsDir, parsed.blobHash)).catch(
        () => undefined,
      );
      if (blobStat?.isFile()) return true;
    } catch {
      continue;
    }
  }
  return false;
}

function queryRows<Row>(db: NodeSqlite.DatabaseSync, sql: string): ReadonlyArray<Row> {
  return db.prepare(sql).all() as unknown as ReadonlyArray<Row>;
}

// Keep each SQLite read short, even when the LIKE matches nothing. Each page
// releases its WAL snapshot before the potentially expensive path matching.
function* mediaPages(db: NodeSqlite.DatabaseSync, table: string) {
  const bounds = db.prepare(
    `SELECT (SELECT min(rowid) FROM ${table}) AS first, (SELECT max(rowid) FROM ${table}) AS last`,
  );
  bounds.setReadBigInts(true);
  const { first, last } = bounds.get() as { first: bigint | null; last: bigint | null };
  if (first === null || last === null) return;
  const page = db.prepare(`
    SELECT i.rowid AS id, CASE WHEN t.thread_id IS NOT NULL AND t.deleted_at IS NULL
      AND i.payload_json LIKE '%antigravity-acp%brain%' THEN i.payload_json END AS payload
    FROM ${table} i LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = i.thread_id
    WHERE i.rowid BETWEEN ? AND ? ORDER BY i.rowid LIMIT 512
  `);
  page.setReadBigInts(true);
  let next = first;
  while (next <= last) {
    const rows = page.all(next, last) as { id: bigint; payload: string | null }[];
    if (!rows.length) break;
    next = rows[rows.length - 1]!.id + 1n;
    yield rows;
  }
}

// A startup recovery write may race the first pages. A fresh pass is safe
// without pinning the WAL for the whole scan. Bound wasted work on a busy DB.
const RETRY_DELAY_MS = 1000;
const RESTART_WINDOW_MS = 5000;

async function readMediaReferences(db: NodeSqlite.DatabaseSync, tables: ReadonlySet<string>) {
  const version = db.prepare("PRAGMA data_version");
  const restartUntil = performance.now() + RESTART_WINDOW_MS;
  scan: while (true) {
    const initial = version.get()!.data_version;
    const isCurrent = () => version.get()!.data_version === initial;
    const referencedImagesByConversation = new Map<string, Set<string>>();
    for (const table of [
      "orchestration_v2_projection_turn_items",
      "orchestration_v2_projection_messages",
    ]) {
      if (!tables.has(table)) continue;
      for (const rows of mediaPages(db, table)) {
        if (performance.now() < restartUntil && !isCurrent()) {
          // Recovery often commits several batches in quick succession.
          await NodeTimersPromises.setTimeout(RETRY_DELAY_MS);
          continue scan;
        }
        for (const { payload } of rows) {
          if (payload === null) continue;
          for (const match of payload.matchAll(BRAIN_IMAGE_PATH_PATTERN)) {
            const rawPath = match[0];
            const conversationId = match[1] ? normalizeUuid(match[1]) : null;
            if (conversationId === null) continue;
            const normalized = normalizeMediaReferencePath(rawPath);
            if (normalized === null) continue;
            const set = referencedImagesByConversation.get(conversationId) ?? new Set<string>();
            set.add(normalized);
            referencedImagesByConversation.set(conversationId, set);
          }
        }
      }
    }
    return { referencedImagesByConversation, isCurrent };
  }
}

async function readDatabaseOwnershipSnapshot(
  db: NodeSqlite.DatabaseSync,
  mediaSnapshotsDir: string,
) {
  const existingTables = new Set<string>();
  for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    if (row !== null && typeof row === "object" && typeof row.name === "string") {
      existingTables.add(row.name);
    }
  }
  const missingTables = REQUIRED_OWNERSHIP_TABLES.filter((table) => !existingTables.has(table));
  if (missingTables.length > 0) {
    throw new Error(`Missing required ownership tables: ${missingTables.join(", ")}`);
  }

  const { referencedImagesByConversation, isCurrent } = await readMediaReferences(
    db,
    existingTables,
  );

  // Check live ownership after the long media scan, so work resumed during it
  // cannot be reclaimed on the strength of an old idle status.
  db.exec("BEGIN DEFERRED");
  const threads = new Map<string, ThreadRecord>();
  const conversationToThreads = new Map<string, Set<string>>();
  const runtimeProtectedThreads = new Set<string>();

  const bindConversation = (conversationId: string, threadId: string) => {
    const set = conversationToThreads.get(conversationId) ?? new Set<string>();
    set.add(threadId);
    conversationToThreads.set(conversationId, set);
  };

  for (const row of queryRows<{
    readonly thread_id: string;
    readonly deleted_at: string | null;
    readonly updated_at: string | null;
    readonly archived_at: string | null;
    readonly payload_json: string;
  }>(
    db,
    "SELECT thread_id, deleted_at, updated_at, archived_at, payload_json FROM orchestration_v2_projection_threads",
  )) {
    const payload = parseJsonObject(
      row.payload_json,
      `orchestration_v2_projection_threads(${row.thread_id})`,
    );
    const deletedAt =
      row.deleted_at ?? (typeof payload.deletedAt === "string" ? payload.deletedAt : null);
    const archivedAt =
      row.archived_at ?? (typeof payload.archivedAt === "string" ? payload.archivedAt : null);
    const pinnedAt = typeof payload.pinnedAt === "string" ? payload.pinnedAt : null;
    const settledAt = typeof payload.settledAt === "string" ? payload.settledAt : null;
    const settledOverride =
      typeof payload.settledOverride === "string" ? payload.settledOverride : null;
    const snoozedUntilRaw = parseTimestampMs(payload.snoozedUntil);
    const updatedAtMs = Math.max(
      parseTimestampMs(row.updated_at),
      parseTimestampMs(payload.updatedAt),
      parseTimestampMs(payload.lastVisitedAt),
      parseTimestampMs(payload.createdAt),
      parseTimestampMs(payload.unsettledAt),
      parseTimestampMs(payload.settledAt),
      parseTimestampMs(payload.latestUserMessageAt),
      parseTimestampMs(payload.latestRunCompletedAt),
    );
    threads.set(row.thread_id, {
      threadId: row.thread_id,
      deletedAt,
      archivedAt,
      pinnedAt,
      settledAt,
      settledOverride,
      snoozedUntilMs: snoozedUntilRaw > 0 ? snoozedUntilRaw : null,
      updatedAtMs,
    });
  }

  for (const row of queryRows<{ readonly thread_id: string; readonly status: string }>(
    db,
    "SELECT DISTINCT thread_id, status FROM orchestration_v2_projection_runs",
  )) {
    if (!TERMINAL_RUN_STATUSES.has(row.status)) {
      runtimeProtectedThreads.add(row.thread_id);
    }
  }

  for (const row of queryRows<{ readonly thread_id: string }>(
    db,
    "SELECT DISTINCT thread_id FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending'",
  )) {
    runtimeProtectedThreads.add(row.thread_id);
  }

  for (const row of queryRows<{ readonly thread_id: string }>(
    db,
    "SELECT DISTINCT thread_id FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running') AND thread_id IS NOT NULL",
  )) {
    runtimeProtectedThreads.add(row.thread_id);
  }

  for (const row of queryRows<{
    readonly provider_session_id: string;
    readonly thread_id: string | null;
    readonly payload_json: string;
  }>(
    db,
    "SELECT provider_session_id, thread_id, payload_json FROM orchestration_v2_projection_provider_sessions WHERE provider = 'antigravity' OR lower(provider) LIKE '%antigravity%'",
  )) {
    const payload = parseJsonObject(
      row.payload_json,
      `orchestration_v2_projection_provider_sessions(${row.provider_session_id})`,
    );
    const threadId =
      row.thread_id ?? (typeof payload.threadId === "string" ? payload.threadId : null);
    const status = typeof payload.status === "string" ? payload.status : "";
    if (threadId !== null && status !== "stopped" && status !== "error") {
      runtimeProtectedThreads.add(threadId);
    }
  }

  for (const row of queryRows<{
    readonly provider_thread_id: string;
    readonly thread_id: string | null;
    readonly payload_json: string;
  }>(
    db,
    "SELECT provider_thread_id, thread_id, payload_json FROM orchestration_v2_projection_provider_threads WHERE json_extract(payload_json, '$.driver') = 'antigravity' OR lower(provider_thread_id) LIKE '%antigravity%'",
  )) {
    const payload = parseJsonObject(
      row.payload_json,
      `orchestration_v2_projection_provider_threads(${row.provider_thread_id})`,
    );
    const threadId =
      row.thread_id ?? (typeof payload.appThreadId === "string" ? payload.appThreadId : null);
    if (threadId === null) {
      throw new Error(`Provider thread ${row.provider_thread_id} has no owning thread_id`);
    }
    const status = typeof payload.status === "string" ? payload.status : "";
    if (status.length > 0 && !IDLE_PROVIDER_THREAD_STATUSES.has(status)) {
      runtimeProtectedThreads.add(threadId);
    }
    if (
      Array.isArray(payload.pendingBackgroundTasks) &&
      payload.pendingBackgroundTasks.length > 0
    ) {
      runtimeProtectedThreads.add(threadId);
    }
    for (const candidate of [payload.nativeThreadRef, payload.nativeConversationHeadRef]) {
      const nativeId = extractNativeId(candidate);
      if (nativeId !== null) bindConversation(nativeId, threadId);
    }
  }

  for (const row of queryRows<{ readonly thread_id: string; readonly payload_json: string }>(
    db,
    "SELECT thread_id, payload_json FROM orchestration_v2_projection_subagents WHERE payload_json LIKE '%antigravity%' OR payload_json LIKE '%swarm%' OR payload_json LIKE '%brain%'",
  )) {
    const payload = parseJsonObject(
      row.payload_json,
      `orchestration_v2_projection_subagents(${row.thread_id})`,
    );
    const status = typeof payload.status === "string" ? payload.status : "";
    if (
      status.length > 0 &&
      !TERMINAL_RUN_STATUSES.has(status) &&
      status !== "idle" &&
      status !== "stopped"
    ) {
      runtimeProtectedThreads.add(row.thread_id);
    }
    for (const match of row.payload_json.matchAll(UUID_GLOBAL_PATTERN)) {
      const uuid = normalizeUuid(match[0]);
      if (uuid !== null) bindConversation(uuid, row.thread_id);
    }
  }

  if (existingTables.has("provider_session_runtime")) {
    for (const row of queryRows<{
      readonly thread_id: string;
      readonly resume_cursor_json: string | null;
    }>(
      db,
      "SELECT thread_id, resume_cursor_json FROM provider_session_runtime WHERE lower(provider_name) LIKE '%antigravity%' OR lower(adapter_key) LIKE '%antigravity%'",
    )) {
      if (typeof row.resume_cursor_json === "string") {
        for (const match of row.resume_cursor_json.matchAll(UUID_GLOBAL_PATTERN)) {
          const uuid = normalizeUuid(match[0]);
          if (uuid !== null) bindConversation(uuid, row.thread_id);
        }
      }
    }
  }

  db.exec("COMMIT");
  const unsnapshottedImagesByConversation = new Map<string, number>();
  for (const [conversationId, imagePaths] of referencedImagesByConversation) {
    let unsnapshotted = 0;
    for (const imagePath of imagePaths) {
      const real = await NodeFSP.realpath(imagePath).catch(() => undefined);
      if (real === undefined) continue;
      const info = await NodeFSP.lstat(real).catch(() => undefined);
      if (info === undefined || !info.isFile()) continue;
      const candidates = real === imagePath ? [imagePath] : [imagePath, real];
      if (!(await hasValidMediaSnapshot(mediaSnapshotsDir, candidates))) {
        unsnapshotted += 1;
      }
    }
    if (unsnapshotted > 0) {
      unsnapshottedImagesByConversation.set(conversationId, unsnapshotted);
    }
  }

  return {
    isCurrent,
    snapshot: {
      threads,
      conversationToThreads,
      runtimeProtectedThreads,
      unsnapshottedImagesByConversation,
    } satisfies DatabaseOwnershipSnapshot,
  };
}

export interface OwnershipInput {
  readonly dbPath: string;
  readonly mediaSnapshotsDir: string;
}

const { parentPort, workerData } = NodeWorkerThreads;
if (!parentPort) throw new Error("Antigravity ownership scan requires a worker thread");
const { dbPath, mediaSnapshotsDir } = workerData as OwnershipInput;
const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
try {
  db.exec("PRAGMA busy_timeout = 1000");
  // data_version is connection-local. Retain this read-only handle (without a
  // transaction) until apply finishes, so changes even to an already scanned
  // media page invalidate the plan before removal.
  const { snapshot, isCurrent } = await readDatabaseOwnershipSnapshot(db, mediaSnapshotsDir);
  const requests = NodeEvents.EventEmitter.on(parentPort, "message", { close: ["close"] });
  parentPort.postMessage(snapshot, []);
  for await (const [request] of requests) {
    if (request === "close") break;
    parentPort.postMessage(isCurrent(), []);
  }
} finally {
  db.close();
}
