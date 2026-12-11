// @effect-diagnostics nodeBuiltinImport:off -- read-only node:sqlite, symlink-safe lstat/realpath, and lsof process guards.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { antigravityManagedPath, antigravityProfileRoot } from "./AntigravityProfilePaths.ts";

const DAY_MS = 86_400_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_GLOBAL_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const BLOB_HASH_PATTERN = /^[a-f0-9]{64}$/;
const BRAIN_IMAGE_PATH_PATTERN =
  /(?:file:\/\/\/?|\/|[A-Za-z]:[\\/])[^\s"'<>\\|]*antigravity-acp[\\/]brain[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[\\/][^\s"'<>|]+\.(?:png|jpe?g|webp|gif|avif|bmp)/gi;

const CONVERSATION_FILE_SUFFIXES = [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"] as const;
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

export const DEFAULT_ANTIGRAVITY_RETENTION_DAYS = 14;
export const DEFAULT_ANTIGRAVITY_DAILY_MAX_REMOVALS = 64;

export class AntigravityRetentionDbError extends Schema.TaggedError<AntigravityRetentionDbError>()(
  "AntigravityRetentionDbError",
  {
    dbPath: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return `Antigravity retention aborted (fail-closed): ${this.reason}`;
  }
}

export type AntigravityRetentionProtectReason =
  | "open-by-process"
  | "pinned"
  | "active-runtime"
  | "active-thread"
  | "hot-window"
  | "unsnapshotted-media"
  | "unknown-ownership"
  | "linked-protected";

export type AntigravityRetentionReclaimCategory =
  | "deleted-thread"
  | "archived-thread"
  | "settled-thread"
  | "orphan";

export type AntigravityRetentionDecision =
  | {
      readonly action: "protected";
      readonly reason: AntigravityRetentionProtectReason;
    }
  | {
      readonly action: "kept";
      readonly category: AntigravityRetentionReclaimCategory;
      readonly reason: "within-budget" | "deferred-by-limit";
    }
  | {
      readonly action: "reclaim";
      readonly category: AntigravityRetentionReclaimCategory;
    };

export interface AntigravityRetentionPolicy {
  readonly retainDays: number;
  readonly maxBytes: number | null;
  readonly maxRemovals: number | null;
}

export interface AntigravityRetentionPolicyInput {
  readonly retainDays?: number;
  readonly maxBytes?: number | null;
  readonly maxRemovals?: number | null;
}

export interface AntigravityConversationPlanEntry {
  readonly profileKey: string;
  readonly profileRoot: string;
  readonly conversationId: string;
  readonly totalBytes: number;
  readonly brainBytes: number;
  readonly conversationBytes: number;
  readonly annotationBytes: number;
  readonly lastActivityMs: number;
  readonly ageDays: number;
  readonly owningThreadIds: ReadonlyArray<string>;
  readonly unsnapshottedImageCount: number;
  readonly decision: AntigravityRetentionDecision;
}

export interface AntigravityRetentionSummary {
  readonly profileCount: number;
  readonly totalConversations: number;
  readonly totalBytes: number;
  readonly protectedConversations: number;
  readonly protectedBytes: number;
  readonly protectedByReason: Readonly<Record<AntigravityRetentionProtectReason, number>>;
  readonly reclaimableConversations: number;
  readonly reclaimableBytes: number;
  readonly reclaimableByCategory: Readonly<Record<AntigravityRetentionReclaimCategory, number>>;
  readonly keptWithinBudgetConversations: number;
  readonly keptWithinBudgetBytes: number;
  readonly deferredByLimitConversations: number;
  readonly deferredByLimitBytes: number;
  readonly unsnapshottedMediaImages: number;
  readonly openProcessConversations: number;
  readonly oldestConversationAgeDays: number | null;
}

export interface AntigravityRetentionPlan {
  readonly policy: AntigravityRetentionPolicy;
  readonly evaluatedAtMs: number;
  readonly summary: AntigravityRetentionSummary;
  readonly entries: ReadonlyArray<AntigravityConversationPlanEntry>;
}

export interface AntigravityRetentionApplyResult {
  readonly dryRun: boolean;
  readonly plan: AntigravityRetentionPlan;
  readonly removedConversations: number;
  readonly reclaimedBytes: number;
  readonly skippedAtApply: number;
  readonly failedConversations: number;
  readonly failures: ReadonlyArray<{
    readonly profileKey: string;
    readonly conversationId: string;
    readonly reason: string;
  }>;
}

export type OpenConversationDetector = (profileRoot: string) => Effect.Effect<{
  readonly openConversationIds: ReadonlySet<string>;
  readonly uncertain: boolean;
}>;

export interface AntigravityRetentionInput {
  readonly stateDir: string;
  readonly dbPath: string;
  readonly mediaSnapshotsDir: string;
  readonly policy?: AntigravityRetentionPolicyInput;
  readonly nowMs?: number;
  readonly detectOpenConversationIds?: OpenConversationDetector;
}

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

interface DatabaseOwnershipSnapshot {
  readonly threads: ReadonlyMap<string, ThreadRecord>;
  readonly conversationToThreads: ReadonlyMap<string, ReadonlySet<string>>;
  readonly runtimeProtectedThreads: ReadonlySet<string>;
  readonly unsnapshottedImagesByConversation: ReadonlyMap<string, number>;
}

function normalizeUuid(value: string): string | null {
  const trimmed = value.trim();
  return UUID_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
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

async function readDatabaseOwnershipSnapshot(
  dbPath: string,
  mediaSnapshotsDir: string,
): Promise<DatabaseOwnershipSnapshot> {
  const stat = await NodeFSP.stat(dbPath).catch(() => undefined);
  if (stat === undefined || !stat.isFile()) {
    throw new Error(`Database file not found at ${dbPath}`);
  }

  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 100");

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

    // Check image paths referenced by non-deleted threads inside brain/<conversationId>/.
    const referencedImagesByConversation = new Map<string, Set<string>>();
    const mediaQueries = [
      existingTables.has("orchestration_v2_projection_turn_items")
        ? `SELECT ti.payload_json AS payload_json
           FROM orchestration_v2_projection_turn_items ti
           JOIN orchestration_v2_projection_threads t ON t.thread_id = ti.thread_id
           WHERE t.deleted_at IS NULL AND ti.payload_json LIKE '%antigravity-acp/brain/%'`
        : null,
      existingTables.has("orchestration_v2_projection_messages")
        ? `SELECT m.payload_json AS payload_json
           FROM orchestration_v2_projection_messages m
           JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
           WHERE t.deleted_at IS NULL AND m.payload_json LIKE '%antigravity-acp/brain/%'`
        : null,
    ].filter((query): query is string => query !== null);

    for (const query of mediaQueries) {
      for (const row of queryRows<{ readonly payload_json: string }>(db, query)) {
        for (const match of row.payload_json.matchAll(BRAIN_IMAGE_PATH_PATTERN)) {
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
      threads,
      conversationToThreads,
      runtimeProtectedThreads,
      unsnapshottedImagesByConversation,
    };
  } finally {
    db?.close();
  }
}

async function measureDirectoryBytesNoSymlinks(directoryPath: string): Promise<{
  readonly bytes: number;
  readonly maxMtimeMs: number;
}> {
  let bytes = 0;
  let maxMtimeMs = 0;
  const rootInfo = await NodeFSP.lstat(directoryPath).catch(() => undefined);
  if (rootInfo === undefined || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    return { bytes: 0, maxMtimeMs: 0 };
  }
  maxMtimeMs = Math.max(maxMtimeMs, rootInfo.mtimeMs);
  const stack = [directoryPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = await NodeFSP.readdir(current, { withFileTypes: true }).catch(() => undefined);
    if (entries === undefined) continue;
    for (const entry of entries) {
      const child = NodePath.join(current, entry.name);
      const info = await NodeFSP.lstat(child).catch(() => undefined);
      if (info === undefined || info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        stack.push(child);
      } else if (info.isFile()) {
        bytes += info.size;
        maxMtimeMs = Math.max(maxMtimeMs, info.mtimeMs);
      }
    }
  }
  return { bytes, maxMtimeMs };
}

async function readChildConversationIds(
  profileRoot: string,
  parentId: string,
): Promise<{ readonly children: ReadonlySet<string>; readonly unreadable: boolean }> {
  const children = new Set<string>();
  let unreadable = false;

  const subagentsDir = await antigravityManagedPath(
    profileRoot,
    ["antigravity-acp", "brain", parentId, ".system_generated", "subagents"],
    "directory",
  );
  if (subagentsDir !== undefined) {
    const entries = await NodeFSP.readdir(subagentsDir.path).catch(() => undefined);
    if (entries === undefined) {
      unreadable = true;
    } else {
      for (const name of entries) {
        if (!name.endsWith(".json")) continue;
        const stem = normalizeUuid(name.slice(0, -".json".length));
        if (stem !== null) children.add(stem);
        const file = await antigravityManagedPath(
          profileRoot,
          ["antigravity-acp", "brain", parentId, ".system_generated", "subagents", name],
          "file",
        );
        if (file === undefined) {
          unreadable = true;
          continue;
        }
        const raw = await NodeFSP.readFile(file.path, "utf8").catch(() => undefined);
        if (raw === undefined) {
          unreadable = true;
          continue;
        }
        try {
          const parsed = JSON.parse(raw) as { readonly conversationId?: unknown };
          if (typeof parsed.conversationId === "string") {
            const cid = normalizeUuid(parsed.conversationId);
            if (cid !== null) children.add(cid);
          }
        } catch {
          unreadable = true;
        }
      }
    }
  }

  const swarmFile = await antigravityManagedPath(
    profileRoot,
    ["antigravity-acp", "brain", parentId, ".system_generated", "swarm", "members.json"],
    "file",
  );
  if (swarmFile !== undefined) {
    const raw = await NodeFSP.readFile(swarmFile.path, "utf8").catch(() => undefined);
    if (raw === undefined) {
      unreadable = true;
    } else {
      try {
        const parsed = JSON.parse(raw) as {
          readonly members?: Record<string, { readonly conversation_id?: unknown }>;
        };
        if (parsed.members && typeof parsed.members === "object") {
          for (const member of Object.values(parsed.members)) {
            if (typeof member?.conversation_id === "string") {
              const cid = normalizeUuid(member.conversation_id);
              if (cid !== null) children.add(cid);
            }
          }
        }
      } catch {
        unreadable = true;
      }
    }
  }

  return { children, unreadable };
}

function execFileBounded(
  command: string,
  args: ReadonlyArray<string>,
  timeoutMs = 5_000,
): Promise<{ readonly exitCode: number; readonly stdout: string }> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error === null) {
          resolve({ exitCode: 0, stdout });
          return;
        }
        const code = (error as NodeJS.ErrnoException & { readonly code?: string | number }).code;
        if (typeof code === "number") {
          resolve({ exitCode: code, stdout: stdout ?? "" });
          return;
        }
        reject(error);
      },
    );
  });
}

export const defaultDetectOpenConversationIds: OpenConversationDetector = Effect.fn(
  "AntigravityRetention.detectOpenConversationIds",
)(function* (profileRoot: string) {
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") {
    return { openConversationIds: new Set<string>(), uncertain: false };
  }
  return yield* Effect.promise(async () => {
    try {
      const pgrep = await execFileBounded("pgrep", ["-f", "antigravity|agy"]);
      if (pgrep.exitCode !== 0) {
        return { openConversationIds: new Set<string>(), uncertain: false };
      }
      const pids = pgrep.stdout
        .split(/\s+/)
        .map((token) => token.trim())
        .filter((token) => /^\d+$/.test(token));
      if (pids.length === 0) {
        return { openConversationIds: new Set<string>(), uncertain: false };
      }
      const lsof = await execFileBounded("lsof", ["-nP", "-Fn", "-p", pids.join(",")]);
      if (lsof.exitCode !== 0 && lsof.stdout.length === 0) {
        // lsof returns 1 when no open files match the filter; empty stdout with live pids
        // can also occur if another user's processes matched pgrep.
        return { openConversationIds: new Set<string>(), uncertain: false };
      }
      const normalizedRoot = `${profileRoot}${NodePath.sep}antigravity-acp${NodePath.sep}`;
      const openConversationIds = new Set<string>();
      for (const line of lsof.stdout.split(/\r?\n/)) {
        if (!line.startsWith("n")) continue;
        const filePath = line.slice(1);
        if (!filePath.startsWith(normalizedRoot)) {
          continue;
        }
        for (const match of filePath.slice(normalizedRoot.length).matchAll(UUID_GLOBAL_PATTERN)) {
          const uuid = normalizeUuid(match[0]);
          if (uuid !== null) openConversationIds.add(uuid);
        }
      }
      return { openConversationIds, uncertain: false };
    } catch {
      return { openConversationIds: new Set<string>(), uncertain: true };
    }
  });
});

const PROTECT_PRIORITY: ReadonlyArray<AntigravityRetentionProtectReason> = [
  "open-by-process",
  "pinned",
  "active-runtime",
  "active-thread",
  "hot-window",
  "unsnapshotted-media",
  "unknown-ownership",
  "linked-protected",
];

function emptyProtectCounts(): Record<AntigravityRetentionProtectReason, number> {
  return {
    "open-by-process": 0,
    pinned: 0,
    "active-runtime": 0,
    "active-thread": 0,
    "hot-window": 0,
    "unsnapshotted-media": 0,
    "unknown-ownership": 0,
    "linked-protected": 0,
  };
}

function emptyCategoryCounts(): Record<AntigravityRetentionReclaimCategory, number> {
  return {
    "deleted-thread": 0,
    "archived-thread": 0,
    "settled-thread": 0,
    orphan: 0,
  };
}

interface ScannedConversation {
  readonly profileKey: string;
  readonly profileRoot: string;
  readonly conversationId: string;
  readonly brainBytes: number;
  readonly conversationBytes: number;
  readonly annotationBytes: number;
  readonly totalBytes: number;
  readonly diskActivityMs: number;
}

async function scanProfileConversations(
  profileKey: string,
  profileRoot: string,
): Promise<{
  readonly conversations: ReadonlyArray<ScannedConversation>;
  readonly parentToChildren: ReadonlyMap<string, ReadonlySet<string>>;
  readonly unreadableChildGraph: boolean;
}> {
  const acpDir = await antigravityManagedPath(profileRoot, ["antigravity-acp"], "directory");
  if (acpDir === undefined) {
    return { conversations: [], parentToChildren: new Map(), unreadableChildGraph: false };
  }

  const discoveredIds = new Set<string>();
  const brainDir = await antigravityManagedPath(
    profileRoot,
    ["antigravity-acp", "brain"],
    "directory",
  );
  if (brainDir !== undefined) {
    for (const name of await NodeFSP.readdir(brainDir.path).catch(() => [])) {
      const uuid = normalizeUuid(name);
      if (uuid !== null) discoveredIds.add(uuid);
    }
  }

  const convDir = await antigravityManagedPath(
    profileRoot,
    ["antigravity-acp", "conversations"],
    "directory",
  );
  if (convDir !== undefined) {
    for (const name of await NodeFSP.readdir(convDir.path).catch(() => [])) {
      for (const suffix of CONVERSATION_FILE_SUFFIXES) {
        if (!name.endsWith(suffix)) continue;
        const uuid = normalizeUuid(name.slice(0, -suffix.length));
        if (uuid !== null) discoveredIds.add(uuid);
        break;
      }
    }
  }

  const annDir = await antigravityManagedPath(
    profileRoot,
    ["antigravity-acp", "annotations"],
    "directory",
  );
  if (annDir !== undefined) {
    for (const name of await NodeFSP.readdir(annDir.path).catch(() => [])) {
      if (!name.endsWith(".pbtxt")) continue;
      const uuid = normalizeUuid(name.slice(0, -".pbtxt".length));
      if (uuid !== null) discoveredIds.add(uuid);
    }
  }

  const conversations: ScannedConversation[] = [];
  const parentToChildren = new Map<string, ReadonlySet<string>>();
  let unreadableChildGraph = false;

  for (const conversationId of [...discoveredIds].toSorted()) {
    let brainBytes = 0;
    let conversationBytes = 0;
    let annotationBytes = 0;
    let diskActivityMs = 0;

    const managedBrain = await antigravityManagedPath(
      profileRoot,
      ["antigravity-acp", "brain", conversationId],
      "directory",
    );
    if (managedBrain !== undefined) {
      const measured = await measureDirectoryBytesNoSymlinks(managedBrain.path);
      brainBytes = measured.bytes;
      diskActivityMs = Math.max(diskActivityMs, measured.maxMtimeMs);

      const childScan = await readChildConversationIds(profileRoot, conversationId);
      if (childScan.unreadable) unreadableChildGraph = true;
      if (childScan.children.size > 0) {
        parentToChildren.set(conversationId, childScan.children);
      }
    }

    for (const suffix of CONVERSATION_FILE_SUFFIXES) {
      const file = await antigravityManagedPath(
        profileRoot,
        ["antigravity-acp", "conversations", `${conversationId}${suffix}`],
        "file",
      );
      if (file === undefined) continue;
      conversationBytes += file.info.size;
      if (suffix === ".db" || suffix === ".db-wal" || suffix === ".meta") {
        diskActivityMs = Math.max(diskActivityMs, file.info.mtimeMs);
      }
    }

    const annotation = await antigravityManagedPath(
      profileRoot,
      ["antigravity-acp", "annotations", `${conversationId}.pbtxt`],
      "file",
    );
    if (annotation !== undefined) {
      annotationBytes += annotation.info.size;
      if (diskActivityMs === 0) {
        diskActivityMs = Math.max(diskActivityMs, annotation.info.mtimeMs);
      }
    }

    conversations.push({
      profileKey,
      profileRoot,
      conversationId,
      brainBytes,
      conversationBytes,
      annotationBytes,
      totalBytes: brainBytes + conversationBytes + annotationBytes,
      diskActivityMs,
    });
  }

  return { conversations, parentToChildren, unreadableChildGraph };
}

function normalizePolicy(
  partial: AntigravityRetentionPolicyInput | undefined,
): AntigravityRetentionPolicy {
  const retainDays = Math.max(
    1,
    Math.floor(partial?.retainDays ?? DEFAULT_ANTIGRAVITY_RETENTION_DAYS),
  );
  const maxBytes =
    partial?.maxBytes !== undefined && partial.maxBytes !== null && partial.maxBytes > 0
      ? Math.floor(partial.maxBytes)
      : null;
  const maxRemovals =
    partial?.maxRemovals !== undefined && partial.maxRemovals !== null && partial.maxRemovals > 0
      ? Math.floor(partial.maxRemovals)
      : null;
  return { retainDays, maxBytes, maxRemovals };
}

export function formatAntigravityRetentionReport(
  plan: AntigravityRetentionPlan,
  applyResult?: AntigravityRetentionApplyResult,
): string {
  const { summary, policy } = plan;
  const formatMiB = (bytes: number) =>
    bytes >= 1024 ** 3
      ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
      : bytes >= 1024 ** 2
        ? `${(bytes / 1024 ** 2).toFixed(1)} MiB`
        : `${Math.ceil(bytes / 1024)} KiB`;

  const lines: string[] = [];
  const capLabel = policy.maxBytes !== null ? `, cap ${formatMiB(policy.maxBytes)}` : "";
  lines.push(
    `Antigravity history: ${formatMiB(summary.totalBytes)} across ${summary.totalConversations} conversation${summary.totalConversations === 1 ? "" : "s"} (${summary.profileCount} profile${summary.profileCount === 1 ? "" : "s"}, retain ${policy.retainDays}d${capLabel}).`,
  );
  lines.push(
    `  Protected: ${summary.protectedConversations} (${formatMiB(summary.protectedBytes)}):` +
      ` pinned ${summary.protectedByReason.pinned}, active/running ${summary.protectedByReason["active-runtime"] + summary.protectedByReason["active-thread"]}, hot (<=${policy.retainDays}d) ${summary.protectedByReason["hot-window"]}, open-fd ${summary.protectedByReason["open-by-process"]}, media ${summary.protectedByReason["unsnapshotted-media"]}, linked ${summary.protectedByReason["linked-protected"]}, unknown ${summary.protectedByReason["unknown-ownership"]}.`,
  );
  if (summary.oldestConversationAgeDays !== null) {
    lines.push(
      `  Oldest conversation age: ${summary.oldestConversationAgeDays.toFixed(1)} days` +
        (summary.unsnapshottedMediaImages > 0
          ? ` | Unsnapshotted brain images in live chats: ${summary.unsnapshottedMediaImages}`
          : "") +
        ".",
    );
  }
  lines.push(
    `  Reclaimable: ${summary.reclaimableConversations} (${formatMiB(summary.reclaimableBytes)}):` +
      ` settled ${summary.reclaimableByCategory["settled-thread"]}, archived ${summary.reclaimableByCategory["archived-thread"]}, deleted ${summary.reclaimableByCategory["deleted-thread"]}, orphan ${summary.reclaimableByCategory.orphan}.`,
  );
  if (summary.keptWithinBudgetConversations > 0) {
    lines.push(
      `  Kept within size cap: ${summary.keptWithinBudgetConversations} (${formatMiB(summary.keptWithinBudgetBytes)}).`,
    );
  }
  if (summary.deferredByLimitConversations > 0) {
    lines.push(
      `  Deferred by per-run bound: ${summary.deferredByLimitConversations} (${formatMiB(summary.deferredByLimitBytes)}).`,
    );
  }
  if (applyResult !== undefined && !applyResult.dryRun) {
    lines.push(
      `  Applied: removed ${applyResult.removedConversations}, reclaimed ${formatMiB(applyResult.reclaimedBytes)}, skipped ${applyResult.skippedAtApply}, failed ${applyResult.failedConversations}.`,
    );
  }
  return lines.join("\n");
}

export class AntigravityRetention extends Context.Service<
  AntigravityRetention,
  {
    readonly inspect: (
      input: AntigravityRetentionInput,
    ) => Effect.Effect<AntigravityRetentionPlan, AntigravityRetentionDbError>;
    readonly apply: (
      input: AntigravityRetentionInput & { readonly dryRun: boolean },
    ) => Effect.Effect<AntigravityRetentionApplyResult, AntigravityRetentionDbError>;
  }
>()("t3/provider/acp/AntigravityRetention") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostPlatform = yield* HostProcess.Platform;

  const inspect = Effect.fn("AntigravityRetention.inspect")(function* (
    input: AntigravityRetentionInput,
  ) {
    const policy = normalizePolicy(input.policy);
    const nowMs = input.nowMs ?? (yield* Clock.currentTimeMillis);
    const hotCutoffMs = nowMs - policy.retainDays * DAY_MS;

    const providersRoot = path.join(input.stateDir, "providers", "antigravity");
    const rootExists = yield* fs.exists(providersRoot).pipe(Effect.orElseSucceed(() => false));
    if (!rootExists) {
      return {
        policy,
        evaluatedAtMs: nowMs,
        summary: {
          profileCount: 0,
          totalConversations: 0,
          totalBytes: 0,
          protectedConversations: 0,
          protectedBytes: 0,
          protectedByReason: emptyProtectCounts(),
          reclaimableConversations: 0,
          reclaimableBytes: 0,
          reclaimableByCategory: emptyCategoryCounts(),
          keptWithinBudgetConversations: 0,
          keptWithinBudgetBytes: 0,
          deferredByLimitConversations: 0,
          deferredByLimitBytes: 0,
          unsnapshottedMediaImages: 0,
          openProcessConversations: 0,
          oldestConversationAgeDays: null,
        },
        entries: [],
      } satisfies AntigravityRetentionPlan;
    }

    // Always prove DB ownership before inspecting/planning anything (fail-closed).
    const ownership = yield* Effect.tryPromise({
      try: () => readDatabaseOwnershipSnapshot(input.dbPath, input.mediaSnapshotsDir),
      catch: (cause) =>
        new AntigravityRetentionDbError({
          dbPath: input.dbPath,
          reason: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    });

    const profileNames = (yield* fs
      .readDirectory(providersRoot)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))).toSorted();

    const detectOpen = input.detectOpenConversationIds ?? defaultDetectOpenConversationIds;
    const allEntries: AntigravityConversationPlanEntry[] = [];
    let profileCount = 0;
    let openProcessConversations = 0;

    for (const profileKey of profileNames) {
      const candidateProfile = path.join(providersRoot, profileKey);
      const lstat = yield* fs.lstat(candidateProfile).pipe(Effect.orElseSucceed(() => undefined));
      if (lstat === undefined || lstat.type !== "Directory") continue;
      const profileRoot = yield* Effect.promise(() => antigravityProfileRoot(candidateProfile));
      if (profileRoot === undefined) continue;
      profileCount += 1;

      const scan = yield* Effect.promise(() => scanProfileConversations(profileKey, profileRoot));
      if (scan.conversations.length === 0) continue;

      const openCheck = yield* detectOpen(profileRoot).pipe(
        Effect.provideService(HostProcess.Platform, hostPlatform),
      );
      openProcessConversations += openCheck.openConversationIds.size;

      // Build bidirectional neighbor graph & propagate parent thread ownership to children.
      const neighbors = new Map<string, Set<string>>();
      const convThreads = new Map<string, Set<string>>();
      const addEdge = (a: string, b: string) => {
        const na = neighbors.get(a) ?? new Set<string>();
        na.add(b);
        neighbors.set(a, na);
        const nb = neighbors.get(b) ?? new Set<string>();
        nb.add(a);
        neighbors.set(b, nb);
      };

      for (const conv of scan.conversations) {
        const direct = ownership.conversationToThreads.get(conv.conversationId);
        convThreads.set(conv.conversationId, new Set(direct ?? []));
      }

      for (const [parentId, childIds] of scan.parentToChildren) {
        for (const childId of childIds) {
          addEdge(parentId, childId);
        }
      }

      // Fixed-point propagation of owning threadIds from parents to children.
      let propagated = true;
      while (propagated) {
        propagated = false;
        for (const [parentId, childIds] of scan.parentToChildren) {
          const parentThreads = convThreads.get(parentId);
          if (parentThreads === undefined || parentThreads.size === 0) continue;
          for (const childId of childIds) {
            const childSet = convThreads.get(childId);
            if (childSet === undefined) continue;
            for (const tid of parentThreads) {
              if (!childSet.has(tid)) {
                childSet.add(tid);
                propagated = true;
              }
            }
          }
        }
      }

      // First pass: direct protection reason & reclaim category per conversation.
      const directProtect = new Map<string, AntigravityRetentionProtectReason>();
      const reclaimCategory = new Map<string, AntigravityRetentionReclaimCategory>();
      const effectiveActivityMs = new Map<string, number>();

      for (const conv of scan.conversations) {
        const cid = conv.conversationId;
        const owningIds = [...(convThreads.get(cid) ?? [])].toSorted();
        let lastActivityMs = conv.diskActivityMs;
        for (const tid of owningIds) {
          const thread = ownership.threads.get(tid);
          if (thread !== undefined) {
            lastActivityMs = Math.max(lastActivityMs, thread.updatedAtMs);
          }
        }
        effectiveActivityMs.set(cid, lastActivityMs);

        const reasons = new Set<AntigravityRetentionProtectReason>();
        if (openCheck.openConversationIds.has(cid)) {
          reasons.add("open-by-process");
        }
        if (openCheck.uncertain || scan.unreadableChildGraph) {
          reasons.add("unknown-ownership");
        }
        if ((ownership.unsnapshottedImagesByConversation.get(cid) ?? 0) > 0) {
          reasons.add("unsnapshotted-media");
        }
        if (lastActivityMs === 0 || lastActivityMs > hotCutoffMs) {
          reasons.add("hot-window");
        }

        const threadCategories = new Set<AntigravityRetentionReclaimCategory>();
        if (owningIds.length === 0) {
          threadCategories.add("orphan");
        } else {
          for (const tid of owningIds) {
            const thread = ownership.threads.get(tid);
            if (thread === undefined) {
              reasons.add("unknown-ownership");
              continue;
            }
            if (thread.deletedAt !== null) {
              threadCategories.add("deleted-thread");
              continue;
            }
            if (thread.pinnedAt !== null) {
              reasons.add("pinned");
              continue;
            }
            if (
              ownership.runtimeProtectedThreads.has(tid) ||
              thread.settledOverride === "active" ||
              (thread.snoozedUntilMs !== null && thread.snoozedUntilMs > nowMs)
            ) {
              reasons.add("active-runtime");
              continue;
            }
            if (thread.archivedAt !== null) {
              threadCategories.add("archived-thread");
              continue;
            }
            if (thread.settledAt !== null) {
              threadCategories.add("settled-thread");
              continue;
            }
            reasons.add("active-thread");
          }
        }

        const winningProtect = PROTECT_PRIORITY.find((reason) => reasons.has(reason));
        if (winningProtect !== undefined) {
          directProtect.set(cid, winningProtect);
        } else {
          const category: AntigravityRetentionReclaimCategory = threadCategories.has(
            "settled-thread",
          )
            ? "settled-thread"
            : threadCategories.has("archived-thread")
              ? "archived-thread"
              : threadCategories.has("deleted-thread")
                ? "deleted-thread"
                : "orphan";
          reclaimCategory.set(cid, category);
        }
      }

      // Second pass: if ANY conversation in a parent<->child connected component is protected,
      // protect the entire connected component so subagents and parents never split apart.
      const finalProtect = new Map<string, AntigravityRetentionProtectReason>(directProtect);
      const queue = [...directProtect.keys()];
      while (queue.length > 0) {
        const current = queue.pop()!;
        for (const neighbor of neighbors.get(current) ?? []) {
          if (!finalProtect.has(neighbor)) {
            finalProtect.set(neighbor, "linked-protected");
            queue.push(neighbor);
          }
        }
      }

      // Third pass: oldest-first reclamation with optional maxBytes ceiling.
      const profileTotalBytes = scan.conversations.reduce((sum, conv) => sum + conv.totalBytes, 0);
      const eligible = scan.conversations
        .filter((conv) => !finalProtect.has(conv.conversationId))
        .toSorted(
          (left, right) =>
            (effectiveActivityMs.get(left.conversationId) ?? 0) -
              (effectiveActivityMs.get(right.conversationId) ?? 0) ||
            left.conversationId.localeCompare(right.conversationId),
        );

      const selectedDecisions = new Map<string, AntigravityRetentionDecision>();
      let projectedRemainingBytes = profileTotalBytes;
      let selectedCount = 0;

      for (const conv of eligible) {
        const category = reclaimCategory.get(conv.conversationId) ?? "orphan";
        if (policy.maxBytes !== null && projectedRemainingBytes <= policy.maxBytes) {
          selectedDecisions.set(conv.conversationId, {
            action: "kept",
            category,
            reason: "within-budget",
          });
          continue;
        }
        if (policy.maxRemovals !== null && selectedCount >= policy.maxRemovals) {
          selectedDecisions.set(conv.conversationId, {
            action: "kept",
            category,
            reason: "deferred-by-limit",
          });
          continue;
        }
        selectedDecisions.set(conv.conversationId, { action: "reclaim", category });
        projectedRemainingBytes = Math.max(0, projectedRemainingBytes - conv.totalBytes);
        selectedCount += 1;
      }

      for (const conv of scan.conversations) {
        const cid = conv.conversationId;
        const lastActivityMs = effectiveActivityMs.get(cid) ?? 0;
        const ageDays = lastActivityMs > 0 ? Math.max(0, (nowMs - lastActivityMs) / DAY_MS) : 0;
        const protectReason = finalProtect.get(cid);
        const decision: AntigravityRetentionDecision =
          protectReason !== undefined
            ? { action: "protected", reason: protectReason }
            : (selectedDecisions.get(cid) ?? {
                action: "protected",
                reason: "unknown-ownership",
              });

        allEntries.push({
          profileKey,
          profileRoot,
          conversationId: cid,
          totalBytes: conv.totalBytes,
          brainBytes: conv.brainBytes,
          conversationBytes: conv.conversationBytes,
          annotationBytes: conv.annotationBytes,
          lastActivityMs,
          ageDays,
          owningThreadIds: [...(convThreads.get(cid) ?? [])].toSorted(),
          unsnapshottedImageCount: ownership.unsnapshottedImagesByConversation.get(cid) ?? 0,
          decision,
        });
      }
    }

    const protectedByReason = emptyProtectCounts();
    const reclaimableByCategory = emptyCategoryCounts();
    let totalBytes = 0;
    let protectedConversations = 0;
    let protectedBytes = 0;
    let reclaimableConversations = 0;
    let reclaimableBytes = 0;
    let keptWithinBudgetConversations = 0;
    let keptWithinBudgetBytes = 0;
    let deferredByLimitConversations = 0;
    let deferredByLimitBytes = 0;
    let unsnapshottedMediaImages = 0;
    let oldestConversationAgeDays: number | null = null;

    for (const entry of allEntries) {
      totalBytes += entry.totalBytes;
      unsnapshottedMediaImages += entry.unsnapshottedImageCount;
      if (entry.lastActivityMs > 0) {
        oldestConversationAgeDays =
          oldestConversationAgeDays === null
            ? entry.ageDays
            : Math.max(oldestConversationAgeDays, entry.ageDays);
      }
      if (entry.decision.action === "protected") {
        protectedConversations += 1;
        protectedBytes += entry.totalBytes;
        protectedByReason[entry.decision.reason] += 1;
      } else if (entry.decision.action === "reclaim") {
        reclaimableConversations += 1;
        reclaimableBytes += entry.totalBytes;
        reclaimableByCategory[entry.decision.category] += 1;
      } else if (entry.decision.reason === "within-budget") {
        keptWithinBudgetConversations += 1;
        keptWithinBudgetBytes += entry.totalBytes;
      } else {
        deferredByLimitConversations += 1;
        deferredByLimitBytes += entry.totalBytes;
      }
    }

    allEntries.sort(
      (left, right) =>
        left.lastActivityMs - right.lastActivityMs ||
        left.conversationId.localeCompare(right.conversationId),
    );

    return {
      policy,
      evaluatedAtMs: nowMs,
      summary: {
        profileCount,
        totalConversations: allEntries.length,
        totalBytes,
        protectedConversations,
        protectedBytes,
        protectedByReason,
        reclaimableConversations,
        reclaimableBytes,
        reclaimableByCategory,
        keptWithinBudgetConversations,
        keptWithinBudgetBytes,
        deferredByLimitConversations,
        deferredByLimitBytes,
        unsnapshottedMediaImages,
        openProcessConversations,
        oldestConversationAgeDays,
      },
      entries: allEntries,
    } satisfies AntigravityRetentionPlan;
  });

  const apply = Effect.fn("AntigravityRetention.apply")(function* (
    input: AntigravityRetentionInput & { readonly dryRun: boolean },
  ) {
    const plan = yield* inspect(input);
    if (input.dryRun) {
      return {
        dryRun: true,
        plan,
        removedConversations: 0,
        reclaimedBytes: 0,
        skippedAtApply: 0,
        failedConversations: 0,
        failures: [],
      } satisfies AntigravityRetentionApplyResult;
    }

    const toReclaim = plan.entries.filter((entry) => entry.decision.action === "reclaim");
    if (toReclaim.length === 0) {
      return {
        dryRun: false,
        plan,
        removedConversations: 0,
        reclaimedBytes: 0,
        skippedAtApply: 0,
        failedConversations: 0,
        failures: [],
      } satisfies AntigravityRetentionApplyResult;
    }

    const detectOpen = input.detectOpenConversationIds ?? defaultDetectOpenConversationIds;
    const openByProfile = new Map<
      string,
      { readonly openConversationIds: ReadonlySet<string>; readonly uncertain: boolean }
    >();
    const hotCutoffMs =
      (input.nowMs ?? (yield* Clock.currentTimeMillis)) - plan.policy.retainDays * DAY_MS;

    let removedConversations = 0;
    let reclaimedBytes = 0;
    let skippedAtApply = 0;
    const failures: Array<{
      readonly profileKey: string;
      readonly conversationId: string;
      readonly reason: string;
    }> = [];

    for (const entry of toReclaim) {
      let openCheck = openByProfile.get(entry.profileRoot);
      if (openCheck === undefined) {
        openCheck = yield* detectOpen(entry.profileRoot).pipe(
          Effect.provideService(HostProcess.Platform, hostPlatform),
        );
        openByProfile.set(entry.profileRoot, openCheck);
      }
      if (openCheck.uncertain || openCheck.openConversationIds.has(entry.conversationId)) {
        skippedAtApply += 1;
        continue;
      }

      // Re-verify mtime right before deletion so a conversation revived after planning is spared.
      const liveMtimes = yield* Effect.promise(async () => {
        const checks = await Promise.all([
          antigravityManagedPath(
            entry.profileRoot,
            ["antigravity-acp", "conversations", `${entry.conversationId}.db`],
            "file",
          ),
          antigravityManagedPath(
            entry.profileRoot,
            ["antigravity-acp", "conversations", `${entry.conversationId}.db-wal`],
            "file",
          ),
          antigravityManagedPath(
            entry.profileRoot,
            [
              "antigravity-acp",
              "brain",
              entry.conversationId,
              ".system_generated",
              "logs",
              "transcript.jsonl",
            ],
            "file",
          ),
        ]);
        return Math.max(0, ...checks.map((item) => item?.info.mtimeMs ?? 0));
      });
      if (liveMtimes > hotCutoffMs) {
        skippedAtApply += 1;
        continue;
      }

      const removalError = yield* Effect.gen(function* () {
        for (const suffix of CONVERSATION_FILE_SUFFIXES) {
          const target = yield* Effect.promise(() =>
            antigravityManagedPath(
              entry.profileRoot,
              ["antigravity-acp", "conversations", `${entry.conversationId}${suffix}`],
              "file",
            ),
          );
          if (target !== undefined) {
            yield* fs.remove(target.path, { force: true });
          }
        }
        const brainTarget = yield* Effect.promise(() =>
          antigravityManagedPath(
            entry.profileRoot,
            ["antigravity-acp", "brain", entry.conversationId],
            "directory",
          ),
        );
        if (brainTarget !== undefined) {
          yield* fs.remove(brainTarget.path, { recursive: true, force: true });
        }
        const annotationTarget = yield* Effect.promise(() =>
          antigravityManagedPath(
            entry.profileRoot,
            ["antigravity-acp", "annotations", `${entry.conversationId}.pbtxt`],
            "file",
          ),
        );
        if (annotationTarget !== undefined) {
          yield* fs.remove(annotationTarget.path, { force: true });
        }
      }).pipe(
        Effect.as(null),
        Effect.catch((error) => Effect.succeed(error.message)),
      );

      if (removalError !== null) {
        failures.push({
          profileKey: entry.profileKey,
          conversationId: entry.conversationId,
          reason: removalError,
        });
      } else {
        removedConversations += 1;
        reclaimedBytes += entry.totalBytes;
      }
    }

    return {
      dryRun: false,
      plan,
      removedConversations,
      reclaimedBytes,
      skippedAtApply,
      failedConversations: failures.length,
      failures,
    } satisfies AntigravityRetentionApplyResult;
  });

  return AntigravityRetention.of({ inspect, apply });
});

export const layer = Layer.effect(AntigravityRetention, make);
