import * as NodeNet from "node:net";
import * as NodeSqlite from "node:sqlite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  canonicalJsonDigest,
  CommandId,
  EventId,
  type ManagerCompletionReceipt,
  MessageId,
  NodeId,
  type OrchestrationV2NotificationSource,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

import {
  TEST_PROVIDER_INSTANCE_ID,
  TEST_PROVIDER_DRIVER,
  makePersistenceLayers,
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  turnItemUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { planProjectCommand } from "../orchestration-v2/ProjectCommands.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ServerConfig } from "../config.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import * as GuaguaDotConfig from "./enabled.ts";
import { makeNotices, makeWorkObserver, openInbox, serve } from "./service.ts";

function sendFrame(file: string, frame: unknown) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = NodeNet.createConnection(file);
    socket.once("error", reject);
    socket.once("connect", () => socket.write(JSON.stringify(frame) + "\n"));
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.once("end", () => {
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(error);
      }
    });
  });
}

const { layerAll, layerDatabase } = makePersistenceLayers();
const runtime = ProviderReplayHarness.layerWithRegistry(
  { name: "dot-voice" },
  ProviderAdapterRegistry.layerSingle({
    instanceId: TEST_PROVIDER_INSTANCE_ID,
    driver: TEST_PROVIDER_DRIVER,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("Dot tests must not contact a provider"),
  }),
  { databaseLayer: layerDatabase, runEffectWorker: false },
);
const layer = ProjectStore.layer.pipe(
  Layer.provideMerge(Layer.merge(layerAll, runtime)),
  Layer.provideMerge(NodeServices.layer),
);

const setupManager = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = yield* fs.makeTempDirectoryScoped();
  const stateDir = yield* fs.realPath(temp);
  const root = path.join(stateDir, ".z3-code-dot");
  yield* fs.makeDirectory(path.join(root, "state"), { recursive: true });
  const file = path.join(root, "state", "main_thread.json");
  const sink = yield* EventSinkV2;
  const projections = yield* ProjectionStoreV2;
  const now = yield* DateTime.now;
  const projectId = ProjectId.make("dot");
  const commandId = CommandId.make("create-dot");
  const planned = planProjectCommand({
    command: {
      type: "project.create",
      commandId,
      projectId,
      title: "Z3 Dot",
      workspaceRoot: root,
    },
    state: { project: undefined, workspaceOwner: undefined },
    eventId: EventId.make("dot-created"),
    now,
  });
  assert.isTrue(Result.isSuccess(planned));
  if (!Result.isSuccess(planned)) return yield* Effect.die(planned.failure);
  yield* sink.commitProjectCommand({
    commandId,
    projectId,
    commandType: "project.create",
    acceptedAt: now,
    event: planned.success,
  });
  const id = ThreadId.make("manager");

  return { fs, path, stateDir, root, file, sink, projections, now, projectId, id };
});

it.effect(
  "routes passive receipts and results to the current pinned manager without starting a turn",
  () =>
    Effect.gen(function* () {
      const { fs, path, stateDir, root, file, sink, projections, now, projectId, id } =
        yield* setupManager;
      const other = ThreadId.make("not-pinned");
      const run = makeRun(id, RunId.make("previous"), now);
      yield* sink.write({
        events: [
          threadCreatedEvent("manager-created", makeThread(id, now, { projectId, pinnedAt: now })),
          threadCreatedEvent("other-created", makeThread(other, now, { projectId })),
          runEvent("previous-run", "run.created", run),
        ],
      });
      const { manager, publish, resolveHandoffTarget, publishHandoff } = yield* makeNotices(root);
      assert.isNull(yield* manager);
      yield* fs.writeFileString(file, JSON.stringify({ thread_id: other }));
      assert.isNull(yield* manager);
      yield* fs.writeFileString(file, JSON.stringify({ thread_id: id }));
      assert.equal((yield* manager)?.id, id);
      const afterSequence = yield* sink.latestSequence({ threadId: id });
      const live = yield* sink
        .stream({ threadId: id, afterSequence })
        .pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
      const demo = path.join(root, "fixtures", "dot-demo");
      yield* fs.makeDirectory(demo, { recursive: true });
      yield* fs.writeFileString(path.join(demo, "README.md"), "fixture");
      const uid = yield* HostProcess.UserId;
      if (uid === undefined) return;
      yield* openInbox(root, stateDir, uid);
      const dir = path.join(stateDir, "guagua-dot");
      const auth = yield* fs.readFileString(path.join(dir, "auth"));
      const input = {
        requestId: "test",
        projectScope: "dot-demo",
        goal: "列出顶层文件",
        allowedActions: ["read_only"],
        acceptanceCriteria: "返回文件名",
      };
      const reply = yield* Effect.promise(
        () =>
          new Promise<string>((resolve, reject) => {
            const socket = NodeNet.createConnection(path.join(dir, "api.sock"));
            socket.once("error", reject);
            socket.once("connect", () =>
              socket.write(JSON.stringify({ auth, action: "dispatch", input }) + "\n"),
            );
            let data = "";
            socket.setEncoding("utf8");
            socket.on("data", (chunk) => {
              data += chunk;
            });
            socket.once("end", () => resolve(data));
          }),
      );
      const { taskId } = JSON.parse(reply) as { taskId: string };
      assert.isString(taskId);
      const seen = yield* Fiber.join(live);
      assert.deepEqual(
        Array.from(seen, (entry) => entry.event.type),
        ["turn-item.updated", "turn-item.updated"],
      );
      yield* publish({
        taskId,
        projectScope: input.projectScope,
        goal: input.goal,
        status: "accepted",
        summary: null,
      });
      const result = {
        taskId: "real-task",
        projectScope: "workspace-status",
        goal: "跨挂断只读巡检",
        status: "completed",
        summary: "内存空闲 32%",
      };
      yield* publish(result);
      yield* publish(result);
      const records = yield* projections.getThreadRecords(id, ["turnItems", "messages", "runs"]);
      assert.equal(records.messages.length, 0);
      assert.equal(records.runs.length, 1);
      assert.deepEqual(
        records.turnItems.map((item) => item.type),
        ["system_notice", "system_notice", "system_notice"],
      );
      assert.deepEqual(
        records.turnItems.map((item) => item.runId),
        [run.id, run.id, run.id],
      );
      const text = records.turnItems.map((item) =>
        item.type === "system_notice" ? item.message : "",
      );
      assert.include(text[0] ?? "", "已接单");
      assert.include(text[2] ?? "", "Dot · workspace-status · real-tas · completed · 内存空闲 32%");
      assert.include(text[1] ?? "", "README.md");
      assert.equal((yield* projections.getThreadRecords(other, ["turnItems"])).turnItems.length, 0);

      const target = yield* resolveHandoffTarget;
      assert.isNotNull(target);
      if (!target) return;
      // Handoff travels to the accepted parent even if a new manager is pinned
      // between persistence in the bridge and publication to the event log.
      yield* sink.write({
        events: [
          {
            id: EventId.make("pin-other"),
            type: "thread.pinned",
            threadId: other,
            occurredAt: now,
            payload: makeThread(other, now, { projectId, pinnedAt: now }),
          },
        ],
      });
      yield* fs.writeFileString(file, JSON.stringify({ thread_id: other }));
      assert.equal((yield* manager)?.id, other);
      const handoff = {
        handoffId: "fake-handoff",
        requestId: "fake-request",
        deliveryToken: "fake-token",
        kind: "todo" as const,
        text: "第一行\n第二行：仅记录，不执行",
        target,
        status: "accepted" as const,
        createdAt: "",
        updatedAt: "",
      };
      assert.equal(yield* publishHandoff(handoff), "delivered");
      assert.equal(yield* publishHandoff(handoff), "delivered");
      const after = yield* projections.getThreadRecords(id, ["turnItems", "messages", "runs"]);
      assert.equal(after.runs.length, 1);
      assert.equal(after.messages.length, 0);
      const items = after.turnItems.filter((item) => item.id === "dot:handoff:fake-handoff");
      assert.lengthOf(items, 1);
      const item = items[0];
      assert.equal(item?.type, "system_notice");
      if (item?.type === "system_notice") {
        assert.include(item.message, "未授权执行或创建待办");
        assert.include(item.message, handoff.text);
      }
      assert.equal((yield* projections.getThreadRecords(other, ["turnItems"])).turnItems.length, 0);

      yield* sink.write({
        events: [
          {
            id: EventId.make("archive-old"),
            type: "thread.archived",
            threadId: id,
            occurredAt: now,
            payload: makeThread(id, now, { projectId, archivedAt: now }),
          },
        ],
      });
      assert.equal(yield* publishHandoff({ ...handoff, handoffId: "blocked-handoff" }), "blocked");
      assert.equal((yield* projections.getThreadRecords(other, ["turnItems"])).turnItems.length, 0);

      // Exercise the real socket -> durable ledger -> authenticated service ->
      // timeline projection path, not only the bridge and service in isolation.
      const send = (action: string, input: unknown) =>
        sendFrame(path.join(dir, "api.sock"), { auth, action, input });
      const payload = { requestId: "socket-handoff", kind: "suggestion", text: "多行\n只记录" };
      const receipt = yield* Effect.promise(() => send("handoff", payload));
      assert.isString(receipt.handoffId);
      yield* Effect.promise(async () => {
        await expect
          .poll(async () => (await send("status", { requestId: payload.requestId })).status)
          .toBe("delivered");
      });
      const duplicate = yield* Effect.promise(() => send("handoff", payload));
      assert.equal(duplicate.deliveryToken, receipt.deliveryToken);
      const socketRecords = yield* projections.getThreadRecords(other, [
        "turnItems",
        "runs",
        "messages",
      ]);
      assert.lengthOf(socketRecords.turnItems, 1);
      assert.lengthOf(socketRecords.runs, 0);
      assert.lengthOf(socketRecords.messages, 0);
      const socketItem = socketRecords.turnItems[0];
      assert.equal(socketItem?.type, "system_notice");
      if (socketItem?.type === "system_notice") assert.include(socketItem.message, payload.text);
    }).pipe(Effect.provide(layer)),
);

it.live(
  "opens the passive socket from the home opt-in without launchd and honors a forced stop",
  () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.UserId) === undefined) return;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const root = path.join(home, ".z3-code-dot");
      yield* fs.makeDirectory(path.join(root, "state"), { recursive: true });
      const config = yield* ServerConfig.pipe(Effect.provide(ServerConfig.layerTest(home, home)));
      const socket = path.join(config.stateDir, "guagua-dot", "api.sock");
      yield* fs.writeFileString(path.join(config.stateDir, "guagua-dot.json"), '{"enabled":true}');
      const run = (env: NodeJS.ProcessEnv) =>
        serve.pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Environment, env),
          Effect.provideService(ServerConfig, config),
          Effect.provideService(ServerRuntimeStartup, {
            awaitCommandReady: Effect.void,
            markHttpListening: Effect.void,
            enqueueCommand: (command) => command,
          }),
          Effect.provide(GuaguaDotConfig.layer(config.stateDir)),
        );
      yield* run({ Z3_GUAGUA_DOT: "0" }).pipe(Effect.timeout("1 second"));
      assert.isFalse(yield* fs.exists(socket));
      yield* Effect.forkScoped(run({}));
      yield* Effect.promise(async () => {
        await expect.poll(() => sendFrame(socket, {})).toEqual({ error: "unauthorized" });
      });
      const auth = yield* fs.readFileString(path.join(config.stateDir, "guagua-dot", "auth"));
      const result = yield* Effect.promise(() =>
        sendFrame(socket, { auth, action: "work_request", input: {} }),
      );
      assert.deepEqual(result, { error: "forbidden" });
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("dispatches voice work through the real socket into one manager message and run", () =>
  Effect.gen(function* () {
    const { fs, path, stateDir, root, file, sink, projections, now, projectId, id } =
      yield* setupManager;
    const uid = yield* HostProcess.UserId;
    if (uid === undefined) return;
    yield* sink.write({
      events: [
        threadCreatedEvent("manager-created", makeThread(id, now, { projectId, pinnedAt: now })),
      ],
    });
    yield* fs.writeFileString(file, JSON.stringify({ thread_id: id }));
    yield* fs.writeFileString(
      path.join(stateDir, "guagua-dot.json"),
      JSON.stringify({ enabled: true, workRequestsEnabled: true }),
    );
    const dir = path.join(stateDir, "guagua-dot");
    const connect = Effect.gen(function* () {
      yield* openInbox(root, stateDir, uid).pipe(
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(GuaguaDotConfig.layer(stateDir)),
      );
      const auth = yield* fs.readFileString(path.join(dir, "auth"));
      return (action: string, input: unknown) =>
        sendFrame(path.join(dir, "api.sock"), { auth, action, input });
    });
    const input = {
      requestId: "voice-1",
      projectScope: "emochi-android",
      goal: "修复聊天列表闪烁，开 PR 并合并，不改生产门禁",
      acceptanceCriteria: "回归测试通过，勿未经单独确认发布/重启/更改生产权限，不发飞书",
      explicitActions: [
        "edit_code",
        "run_tests",
        "push_branch",
        "open_pr",
        "merge_pr",
        "commit",
        "delete_files",
        "build_dev",
      ],
      voiceConfirmedSummary: "已复述并确认",
    };
    yield* Effect.scoped(
      Effect.gen(function* () {
        const send = yield* connect;
        const bad = yield* Effect.promise(() =>
          send("work_request", {
            ...input,
            requestId: "denied-production",
            explicitActions: ["open_pr", "modify_production_config"],
          }),
        );
        assert.deepEqual(bad, { error: "production_blocked" });
        const outbound = yield* Effect.promise(() =>
          send("work_request", {
            ...input,
            requestId: "denied-outbound",
            explicitActions: ["merge_pr", "send_feishu"],
          }),
        );
        assert.deepEqual(outbound, { error: "feishu_blocked" });
        for (const [requestId, goal, error] of [
          ["mixed-target", "不要修改测试环境和直接发布到生产", "production_blocked"],
          ["positive-send", "特别通知飞书群", "feishu_blocked"],
          ["english-modifier", "deploy without asking to production", "production_blocked"],
          ["english-outbound", "post without waiting to Lark", "feishu_blocked"],
          ["incident-action", "检查线上日志并重启服务", "production_blocked"],
          ["incident-followup", "先查看线上日志，再把流量调到 50%", "production_blocked"],
        ] as const) {
          const denied = yield* Effect.promise(() =>
            send("work_request", { ...input, requestId, goal }),
          );
          assert.deepEqual(denied, { error });
          const receipt = yield* Effect.promise(() => send("status", { requestId }));
          expect(receipt).toEqual({ requestId, error, rejectedAt: expect.any(String) });
        }
        const first = yield* Effect.promise(() => send("work_request", input));
        expect(first).toMatchObject({
          status: "accepted",
          threadId: id,
          workRequestId: expect.any(String),
        });
        yield* Effect.promise(async () => {
          await expect
            .poll(async () => (await send("status", { workRequestId: first.workRequestId })).status)
            .toBe("delivered");
          expect(await send("work_request", input)).toEqual({ ...first, status: "delivered" });
          expect(await send("work_request", { ...input, explicitActions: [] })).toEqual({
            error: "request_conflict",
          });
        });
        const records = yield* projections.getThreadRecords(id, ["messages", "runs"]);
        assert.lengthOf(records.messages, 1);
        assert.lengthOf(records.runs, 1);
        const text = records.messages[0]!.text;
        assert.include(text, "直接执行研发和 Z3 任务");
        assert.include(text, "生产 GrowthBook、家机 Air Core 配置");
        assert.include(text, "变更目标环境不明时先核实");
        assert.include(text, "飞书群聊、私聊外发须停下等承泽另行确认");
        assert.deepEqual(JSON.parse(text.split("\n").at(-1)!), {
          workRequestId: first.workRequestId,
          ...input,
        });
        assert.equal(records.messages[0]!.runId, records.runs[0]!.id);
        assert.notEqual(records.runs[0]!.status, "queued");
      }),
    );

    // Simulate shutdown after the orchestration commit but before recording delivery.
    const ledger = new NodeSqlite.DatabaseSync(path.join(dir, "tasks.sqlite"));
    try {
      ledger.exec("UPDATE voice_work SET status='accepted'");
    } finally {
      ledger.close();
    }
    const send = yield* connect;
    yield* Effect.promise(async () => {
      await expect
        .poll(async () => (await send("status", { requestId: input.requestId })).status)
        .toBe("delivered");
      const second = await send("work_request", { ...input, requestId: "voice-2" });
      expect(second.status).toBe("accepted");
      await expect
        .poll(async () => (await send("status", { requestId: "voice-2" })).status)
        .toBe("delivered");
    });
    const after = yield* projections.getThreadRecords(id, ["messages", "runs"]);
    assert.lengthOf(after.messages, 2);
    assert.lengthOf(after.runs, 2);
    assert.lengthOf(
      after.runs.filter((run) => run.status === "queued"),
      1,
    );
    // Same answer, different outcomes. No status requests drive the refresh.
    const first = after.runs.find((run) => run.status !== "queued")!;
    const second = after.runs.find((run) => run.status === "queued")!;
    const reply = (runId: RunId) => ({
      id: EventId.make(`reply:${runId}`),
      type: "message.updated" as const,
      threadId: id,
      runId,
      occurredAt: now,
      payload: makeMessage(id, MessageId.make(`reply:${runId}`), now, {
        runId,
        text: "2e2d6f6512",
      }),
    });
    yield* sink.write({
      events: [
        reply(second.id),
        runEvent("voice-failed", "run.updated", {
          ...second,
          status: "failed",
          startedAt: now,
          completedAt: now,
        }),
        reply(first.id),
        runEvent("voice-complete", "run.updated", {
          ...first,
          status: "completed",
          startedAt: now,
          completedAt: now,
        }),
      ],
    });
    yield* Effect.promise(async () => {
      using check = new NodeSqlite.DatabaseSync(path.join(dir, "tasks.sqlite"), {
        readOnly: true,
      });
      await expect
        .poll(() => check.prepare("SELECT status FROM voice_work ORDER BY requestId").all(), {
          timeout: 6000,
        })
        .toEqual([{ status: "succeeded" }, { status: "failed" }]);
      const a = await send("status", { requestId: input.requestId });
      const b = await send("status", { requestId: "voice-2" });
      expect(a).toMatchObject({
        status: "succeeded",
        executionConfirmed: true,
        summary: "Commit 2e2d6f6512",
      });
      expect(b).toMatchObject({
        status: "failed",
        executionConfirmed: true,
        summary: "执行轮次失败",
      });
      expect(a.deliveryToken).not.toBe(b.deliveryToken);
      expect(first.userMessageId).toBe(`dot:voice:${a.workRequestId}`);
      expect(second.userMessageId).toBe(`dot:voice:${b.workRequestId}`);
      expect(await send("work_request", input)).toEqual(a);
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

const launchFixture = Effect.gen(function* () {
  const { sink, now, projectId, id, projections } = yield* setupManager;
  const child = ThreadId.make("shared-child");
  const observe = yield* makeWorkObserver;
  yield* sink.write({
    events: [
      threadCreatedEvent("manager", makeThread(id, now, { projectId })),
      threadCreatedEvent("child", makeThread(child, now, { projectId })),
    ],
  });
  const work = (n: number) => {
    const runId = RunId.make("parent-" + n);
    const requested = RunId.make("child-" + n);
    const binding = {
      requestId: String(n),
      workRequestId: "work-" + n,
      runId,
      projectId,
      threadId: id,
    };
    const parent = makeRun(id, runId, now, {
      ordinal: n,
      userMessageId: MessageId.make("dot:voice:" + binding.workRequestId),
    });
    const receipt = (
      status: Extract<
        ManagerCompletionReceipt["status"],
        "running" | "failed" | "completed" | "cancelled"
      >,
      resultRunId?: RunId,
    ) =>
      turnItemUpdatedEvent("receipt-" + n + status, {
        id: TurnItemId.make("receipt-" + n),
        threadId: id,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: n,
        type: "system_notice",
        title: "watch",
        message: "same",
        level: "info",
        startedAt: now,
        updatedAt: now,
        completedAt: status === "running" ? null : now,
        status,
        managerCompletionReceipt: {
          source: "launch",
          key: canonicalJsonDigest([null, child, requested]),
          parentThreadId: id,
          parentProjectId: projectId,
          parentRunId: runId,
          childThreadId: child,
          childProjectId: projectId,
          requestedRunId: requested,
          status,
          ...(resultRunId ? { resultRunId } : {}),
        },
      });
    const start = [
      runEvent("parent-" + n, "run.created", parent),
      messageUpdatedEvent(
        "answer-" + n,
        makeMessage(id, MessageId.make("answer-" + n), now, { runId, text: "123456789a" }),
      ),
      runEvent(
        "child-" + n,
        "run.created",
        makeRun(child, requested, now, { ordinal: n, status: "running" }),
      ),
      receipt("running"),
    ];
    const finish = (
      status: "completed" | "failed" | "cancelled" | "interrupted",
      result = requested,
    ) => [
      runEvent(
        "end-" + n,
        "run.updated",
        makeRun(child, requested, now, { ordinal: n, status, completedAt: now }),
      ),
      receipt(status === "interrupted" ? "cancelled" : status, result),
    ];
    const wake = (ordinal: number, result: RunId, text: string) => {
      const key = [id, "", child, result].map(encodeURIComponent).join(":");
      const userMessageId = MessageId.make("message:launch-notice:" + key);
      const wakeId = RunId.make("wake-" + ordinal);
      return [
        runEvent(wakeId, "run.created", makeRun(id, wakeId, now, { ordinal, userMessageId })),
        messageUpdatedEvent(
          "notice-" + ordinal,
          makeMessage(id, userMessageId, now, {
            role: "user",
            createdBy: "agent",
            creationSource: "server",
            runId: wakeId,
            notification: { source: { kind: "system" }, outcome: "completed", summary: "same" },
          }),
        ),
        messageUpdatedEvent(
          "final-" + ordinal,
          makeMessage(id, MessageId.make("final-" + ordinal), now, { runId: wakeId, text }),
        ),
      ];
    };
    return { start, finish, wake, requested, runId, receipt, check: observe(binding) };
  };
  return { work, sink, projections, id, child, now };
});

it.effect("waits for an independent launch and takes only its final continuation notice", () =>
  Effect.gen(function* () {
    const { work, sink, child, now } = yield* launchFixture;
    const a = work(1);
    yield* sink.write({ events: a.start });
    expect(yield* a.check).toMatchObject({ runId: a.runId, status: "waiting" });
    const final = RunId.make("restarted");
    // The worker queues the notice before persisting the terminal receipt.
    yield* sink.write({ events: a.wake(2, final, "abcdef3412") });
    expect(yield* a.check).toMatchObject({ runId: a.runId, status: "waiting" });
    yield* sink.write({
      events: [
        ...a.finish("completed", final),
        runEvent(
          "restarted",
          "run.created",
          makeRun(child, final, now, { ordinal: 2, restartContinuationOfRunId: a.requested }),
        ),
        ...a.wake(3, a.requested, "123456789a"),
      ],
    });
    expect(yield* a.check).toMatchObject({
      runId: a.runId,
      status: "succeeded",
      commit: "abcdef3412",
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "keeps concurrent requests on one child separate across reordered and unrelated wakes",
  () =>
    Effect.gen(function* () {
      const { work, sink, projections, id } = yield* launchFixture;
      const a = work(1),
        b = work(2);
      yield* sink.write({
        events: [
          ...a.start,
          ...b.start,
          ...b.finish("completed"),
          ...b.wake(3, b.requested, "abcdef1234"),
        ],
      });
      expect(yield* a.check).toMatchObject({ status: "waiting" });
      expect(yield* b.check).toMatchObject({ status: "succeeded", commit: "abcdef1234" });
      yield* sink.write({
        events: [
          ...a.finish("completed"),
          ...a.wake(4, a.requested, "abcdef1235"),
          ...a.wake(5, RunId.make("unrelated"), "abcdef1236"),
        ],
      });
      for (let i = 0; i < 2; i++) {
        expect(yield* b.check).toMatchObject({
          runId: b.runId,
          status: "succeeded",
          commit: "abcdef1234",
        });
        expect(yield* a.check).toMatchObject({
          runId: a.runId,
          status: "succeeded",
          commit: "abcdef1235",
        });
      }
      expect((yield* projections.getThreadRecords(id, ["runs"])).runs).toHaveLength(5);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each(["failed", "cancelled", "interrupted"] as const)(
  "does not report success when the independent launch is %s",
  (status) =>
    Effect.gen(function* () {
      const { work, sink } = yield* launchFixture;
      const a = work(1);
      yield* sink.write({ events: [...a.start, ...a.finish(status)] });
      expect(yield* a.check).toMatchObject({
        runId: a.runId,
        status: status === "failed" ? "failed" : "cancelled",
      });
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("uses the verified child answer when a terminal read suppresses the notice", () =>
  Effect.gen(function* () {
    const { work, sink, child, now } = yield* launchFixture;
    const a = work(1);
    yield* sink.write({
      events: [
        ...a.start,
        ...a.finish("completed"),
        messageUpdatedEvent(
          "child-answer",
          makeMessage(child, MessageId.make("child-answer"), now, {
            runId: a.requested,
            text: "abcd123456",
          }),
        ),
        ...a.wake(2, RunId.make("other"), "123456789a"),
      ],
    });
    expect(yield* a.check).toMatchObject({
      runId: a.runId,
      status: "succeeded",
      commit: "abcd123456",
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("rejects a notice whose result cannot be traced back to the requested child run", () =>
  Effect.gen(function* () {
    const { work, sink, child, now } = yield* launchFixture;
    const a = work(1);
    const foreign = RunId.make("unrelated-child-run");
    yield* sink.write({
      events: [
        ...a.start,
        ...a.finish("completed", foreign),
        runEvent("foreign", "run.created", makeRun(child, foreign, now, { ordinal: 2 })),
        ...a.wake(2, foreign, "abcdef1234"),
      ],
    });
    expect(yield* a.check).toMatchObject({ status: "waiting" });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("waits for all launches of one parent even after a successful wake", () =>
  Effect.gen(function* () {
    const { work, sink } = yield* launchFixture;
    const a = work(1),
      b = work(2);
    const extra = b.receipt("running").payload;
    assert.isTrue(extra.type === "system_notice");
    if (extra.type !== "system_notice" || !extra.managerCompletionReceipt)
      return yield* Effect.die("missing receipt");
    yield* sink.write({
      events: [
        ...a.start,
        ...a.finish("completed"),
        ...a.wake(2, a.requested, "abcdef1234"),
        turnItemUpdatedEvent("additional-launch", {
          ...extra,
          runId: a.runId,
          managerCompletionReceipt: { ...extra.managerCompletionReceipt, parentRunId: a.runId },
        }),
      ],
    });
    expect(yield* a.check).toMatchObject({ status: "waiting" });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each([
  "watch",
  "other watch",
  "provider",
  "command",
  "nested launch",
  "question",
  "foreign watch",
  "user",
  "external",
  "unrelated notice",
] as const)("verifies the recorded child result against the receipt lineage for %s", (kind) =>
  Effect.gen(function* () {
    const { work, sink, child, now } = yield* launchFixture;
    const a = work(1);
    const result = RunId.make("child-result");
    const stamp = {
      host: "github.com",
      repository: "example/project",
      number: 7,
      watchStartedAt: DateTime.formatIso(now),
      headSha: null,
      completionRunId: a.requested,
    };
    const foreign = { ...stamp, number: 8, completionRunId: RunId.make("other") };
    const sources: Record<typeof kind, OrchestrationV2NotificationSource> = {
      watch: { kind: "monitor", pullRequest: stamp },
      "other watch": { kind: "monitor", pullRequest: foreign, otherPullRequests: [stamp] },
      "foreign watch": { kind: "monitor", pullRequest: foreign },
      provider: { kind: "background_task" },
      command: { kind: "command" },
      "nested launch": { kind: "system" },
      question: { kind: "delegated_task", taskIds: [NodeId.make("question")] },
      user: { kind: "system" },
      external: { kind: "background_task" },
      "unrelated notice": { kind: "system" },
    };
    const userMessageId = MessageId.make(
      kind === "nested launch" ? "message:launch-notice:shared-child::nested:answer" : "wake",
    );
    yield* sink.write({
      events: [
        ...a.start,
        ...a.finish("completed", result),
        runEvent(
          "child-result",
          "run.created",
          makeRun(child, result, now, { ordinal: 2, userMessageId }),
        ),
        messageUpdatedEvent(
          "child-wake",
          makeMessage(child, userMessageId, now, {
            role: "user",
            runId: result,
            createdBy: kind === "user" ? "user" : "agent",
            creationSource:
              kind === "provider"
                ? "provider"
                : kind === "user"
                  ? "web"
                  : kind === "external"
                    ? "mcp"
                    : "server",
            ...(kind === "user"
              ? {}
              : { notification: { source: sources[kind], outcome: "completed", summary: "done" } }),
          }),
        ),
        // Subsequent activity must not replace the result frozen by the worker.
        runEvent("later", "run.created", makeRun(child, RunId.make("later"), now, { ordinal: 3 })),
        messageUpdatedEvent(
          "later-wake",
          makeMessage(child, MessageId.make("message:later"), now, {
            role: "user",
            runId: RunId.make("later"),
            createdBy: "agent",
            creationSource: "provider",
            notification: {
              source: { kind: "background_task" },
              outcome: "completed",
              summary: "done",
            },
          }),
        ),
        ...a.wake(2, result, "abcdef1234"),
      ],
    });
    if (
      kind === "foreign watch" ||
      kind === "user" ||
      kind === "external" ||
      kind === "unrelated notice"
    )
      expect(yield* a.check).toMatchObject({ status: "waiting" });
    else expect(yield* a.check).toMatchObject({ status: "succeeded", commit: "abcdef1234" });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
