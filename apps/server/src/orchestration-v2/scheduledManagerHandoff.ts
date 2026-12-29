import * as NodeSqlite from "node:sqlite";
import * as Clock from "effect/Clock";
import {
  type OrchestrationV2ThreadProjection,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { isActiveRun } from "./CommandPolicy.ts";

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(2),
      // Earlier v2 handoffs have no marker. A snapshot must never silence the next person.
      internalDelivery: Schema.optional(
        Schema.Struct({
          origin: Schema.Literal("handoff"),
          visibility: Schema.Literal("attention"),
        }),
      ),
      mode: Schema.Literals(["daytime", "nightly"]),
      threadId: ThreadId,
      anchor: Schema.Struct({ runId: RunId, ordinal: Schema.Number }),
      snapshot: TrimmedNonEmptyString,
      preparedAt: Schema.String,
      taskVersions: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Number))),
    }),
  ),
);

// The first committed run past the anchor invalidates the file, including across restarts.
// Never delete it on read: a failed dispatch must not lose the handoff or race a new gate.
export const readScheduledManagerHandoff = Effect.fn("readScheduledManagerHandoff")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "runtimeRequests" | "subagents"
  >,
) {
  const threadId = projection.thread.id;
  if (
    projection.runs.length === 0 ||
    projection.runs.some((r) => r.status === "queued" || isActiveRun(r)) ||
    projection.subagents.some(
      (task) =>
        task.origin === "app_owned" &&
        (task.completionDelivery?.state === "pending" ||
          task.completionDelivery?.state === "claimed") &&
        ["completed", "failed", "cancelled", "interrupted"].includes(task.status),
    ) ||
    projection.runtimeRequests.some((r) => r.status === "pending")
  )
    return;
  return yield* Effect.gen(function* () {
    const file = path.join(root, "state", "scheduled_handoff.json");
    if (!(yield* fs.exists(file))) return;
    const raw = yield* fs.readFileString(file);
    const record = yield* decode(raw);
    const age = (yield* Clock.currentTimeMillis) - Date.parse(record.preparedAt);
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > (record.mode === "nightly" ? 8 * 3600_000 : 35 * 60_000)
    )
      return;
    const ledger = path.join(root, "state", "ledger.sqlite");
    if (record.taskVersions || (yield* fs.exists(ledger))) {
      const expected = record.taskVersions;
      if (!expected) return;
      const current = yield* Effect.try({
        try: () => {
          const db = new NodeSqlite.DatabaseSync(ledger, { readOnly: true, timeout: 50 });
          try {
            const rows = db.prepare("SELECT id, version FROM rail").all();
            return (
              rows.length === Object.keys(expected).length &&
              rows.every((row) => typeof row.id === "string" && expected[row.id] === row.version)
            );
          } finally {
            db.close();
          }
        },
        catch: () => "unreadable-ledger" as const,
      });
      if (!current) return;
    }
    const last = projection.runs.reduce((a, b) => (a.ordinal > b.ordinal ? a : b));
    if (
      record.threadId !== threadId ||
      record.anchor.runId !== last.id ||
      record.anchor.ordinal !== last.ordinal ||
      last.status === "rolled_back"
    )
      return;
    // The nightly gate precedes dream apply. Resolve mutable memory only when
    // the foreground message actually starts, keeping the verified task snapshot.
    const profile = yield* fs.readFileString(path.join(root, "memory", "PROFILE.md"));
    const todos = yield* fs.readFileString(path.join(root, "memory", "TODOS.md"));
    const summary = [record.snapshot, "PROFILE.md\n" + profile, "TODOS.md\n" + todos].join("\n\n");
    if (Buffer.byteLength(summary) > 16384) {
      return yield* Effect.logWarning("Oversized scheduled manager handoff", { threadId });
    }
    // A concurrent gate may have revoked or replaced this exact snapshot.
    if ((yield* fs.readFileString(file)) !== raw) return;
    return summary;
  }).pipe(
    Effect.catch(() => Effect.logWarning("Unreadable scheduled manager handoff", { threadId })),
  );
});
