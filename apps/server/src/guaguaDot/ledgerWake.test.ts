import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";
import { reconcileManagerReceipts } from "../mcp/managerReceiptWorker.ts";
import { internalTurn } from "../orchestration-v2/managerForeground.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Persistence from "../persistence/Sqlite.ts";
import {
  dispatchLedgerWake,
  readLedgerWake,
  isDailyLedgerHome,
  readFollowResults,
  registerFollowResult,
  ledgerBatchTitle,
} from "./ledgerWake.ts";

const owner = ThreadId.make("manager");
const id = "1".repeat(64);

it("uses the first task number or a clock time without projecting notice text", () => {
  assert.equal(ledgerBatchTitle(["private", "任务T42、T400"], 0), "台账同步 · T42 · 2 条");
  assert.match(ledgerBatchTitle(["secretT123-part"], 0), /^台账同步 · \d{2}:\d{2} · 1 条$/u);
});

it.effect("accepts the daily symlink and rejects other or missing server profiles", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const daily = path.join(dir, ".z3-code", "userdata");
    yield* fs.makeDirectory(daily, { recursive: true });
    yield* fs.symlink(path.join(dir, ".z3-code"), path.join(dir, "daily"));
    assert.isTrue(yield* isDailyLedgerHome(path.join(dir, "daily", "userdata"), daily));
    assert.isFalse(yield* isDailyLedgerHome(dir, daily));
    assert.isFalse(yield* isDailyLedgerHome(path.join(dir, "missing"), daily));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
it.effect("reads only pending rows from the private ledger, never a supplied prompt", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const file = (yield* Path.Path).join(dir, "ledger.sqlite");
    const db = new NodeSqlite.DatabaseSync(file);
    try {
      db.exec(
        "CREATE TABLE meta(key PRIMARY KEY,value); CREATE TABLE notices(key PRIMARY KEY,body,state); INSERT INTO notices VALUES ('t400','T400','pending'),('t405','T405','moot')",
      );
      db.prepare("INSERT INTO meta VALUES ('manager_wake_v1',?)").run(
        encodeJson({ id, owner, keys: ["t400", "t405"], text: "forged" }),
      );
      assert.deepEqual(readLedgerWake(file), { id, owner, bodies: ["T400"] });
      db.exec("INSERT INTO meta VALUES ('notify','off')");
      assert.isUndefined(readLedgerWake(file));
    } finally {
      db.close();
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("does not grant internal visibility to matching text, MCP or explicit schedules", () => {
  const input = {
    type: "message.dispatch",
    commandId: CommandId.make("c"),
    messageId: MessageId.make("message:launch-notice:test"),
    threadId: owner,
    text: "[台账提醒]",
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    createdBy: "agent",
    creationSource: "server",
    notification: { source: { kind: "system" }, outcome: "completed", summary: "done" },
  } as const;
  assert.isUndefined(internalTurn(input, []));
  const parentRunId = RunId.make("ordinary");
  const delegate = {
    ...input,
    notification: undefined,
    delegatedCompletion: { parentRunId, generation: 1, taskIds: [] },
  };
  assert.isUndefined(internalTurn(delegate, []));
  const parent = makeRun(owner, parentRunId, DateTime.makeUnsafe(0), {
    internalDelivery: { origin: "inspection", visibility: "attention" },
  });
  assert.equal(internalTurn(delegate, [parent])?.origin, "continuation");
  assert.equal(
    internalTurn({ ...input, notification: { ...input.notification, sourceRunId: parentRunId } }, [
      parent,
    ])?.origin,
    "continuation",
  );
  assert.isUndefined(internalTurn({ ...input, createdBy: "user", creationSource: "web" }, []));
  assert.isUndefined(internalTurn({ ...input, creationSource: "mcp" }, []));
  assert.isUndefined(
    internalTurn({ ...input, scheduledTaskId: ScheduledTaskId.make("daily") }, []),
  );
  assert.isUndefined(internalTurn({ ...input, notification: undefined }, []));
});

it.effect(
  "isolates ledger batches with no foreground run and a single durable receipt on replay",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const child = ThreadId.make("ledger-child");
      const projectId = ProjectId.make("project:test");
      const runId = RunId.make("isolated");
      const keys: string[] = [];
      const retired = ThreadId.make("retired");
      const layer = makeScheduledTaskServiceLayer({
        sql,
        scheduler: { register: () => Effect.void },
        decorateThreadManagement: (real) => ({
          ...real,
          managerReceipts: {
            ...real.managerReceipts!,
            enabled: true,
            owns: (parent) => Effect.succeed(parent.id === owner),
          },
          sendToThread: () => Effect.die("foreground send"),
        }),
        decorateLaunch: (real) => ({
          ...real,
          launch: (input) =>
            Effect.gen(function* () {
              assert.equal(input.creationSource, "server");
              assert.equal(input.createdBy, "agent");
              assert.equal(input.allowFallback, false);
              assert.equal(input.title, "台账同步 · T400 · 2 条");
              assert.include(input.initialMessage!.text, "T405");
              assert.include(input.initialMessage!.text, "T400");
              keys.push(input.commandId);
              const now = yield* DateTime.now;
              const stub = makeStubLaunchResult(child, input);
              return {
                ...stub,
                projection: {
                  ...stub.projection,
                  runs: [
                    makeRun(child, runId, now, { userMessageId: input.initialMessage!.messageId! }),
                  ],
                },
              };
            }),
        }),
      });
      yield* Effect.gen(function* () {
        const now = yield* DateTime.now;
        const sink = yield* EventSinkV2;
        yield* sink.write({
          events: [
            {
              id: EventId.make("seed"),
              type: "thread.created",
              threadId: owner,
              occurredAt: now,
              payload: makeThread(owner, now, { projectId, pinnedAt: now }),
            },
          ],
        });
        const wake = { owner: retired, id, bodies: ["T400", "T405"] };
        const threads = yield* ThreadManagementService;
        yield* threads.managerReceipts!.publish(
          {
            source: "background",
            key: "ledger-failure:" + id,
            internalDelivery: { origin: "ledger", visibility: "attention" },
            parentThreadId: owner,
            parentProjectId: projectId,
            parentRunId: null,
            status: "failed",
          },
          "Delivery failed",
        );
        yield* dispatchLedgerWake(wake, owner);
        yield* dispatchLedgerWake(wake, owner);
        assert.deepEqual(keys, ["ledger:" + id]);
        const records = yield* threads.getThreadRecords(owner, ["messages", "turnItems", "runs"]);
        assert.deepEqual(records.runs, []);
        assert.deepEqual(records.messages, []);
        const all = records.turnItems.flatMap((i) =>
          i.type === "system_notice" ? [i.managerCompletionReceipt] : [],
        );
        assert.equal(all.find((r) => r?.key === "ledger-failure:" + id)?.status, "completed");
        const receipts = all.filter((r) => r?.key === "ledger:" + id);
        assert.equal(receipts.length, 1);
        assert.equal(receipts[0]?.requestedRunId, runId);
        assert.equal(receipts[0]?.childThreadId, child);
        assert.deepEqual(receipts[0]?.internalDelivery, {
          origin: "ledger",
          visibility: "attention",
        });
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(Persistence.layerMemory)),
);

it.effect(
  "uses only new, enabled, versioned and uniquely bound final continuation deliveries",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = (yield* fs.makeTempDirectoryScoped()) + "/ledger.sqlite";
      const db = new NodeSqlite.DatabaseSync(file);
      try {
        db.exec(`CREATE TABLE meta(key PRIMARY KEY,value);
       CREATE TABLE tasks(id,intent,version);
       CREATE TABLE bindings(task_id,kind,ref,released_at);
       INSERT INTO meta VALUES('source:follow','on');
       INSERT INTO tasks VALUES('T4','do',5);
       INSERT INTO bindings VALUES('T4','thread','child',NULL);`);
        const plan = {
          task: "T4",
          version: 5,
          owner,
          thread: "child",
          run: "r",
          message: "msg",
          key: "follow-" + id,
          state: "stopped",
          notifyOwner: true,
        };
        for (const patch of [
          { version: 4 },
          { state: "armed" },
          { notifyOwner: false },
          { task: "T5" },
          {},
        ]) {
          db.prepare("INSERT OR REPLACE INTO meta VALUES('follow:T4',?)").run(
            encodeJson({ ...plan, ...patch }),
          );
          assert.equal(readFollowResults(file).length, Object.keys(patch).length ? 0 : 1);
        }
        db.exec("UPDATE bindings SET released_at='today'");
        assert.deepEqual(readFollowResults(file), []);
        db.exec("UPDATE bindings SET released_at=NULL; INSERT INTO meta VALUES ('notify','off')");
        assert.deepEqual(readFollowResults(file), []);
      } finally {
        db.close();
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "recovers a single manager watch for the last CLI delivery and rejects unrelated messages",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const child = ThreadId.make("child");
      const run = RunId.make("auto");
      const message = MessageId.make("msg");
      const projectId = ProjectId.make("project:test");
      const plan = { task: "T4", owner, thread: child, run, message, key: "follow-" + id };
      const layer = makeScheduledTaskServiceLayer({
        sql,
        scheduler: { register: () => Effect.void },
        decorateThreadManagement: (real) => ({
          ...real,
          managerReceipts: {
            ...real.managerReceipts!,
            enabled: true,
            owns: (p) => Effect.succeed(p.id === owner),
          },
        }),
      });
      yield* Effect.gen(function* () {
        const now = yield* DateTime.now;
        const earlier = DateTime.subtract(now, { minutes: 1 });
        const sink = yield* EventSinkV2;
        const payload = makeRun(child, run, now, { userMessageId: message, ordinal: 2 });
        yield* sink.write({
          events: [
            {
              id: EventId.make("owner"),
              type: "thread.created",
              threadId: owner,
              occurredAt: earlier,
              payload: makeThread(owner, earlier, { projectId, pinnedAt: earlier }),
            },
            {
              id: EventId.make("child"),
              type: "thread.created",
              threadId: child,
              occurredAt: earlier,
              payload: makeThread(child, earlier, { projectId }),
            },
            {
              id: EventId.make("source"),
              type: "message.updated",
              threadId: child,
              occurredAt: earlier,
              payload: makeMessage(child, MessageId.make("first"), earlier, {
                role: "user",
                createdBy: "agent",
                creationSource: "mcp",
                senderThreadId: owner,
              }),
            },
            {
              id: EventId.make("run"),
              type: "run.created",
              threadId: child,
              runId: run,
              occurredAt: now,
              payload,
            },
            {
              id: EventId.make("msg"),
              type: "message.updated",
              threadId: child,
              occurredAt: now,
              payload: makeMessage(child, message, now, {
                role: "user",
                runId: run,
                createdBy: "agent",
                creationSource: "mcp",
                text:
                  "Before any work run ze-todo resume-work T4 --key " +
                  plan.key +
                  " --json. Stop on refusal.",
              }),
            },
          ],
        });
        const threads = yield* ThreadManagementService;
        yield* registerFollowResult({ ...plan, key: "follow-" + "a".repeat(64) });
        yield* registerFollowResult({ ...plan, message: MessageId.make("wrong") });
        assert.lengthOf((yield* threads.getThreadRecords(owner, ["turnItems"])).turnItems, 0);
        yield* registerFollowResult(plan);
        yield* registerFollowResult(plan);
        const saved = (yield* threads.getThreadRecords(owner, ["turnItems"])).turnItems.flatMap(
          (i) => (i.type === "system_notice" ? [i.managerCompletionReceipt] : []),
        );
        assert.equal(saved.length, 1);
        assert.equal(saved[0]?.requestedRunId, run);
        assert.equal(saved[0]?.launchNoticeLink, child);
        assert.equal(saved[0]?.noticeSend?.messageId, message);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(Persistence.layerMemory)),
);

it.effect(
  "archives only successful one-shot ledger batches, retaining the source and result across replay",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const layer = () =>
        makeScheduledTaskServiceLayer({
          sql,
          scheduler: { register: () => Effect.void },
        });
      const cases = [
        "done",
        "failed",
        "waiting",
        "steered",
        "pinned",
        "queued",
        "other",
        "renamed",
        "rejected",
      ] as const;
      const projectId = ProjectId.make("project:test");
      const now = yield* DateTime.now;
      yield* Effect.gen(function* () {
        const sink = yield* EventSinkV2;
        const threads = yield* ThreadManagementService;
        yield* sink.write({
          events: [
            threadCreatedEvent("manager", makeThread(owner, now, { projectId, pinnedAt: now })),
          ],
        });
        for (const [index, name] of cases.entries()) {
          const child = ThreadId.make(name);
          const runId = RunId.make("run:" + name);
          const key = "ledger:" + String(index).repeat(64);
          const messageId = MessageId.make(key);
          const origin = { createdBy: "agent", creationSource: "server" } as const;
          yield* sink.write({
            events: [
              threadCreatedEvent(
                "thread:" + name,
                makeThread(child, now, {
                  ...origin,
                  projectId,
                  title: name === "renamed" ? "My follow-up" : "台账同步 · T400 · 2 条",
                  titleRenamed: true,
                  pinnedAt: name === "pinned" ? now : null,
                }),
              ),
              runEvent(
                "start:" + name,
                "run.created",
                makeRun(child, runId, now, {
                  userMessageId: messageId,
                  status: name === "failed" ? "failed" : "completed",
                  completedAt: now,
                }),
              ),
              messageUpdatedEvent(
                "prompt:" + name,
                makeMessage(child, messageId, now, {
                  ...origin,
                  role: "user",
                  runId,
                }),
              ),
              messageUpdatedEvent(
                "answer:" + name,
                makeMessage(child, MessageId.make("answer:" + name), now, {
                  runId,
                  text: "finished " + name,
                }),
              ),
            ],
          });
          if (name === "steered")
            yield* sink.write({
              events: [
                messageUpdatedEvent(
                  "steer",
                  makeMessage(child, MessageId.make("follow-up"), now, { role: "user", runId }),
                ),
              ],
            });
          if (name === "queued")
            yield* sink.write({
              events: [
                runEvent(
                  "queue",
                  "run.created",
                  makeRun(child, RunId.make("next"), now, { status: "queued", ordinal: 2 }),
                ),
                messageUpdatedEvent(
                  "next-message",
                  makeMessage(child, MessageId.make("message:next"), now, {
                    role: "user",
                    runId: RunId.make("next"),
                  }),
                ),
              ],
            });
          if (name === "waiting")
            yield* sink.write({
              events: [
                {
                  id: EventId.make("question"),
                  type: "runtime-request.updated",
                  threadId: child,
                  runId,
                  occurredAt: now,
                  payload: {
                    id: RuntimeRequestId.make("request"),
                    nodeId: NodeId.make("node"),
                    providerTurnId: null,
                    nativeRequestRef: null,
                    kind: "user_input",
                    status: "pending",
                    responseCapability: { type: "message" },
                    createdAt: now,
                    resolvedAt: null,
                  },
                },
              ],
            });
          yield* threads.managerReceipts!.publish(
            {
              source: "background",
              internalDelivery: {
                origin: name === "other" ? "inspection" : "ledger",
                visibility: "attention",
              },
              key,
              parentThreadId: owner,
              parentProjectId: projectId,
              parentRunId: null,
              childThreadId: child,
              childProjectId: projectId,
              requestedRunId: runId,
              status: "running",
            },
            "Ledger batch",
          );
        }
      }).pipe(Effect.provide(layer()));

      const sweep = reconcileManagerReceipts(EnvironmentId.make("here"));
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagementService;
        const receipts = threads.managerReceipts!;
        yield* sweep.pipe(
          Effect.provideService(ThreadManagementService, {
            ...threads,
            // The question appears between the unlocked status read and the archive.
            getThreadShell: (child) =>
              threads
                .getThreadShell(child)
                .pipe(
                  Effect.map((shell) =>
                    child === "waiting" && shell
                      ? { ...shell, pendingRuntimeRequest: null }
                      : shell,
                  ),
                ),
            archiveLedgerBatch: (receipt) =>
              receipt.childThreadId === "rejected"
                ? Effect.fail(
                    new OrchestratorDispatchError({
                      commandId: CommandId.make("rejected"),
                      commandType: "thread.archive",
                      cause: "Archive denied",
                    }),
                  )
                : threads.archiveLedgerBatch!(receipt),
            managerReceipts: {
              ...receipts,
              // Simulate a restart between committing the archive and the final receipt.
              publish: (receipt, detail, itemId) =>
                receipt.childThreadId === "done"
                  ? Effect.void
                  : receipts.publish(receipt, detail, itemId),
            },
          }),
        );
        assert.isNotNull(
          (yield* threads.getThreadRecords(ThreadId.make("done"), [])).thread.archivedAt,
        );
      }).pipe(Effect.provide(layer()));
      yield* Effect.gen(function* () {
        yield* sweep;
        const threads = yield* ThreadManagementService;
        const { turnItems } = yield* threads.getThreadRecords(owner, ["turnItems"]);
        assert.equal(turnItems.length, cases.length);
        for (const name of cases) {
          const { thread } = yield* threads.getThreadRecords(ThreadId.make(name), []);
          const item = turnItems.find(
            (entry) =>
              entry.type === "system_notice" &&
              entry.managerCompletionReceipt?.childThreadId === name,
          );
          assert.isTrue(item?.type === "system_notice");
          if (item?.type !== "system_notice") continue;
          const receipt = item.managerCompletionReceipt!;
          assert.equal(
            receipt.status,
            name === "waiting" ? "approval_pending" : name === "failed" ? "failed" : "completed",
            name,
          );
          assert.equal(
            receipt.internalDelivery?.origin,
            name === "other" ? "inspection" : "ledger",
          );
          if (name === "done") assert.include(item.message, "finished done");
          assert.equal(thread.archivedAt !== null, name === "done", name);
        }
      }).pipe(Effect.provide(layer()));
    }).pipe(
      Effect.provide(Persistence.layerMemory),
      Effect.provideService(HostProcess.Environment, { Z3_GUAGUA_DOT: "1" }),
    ),
);
