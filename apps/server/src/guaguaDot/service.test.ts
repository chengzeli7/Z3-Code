import * as NodeNet from "node:net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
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
import { makeNotices, openInbox } from "./service.ts";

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
      const { manager, publish } = yield* makeNotices(root);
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
    }).pipe(Effect.provide(layer)),
);
