import * as NodeSqlite from "node:sqlite";

import {
  ManagerFeishuNote,
  ManagerLedgerUpdate,
  ManagerLedgerUpdateResult,
  ManagerLinearItem,
  ManagerTodo,
  type ManagerTaskFact,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProcessRunner from "../processRunner.ts";
import type { PullRequestMergeEvent } from "../pullRequest/PullRequestService.ts";
import { guaguaDotEnabled } from "./enabled.ts";

// v4 replaces the v1–3 dispatch fallback without changing the columns.
const SUPPORTED_SCHEMAS: ReadonlySet<unknown> = new Set([1, 2, 3, 4]);
const RELEASE_REST = "11 seconds";

export class LedgerUnreadableError extends Schema.TaggedError<LedgerUnreadableError>()(
  "LedgerUnreadableError",
  { cause: Schema.Defect() },
) {}

const decodeItems = Schema.decodeUnknownSync(Schema.Array(ManagerTodo));
const decodeLinear = Schema.decodeUnknownSync(Schema.Array(ManagerLinearItem));
const decodeNotes = Schema.decodeUnknownSync(Schema.Array(ManagerFeishuNote));
const encodeUpdate = Schema.encodeEffect(Schema.fromJsonString(ManagerLedgerUpdate));
const decodeResult = Schema.decodeUnknownEffect(Schema.fromJsonString(ManagerLedgerUpdateResult));

// One row per open task, already placed and ordered by the ledger's own `rail` view.
const rail = (promise: string) => `
  SELECT json_object(
    'revision', r.version,
    'group', r.grp,
    'id', r.id,
    'title', CASE WHEN r.project IS NULL THEN r.title ELSE '【' || r.project || '】' || r.title END,
    'status', NULL,
    'threadId', (
      SELECT ref FROM bindings WHERE task_id = r.id AND kind = 'thread' AND released_at IS NULL
      ORDER BY bound_at DESC LIMIT 1),
    'ledger', json_object(
      'phase', CASE r.phase WHEN 'dispatch' THEN 'unknown' ELSE r.phase END,
      'overdue', json(iif(r.overdue, 'true', 'false')),
      'note', r.note,
      'waitKind', r.wait_kind,
      'waitFor', r.wait_for,
      'changedAt', r.fact_changed_at,
      'question', json((
        SELECT json_object('id', id, 'text', question, 'options', json(options_json), 'recommended', recommended,
          'card', json((SELECT value FROM meta WHERE key='card:'||r.question_id)))
        FROM questions WHERE id = r.question_id)),
      'promise', ${promise},
      'facts', json((
        SELECT json_group_array(json_object(
          'kind', b.kind, 'ref', b.ref, 'state', f.state, 'title', f.title, 'url', f.url,
          'observedAt', f.observed_at, 'stale', json(iif(f.error IS NULL, 'false', 'true'))))
        FROM bindings b LEFT JOIN facts f ON f.kind = b.kind AND f.ref = b.ref
        WHERE b.task_id = r.id AND b.released_at IS NULL))))
  AS item FROM rail r ORDER BY r.rank, r.id`;

const PROMISE = `json((
        SELECT json_object('person', person, 'todo', todo, 'quote', quote, 'link', link,
          'chased', json(iif(r.chased, 'true', 'false')), 'finding', finding, 'draft', draft)
        FROM promises WHERE id = r.promise_id))`;

const NOTES = `
  SELECT json_object('id', id, 'kind', kind, 'place', place, 'person', person, 'summary', summary,
    'link', link, 'taskId', task_id, 'at', at) AS item
  FROM feishu_notes WHERE read_at IS NULL ORDER BY at DESC LIMIT 50`;

const LINEAR = `
  SELECT json_object('key', key, 'title', title, 'url', url, 'status', status, 'priority', priority,
    'kind', kind, 'detail', detail, 'changedAt', changed_at, 'urgent', json(iif(urgent, 'true', 'false')),
    'stale', json(iif(stale, 'true', 'false'))) AS item FROM linear_inbox`;

// Match the ledger refreshers. An initial lookup placeholder has never been observed.
const refreshSeconds = { thread: 60, build: 50, pr: 300, linear: 290 } as const;
function checkedFact(fact: ManagerTaskFact, now: number): ManagerTaskFact {
  const checked = fact.observedAt ? Date.parse(fact.observedAt) : NaN;
  if (!fact.state || fact.state === "unknown" || !Number.isFinite(checked) || checked > now) {
    return { ...fact, observedAt: null, stale: true };
  }
  return { ...fact, stale: fact.stale || now - checked > 2_000 * refreshSeconds[fact.kind] };
}

/** Reads the ledger as it stands. The server never writes it: every change goes through its CLI. */
export function readLedger(file: string, at?: number) {
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true, timeout: 2_000 });
  try {
    db.exec("BEGIN");
    const now =
      at ?? Number(db.prepare("SELECT round(unixepoch('subsec') * 1000) AS ms").get()?.ms);
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (!SUPPORTED_SCHEMAS.has(version)) throw new Error(`unsupported ledger schema ${version}`);
    const items = (sql: string) =>
      db
        .prepare(sql)
        .all()
        .map((row) => JSON.parse(String(row.item)) as unknown);
    const revision = db.prepare("SELECT value FROM meta WHERE key = 'order_revision'").get();
    return {
      items: decodeItems(items(rail(version !== 1 ? PROMISE : "NULL"))).map((item) =>
        item.ledger
          ? {
              ...item,
              ledger: {
                ...item.ledger,
                facts: item.ledger.facts.map((fact) => checkedFact(fact, now)),
              },
            }
          : item,
      ),
      linear: decodeLinear(items(LINEAR)),
      feishuNotes: version !== 1 ? decodeNotes(items(NOTES)) : [],
      orderRevision: Number(revision?.value ?? 0),
    };
  } finally {
    db.close();
  }
}

function boundThreads(file: string): ReadonlySet<string> {
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true, timeout: 500 });
  try {
    return new Set(
      db
        .prepare(
          `SELECT b.ref FROM bindings b JOIN tasks t ON t.id = b.task_id
           WHERE b.kind = 'thread' AND b.released_at IS NULL AND t.intent IN ('memo', 'do')`,
        )
        .all()
        .map((row) => String(row.ref)),
    );
  } finally {
    db.close();
  }
}

export const ledgerPaths = Effect.gen(function* () {
  const path = yield* Path.Path;
  const dot = path.join(yield* HostProcess.HomeDirectory, ".z3-code-dot");
  return {
    directory: path.join(dot, "state"),
    file: path.join(dot, "state", "ledger.sqlite"),
    script: path.join(dot, "scripts", "ledger.py"),
  };
});

export const makeLedgerCommand = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;
  const { script } = yield* ledgerPaths;
  return (...args: ReadonlyArray<string>) =>
    processes.run({
      command: "/usr/bin/python3",
      args: [script, ...args],
      timeout: "30 seconds",
      maxOutputBytes: 1024 * 1024,
      outputMode: "truncate",
    });
});

/** Applies one click in the panel. The CLI owns the transaction, version check and archive. */
export const makeUpdateManagerLedger = Effect.gen(function* () {
  const enabled = yield* guaguaDotEnabled;
  const fs = yield* FileSystem.FileSystem;
  const { file } = yield* ledgerPaths;
  const command = yield* makeLedgerCommand;
  const scope = yield* Effect.scope;
  const unavailable: ManagerLedgerUpdateResult = { status: "unavailable" };

  return Effect.fn("GuaguaDot.updateLedger")(
    function* (input: ManagerLedgerUpdate) {
      if (!enabled || !(yield* fs.exists(file))) return unavailable;
      const { code, stdout } = yield* command("panel", yield* encodeUpdate(input));
      if (code !== 0) return unavailable;
      const result = yield* decodeResult(stdout.trim());
      if (result.status === "ok") {
        // Tells the manager about an answer at once, and about a new order after it has rested.
        const notify = command("release").pipe(Effect.ignore);
        yield* Effect.forkIn(
          input.action === "reorder" ? Effect.delay(notify, RELEASE_REST) : notify,
          scope,
        );
      }
      return result;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("manager ledger update failed", { cause }).pipe(Effect.as(unavailable)),
    ),
  );
});

const touchesThreadState = (event: OrchestrationV2DomainEvent) =>
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type === "thread.pull-request-link-updated" ||
  event.type === "thread.pull-request-synced";

/** Keeps the facts about bound threads current, without polling and without a resident process. */
export const watchBoundThreads = Effect.fn("GuaguaDot.watchBoundThreads")(function* <E>(
  events: Stream.Stream<OrchestrationV2DomainEvent, E>,
) {
  if (!(yield* guaguaDotEnabled)) return;
  const { file } = yield* ledgerPaths;
  const command = yield* makeLedgerCommand;
  yield* events.pipe(
    Stream.filter(touchesThreadState),
    Stream.filterEffect((event) =>
      Effect.try({
        try: () => boundThreads(file).has(event.threadId),
        catch: (cause) => new LedgerUnreadableError({ cause }),
      }).pipe(Effect.orElseSucceed(() => false)),
    ),
    Stream.debounce("750 millis"),
    Stream.runForEach(() => command("sync-local").pipe(Effect.ignore)),
  );
});

/** Confirmed host events cover PR-only tasks too. Keep the thread watcher as a fallback. */
export const watchLedgerMerges = Effect.fn("GuaguaDot.watchLedgerMerges")(function* (
  events: Stream.Stream<PullRequestMergeEvent>,
) {
  if (!(yield* guaguaDotEnabled)) return;
  const fs = yield* FileSystem.FileSystem;
  const { file } = yield* ledgerPaths;
  const command = yield* makeLedgerCommand;
  yield* Stream.runForEach(events, ({ host, repository, number, mergedAt }) =>
    Effect.gen(function* () {
      if (
        host?.toLowerCase() !== "github.com" ||
        !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        !Number.isFinite(Date.parse(mergedAt)) ||
        !(yield* fs.exists(file))
      ) {
        return;
      }
      const url = `https://github.com/${repository}/pull/${number}`;
      const result = yield* command("pr-merged", url, mergedAt);
      if (result.code !== 0) {
        yield* Effect.logWarning("manager ledger merge update failed", { url, code: result.code });
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("manager ledger merge event failed", { cause }),
      ),
    ),
  );
});
