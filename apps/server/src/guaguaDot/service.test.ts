import * as NodeNet from "node:net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { CommandId, EventId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

import {
  makePersistenceLayers,
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { planProjectCommand } from "../orchestration-v2/ProjectCommands.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ServerConfig } from "../config.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import * as GuaguaDotConfig from "./enabled.ts";
import { makeNotices, openInbox, serve } from "./service.ts";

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

const { layerAll } = makePersistenceLayers();
const layer = ProjectStore.layer.pipe(
  Layer.provideMerge(layerAll),
  Layer.provideMerge(NodeServices.layer),
);

it.effect(
  "routes passive receipts and results to the current pinned manager without starting a turn",
  () =>
    Effect.gen(function* () {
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
      if (!Result.isSuccess(planned)) return;
      yield* sink.commitProjectCommand({
        commandId,
        projectId,
        commandType: "project.create",
        acceptedAt: now,
        event: planned.success,
      });
      const id = ThreadId.make("manager");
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
