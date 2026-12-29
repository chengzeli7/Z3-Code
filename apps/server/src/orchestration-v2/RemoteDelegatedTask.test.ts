import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ComposerContextId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DelegatedFrom,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  RuntimeRequestId,
  ProviderSessionId,
} from "@t3tools/contracts";
import { launchNoticeKey } from "./launchLineage.ts";
import {
  makeMessage,
  makeDynamicToolItem,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import { makeWorkObserver } from "../guaguaDot/service.ts";
import { registerCompletionNotice } from "../mcp/completionNotice.ts";
import { reconcileManagerReceipts } from "../mcp/managerReceiptWorker.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import * as Tracker from "../mcp/LaunchCompletionNoticeTracker.ts";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as TestClock from "effect/testing/TestClock";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as ProjectStore from "./ProjectStore.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { backgroundInvestigation } from "./managerForeground.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

// A delegated task whose child runs in a linked environment is recorded on
// its parent without a child thread here, and completing it wakes the parent
// the way a local child's result does.

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for delegated task records"),
} as ProviderAdapter.ProviderAdapter["Service"];

/** Every parent wake the orchestrator offers, for the tests to read. */
class Offers extends Context.Service<
  Offers,
  Ref.Ref<ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>>
>()("t3/orchestration-v2/RemoteDelegatedTask.test/Offers") {}
const layerOffers = Layer.effect(
  Offers,
  Ref.make<ReadonlyArray<ProviderContinuationRequests.ProviderContinuationRequest>>([]),
);
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "remote-delegated-task" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      continuationRequests: Layer.effect(
        ProviderContinuationRequests.ProviderContinuationRequests,
        Offers.pipe(
          Effect.map((offers) => ({
            offer: (request: ProviderContinuationRequests.ProviderContinuationRequest) =>
              Ref.update(offers, (seen) => [...seen, request]),
            take: Effect.never,
          })),
        ),
      ).pipe(Layer.provide(layerOffers)),
    },
  ),
  // The same memoized offers the queue above records into.
  layerOffers,
);

const seedLiveThread = (
  name: string,
  delegatedFrom?: OrchestrationV2DelegatedFrom,
  projectId = ProjectId.make("project:remote-delegated-task"),
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make(`thread:${name}`);
    const runId = RunId.make(`run:${name}`);
    const rootNodeId = NodeId.make(`node:${name}:root`);
    const providerThreadId = ProviderThreadId.make(`provider-thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: delegatedFrom ? "agent" : "user",
      creationSource: delegatedFrom ? "mcp" : "web",
      ...(delegatedFrom && { linkOrigin: { sessionId: "link", label: "Laptop" }, delegatedFrom }),
      commandId: CommandId.make(`command:create:${name}`),
      threadId,
      projectId,
      title: delegatedFrom ? "Worker" : "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* sink.write({
      commandId: CommandId.make(`command:seed:${name}`),
      events: [
        {
          id: EventId.make(`event:seed-provider-thread:${name}`),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: rootNodeId,
            nativeThreadRef: { driver, nativeId: `native:${name}`, strength: "strong" },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make(`event:seed-node:${name}`),
          type: "node.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: rootNodeId,
            threadId,
            runId,
            parentNodeId: null,
            rootNodeId,
            kind: "root_turn",
            status: "running",
            countsForRun: true,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        {
          id: EventId.make(`event:seed-run:${name}`),
          type: "run.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`message:seed-user:${name}`),
            rootNodeId,
            activeAttemptId: null,
            status: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
    return { threadId, runId, rootNodeId };
  });

const remoteChild = {
  environmentId: EnvironmentId.make("environment:box"),
  threadId: ThreadId.make("thread:on-the-box"),
  label: "Box",
};

it.layer(layerTest)("a delegated task in a linked environment", (it) => {
  it.effect("is recorded on its parent without a child thread here, once", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parent = yield* seedLiveThread("records");
      const request = {
        type: "delegated_task.remote.request" as const,
        commandId: CommandId.make("command:remote-delegate:records"),
        parentThreadId: parent.threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "Run the suite there.",
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        remoteChild,
        completionWake: "always" as const,
      };
      yield* orchestrator.dispatch(request);
      yield* orchestrator.dispatch(request);
      const projection = yield* orchestrator.getThreadProjection(parent.threadId);
      assert.equal(projection.subagents.length, 1);
      const [task] = projection.subagents;
      assert.equal(task?.childThreadId, null);
      assert.deepEqual(task?.remoteChild, remoteChild);
      assert.deepEqual(task?.modelSelection, modelSelection);
      assert.equal(task?.status, "running");
      const item = projection.turnItems.find((candidate) => candidate.type === "subagent");
      assert.deepEqual(item?.type === "subagent" ? item.remoteChild : undefined, remoteChild);
      // No thread was created here for the child.
      assert.equal(yield* orchestrator.getThreadShell(remoteChild.threadId), null);
      const other = yield* seedLiveThread("records-no-task");
      const index = yield* (yield* ProjectionStore.ProjectionStoreV2).listActiveShellIndex();
      assert.isTrue(index.find((entry) => entry.id === parent.threadId)?.hasRemoteTasks);
      assert.isFalse(index.find((entry) => entry.id === other.threadId)?.hasRemoteTasks);
      // Nothing here can cancel the task there, so it must not block archiving.
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("command:archive:records"),
        threadId: parent.threadId,
      });
      const archived = yield* orchestrator.getThreadProjection(parent.threadId);
      assert.isNotNull(archived.thread.archivedAt);
      assert.equal(archived.runs[0]?.delegatedCompletion?.disposition, "disposed");
      assert.equal(archived.subagents[0]?.completionDelivery?.state, "disposed");
    }),
  );

  it.effect("wakes its parent with the result when it completes there", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parent = yield* seedLiveThread("completes");
      const recorded = yield* orchestrator.dispatch({
        type: "delegated_task.remote.request",
        commandId: CommandId.make("command:remote-delegate:completes"),
        parentThreadId: parent.threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "Run the suite there.",
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        remoteChild,
        completionWake: "always",
      });
      const taskEvent = recorded.storedEvents.find(
        (stored) => stored.event.type === "subagent.updated",
      );
      const taskId =
        taskEvent?.event.type === "subagent.updated" ? taskEvent.event.payload.id : undefined;
      assert.isDefined(taskId);
      // Until it completes, it is open, and a restarted follower picks it up.
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const openFor = projections.getOpenRemoteDelegatedTasks.pipe(
        Effect.map((open) => open.filter((task) => task.parentThreadId === parent.threadId)),
      );
      assert.deepEqual(yield* openFor, [{ parentThreadId: parent.threadId, taskId: taskId! }]);
      const offers = yield* Offers;
      yield* Ref.set(offers, []);
      const complete = (result: string) =>
        orchestrator.dispatch({
          type: "delegated_task.remote.complete",
          commandId: CommandId.make(`command:remote-complete:${result}`),
          parentThreadId: parent.threadId,
          taskId: taskId!,
          status: "completed",
          result,
          stoppedThere: "ran-out",
        });
      yield* complete("All 412 tests pass on the box.");
      // A second report is refused, so the first result stands.
      const late = yield* complete("A late, different answer.").pipe(Effect.flip);
      assert.equal(late._tag, "OrchestratorDispatchError");

      const projection = yield* orchestrator.getThreadProjection(parent.threadId);
      const task = projection.subagents.find((candidate) => candidate.id === taskId);
      assert.equal(task?.status, "completed");
      assert.equal(task?.result, "All 412 tests pass on the box.");
      // The live parent run claimed it, so task_status acknowledges it as for a local child.
      assert.equal(task?.completionDelivery?.state, "claimed");
      // Nothing is left for the follower to pick up after a restart.
      assert.deepEqual(yield* openFor, []);
      const item = projection.turnItems.find(
        (candidate) => candidate.type === "subagent" && candidate.subagentId === taskId,
      );
      assert.equal(item?.status, "completed");
      // The parent's live run is offered the delivery, as for a local child.
      const delivery = projection.runs.find((run) => run.id === parent.runId)?.delegatedCompletion
        ?.delivery;
      assert.deepEqual(delivery?.taskIds, [taskId]);
      const offered = yield* Ref.get(offers);
      assert.equal(offered.length, 1);
      assert.equal(offered[0]?.threadId, parent.threadId);

      // The task has finished, but the parent has not acknowledged its result yet.
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("command:archive:completes"),
        threadId: parent.threadId,
      });
      const archived = yield* orchestrator.getThreadProjection(parent.threadId);
      assert.equal(archived.subagents[0]?.result, task?.result);
      assert.equal(archived.subagents[0]?.completionDelivery?.state, "disposed");
      assert.isNull(archived.runs[0]?.delegatedCompletion?.delivery);
    }),
  );
});

it.effect("keeps a remotely delegated worker open until its restart continuation settles", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const sink = yield* EventSink.EventSinkV2;
    const { threadId, runId } = yield* seedLiveThread("restart", {
      environmentId: EnvironmentId.make("environment:laptop"),
      threadId: ThreadId.make("thread:parent"),
      title: "Parent",
    });
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    const continuationId = RunId.make("run:continuation");
    const effectId = `effect:restart-continuation:${continuationId}`;
    yield* outbox.enqueue([
      {
        id: effectId,
        commandId: CommandId.make("command:restart-prepare"),
        threadId,
        request: { type: "provider-runtime.continue", sourceRunId: continuationId },
      },
    ]);
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make("event:shutdown"),
          type: "run.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: { ...run, status: "cancelled", completedAt: now },
        },
        // A second restart cancelled the continuation before its provider started.
        {
          id: EventId.make("event:second-shutdown"),
          type: "run.updated",
          threadId,
          runId: continuationId,
          occurredAt: now,
          payload: {
            ...run,
            id: continuationId,
            ordinal: 2,
            userMessageId: MessageId.make("message:continuation"),
            rootNodeId: null,
            restartContinuationOfRunId: runId,
            status: "cancelled",
            startedAt: null,
            completedAt: now,
          },
        },
      ],
    });
    const autoSettle = (phase: string) =>
      orchestrator.dispatch({
        type: "thread.auto-settle",
        commandId: CommandId.make(`command:auto-settle:${phase}`),
        threadId,
        snapshotAt: now,
      });
    const workerId = "worker";
    for (const phase of ["pending", "running"]) {
      if (phase === "running") yield* outbox.claimNext({ workerId });
      const error = yield* autoSettle(phase).pipe(Effect.flip);
      assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
    }
    assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.settledAt);

    assert.isTrue(yield* outbox.succeed({ effectId, workerId }));
    yield* autoSettle("done");
    assert.isNotNull((yield* orchestrator.getThreadProjection(threadId)).thread.settledAt);
  }).pipe(Effect.provide(layerTest)),
);

const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: "2026-12-10T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: modelSelection,
        scripts: [],
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    }),
  );

const managerLayer = Layer.mergeAll(
  layerTest,
  NodeServices.layer,
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
).pipe(Layer.provide(Layer.succeed(HostProcess.Environment, { Z3_GUAGUA_DOT: "1" })));

const managerFixture = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const fs = yield* FileSystem.FileSystem;
  const root = (yield* fs.makeTempDirectoryScoped()) + "/.z3-code-dot";
  yield* fs.makeDirectory(root + "/state", { recursive: true });
  yield* seedProject({
    projectId: ProjectId.make("project:remote-delegated-task"),
    title: "Z3 Dot",
    workspaceRoot: root,
  });
  const parent = yield* seedLiveThread("manager");
  const rotate = (thread_id: string) =>
    fs.writeFileString(root + "/state/main_thread.json", JSON.stringify({ thread_id }));
  yield* rotate(parent.threadId);
  yield* engine.dispatch({
    type: "thread.pin",
    threadId: parent.threadId,
    commandId: CommandId.make("pin:manager"),
  });
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const b = RunId.make("run:question-B");
  const beginB = Effect.gen(function* () {
    const original = (yield* engine.getThreadProjection(parent.threadId)).runs[0]!;
    yield* sink.write({
      events: [
        {
          id: EventId.make("end:first"),
          threadId: parent.threadId,
          type: "run.updated",
          runId: original.id,
          occurredAt: now,
          payload: { ...original, status: "completed", completedAt: now },
        },
        {
          id: EventId.make("start:B"),
          threadId: parent.threadId,
          type: "run.updated",
          runId: b,
          occurredAt: now,
          payload: { ...original, id: b, ordinal: 2, userMessageId: MessageId.make("question:B") },
        },
      ],
    });
  });
  const stream = (text: string, streaming: boolean) =>
    sink.write({
      events: [
        {
          id: EventId.make("stream:" + text),
          type: "turn-item.updated",
          threadId: parent.threadId,
          runId: b,
          occurredAt: now,
          payload: {
            type: "assistant_message",
            threadId: parent.threadId,
            runId: b,
            id: TurnItemId.make("item:B"),
            messageId: MessageId.make("B"),
            nodeId: parent.rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 20,
            status: streaming ? "running" : "completed",
            title: null,
            startedAt: now,
            completedAt: streaming ? null : now,
            updatedAt: now,
            text,
            streaming,
          },
        },
      ],
    });
  const snapshot = engine.getThreadProjection(parent.threadId);
  const verify = Effect.gen(function* () {
    const view = yield* snapshot;
    assert.deepEqual(
      view.runs.map((r) => [r.id, r.status]),
      [
        [parent.runId, "completed"],
        [b, "running"],
      ],
    );
    assert.equal(view.messages.length, 0);
    assert.deepEqual(
      view.turnItems.flatMap((i) =>
        i.type === "assistant_message" ? [[i.text, i.streaming]] : [],
      ),
      [["B...", true]],
    );
    assert.equal((yield* Ref.get(yield* Offers)).length, 0);
  });
  return { engine, parent, rotate, stream, snapshot, verify, beginB, root };
});

it.effect("receives A once during streaming B even after manager rotation and replay", () =>
  Effect.gen(function* () {
    const { engine, parent, rotate, stream, snapshot, verify, beginB } = yield* managerFixture;
    yield* engine.dispatch({
      type: "delegated_task.remote.request",
      commandId: CommandId.make("manager:A"),
      parentThreadId: parent.threadId,
      parentRunId: parent.runId,
      parentNodeId: parent.rootNodeId,
      task: "A",
      driver: ProviderDriverKind.make("remote"),
      modelSelection,
      remoteChild: { ...remoteChild, runId: RunId.make("A") },
      completionWake: "always",
    });
    const taskId = (yield* snapshot).subagents[0]!.id;
    yield* beginB;
    yield* stream("B...", true);
    yield* verify;
    yield* rotate("other");
    const complete = engine.dispatch({
      type: "delegated_task.remote.complete",
      commandId: CommandId.make("manager:finish"),
      parentThreadId: parent.threadId,
      taskId,
      status: "completed",
      result: "A result",
      resultRunId: RunId.make("continued:A"),
      stoppedThere: "ran-out",
    });
    yield* complete;
    yield* verify;
    yield* engine.recoverDelegatedTasks;
    yield* complete;
    yield* verify;
    const view = yield* snapshot;
    assert.equal(view.subagents[0]?.completionDelivery?.state, "delivered");
    assert.equal(view.subagents[0]?.managerCompletionReceipt?.resultRunId, "continued:A");
    assert.deepEqual(
      view.turnItems.flatMap((i) => (i.type === "subagent" ? [i.result] : [])),
      ["A result"],
    );
    yield* stream("B done", false);
    assert.deepEqual(
      (yield* snapshot).turnItems.flatMap((i) => (i.type === "assistant_message" ? [i.text] : [])),
      ["B done"],
    );
  }).pipe(Effect.provide(managerLayer)),
);

const here = EnvironmentId.make("here");
const reconcile = reconcileManagerReceipts(here);
const register = (
  child: { threadId: ThreadId; runId: RunId; projectId?: ProjectId },
  environmentId?: EnvironmentId,
  send?: {
    messageId: MessageId;
    notifyOnCompletion: boolean | undefined;
    sentAt?: number;
    taskId?: NodeId;
    standalone?: boolean;
  },
  callerId = ThreadId.make("thread:manager"),
) =>
  registerCompletionNotice(
    send
      ? {
          kind: "send",
          ...child,
          ...send,
          sentAt: send.sentAt ?? 0,
          delivery: "started",
          status: "running",
          ...(send.notifyOnCompletion === undefined &&
            !send.standalone && {
              delegatedFrom: {
                threadId: ThreadId.make("thread:manager"),
                environmentId: here,
                title: "Manager",
              },
            }),
        }
      : {
          kind: "launch",
          ...child,
          projectId: child.projectId ?? ProjectId.make("project:remote-delegated-task"),
        },
    environmentId,
  ).pipe(
    Effect.provideService(McpInvocationContext, {
      thread: {
        threadId: callerId,
        providerSessionId: "session",
        providerInstanceId: instanceId,
      },
      issuedAt: 0,
      environmentId: here,
      requestNamespace: "test",
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
    }),
  );

const endChild = (
  threadId: ThreadId,
  status: "completed" | "failed" | "cancelled",
  answer = "A result",
  failure?: "permission_error" | "transport_error",
) =>
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const run = (yield* engine.getThreadProjection(threadId)).runs.at(-1)!;
    yield* sink.write({
      events: [
        {
          id: EventId.make("child:end:" + run.id),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status, startedAt: run.startedAt ?? now, completedAt: now },
        },
        {
          id: EventId.make("child:answer:" + run.id),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            threadId,
            runId: run.id,
            id: TurnItemId.make("child:answer:" + run.id),
            nodeId: run.rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            ...(failure
              ? {
                  type: "error" as const,
                  status: "failed" as const,
                  failure: { class: failure, message: answer, code: null, retryable: null },
                }
              : {
                  type: "assistant_message" as const,
                  status: "completed" as const,
                  messageId: MessageId.make("answer:A"),
                  text: answer,
                  streaming: false,
                }),
          },
        },
      ],
    });
    return run.id;
  });

const frozen = "SNAPSHOT " + "a".repeat(64);
const seedReviewer = (
  threadId: ThreadId,
  verdict: string,
  key = "review",
  status: "completed" | "failed" | "cancelled" = "completed",
  executedModel = "gemini-4-neon-high",
) =>
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const run = (yield* engine.getThreadProjection(threadId)).runs.at(-1)!;
    const now = yield* DateTime.now;
    const providerInstanceId = ProviderInstanceId.make("antigravity");
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          type: "subagent.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          id: EventId.make(key + "-event:" + run.id),
          payload: {
            threadId,
            runId: run.id,
            parentNodeId: run.rootNodeId ?? NodeId.make("root:" + run.id),
            id: NodeId.make(key + ":" + run.id),
            origin: "app_owned",
            createdBy: "agent",
            driver: ProviderDriverKind.make("antigravity"),
            providerInstanceId,
            providerThreadId: null,
            childThreadId: ThreadId.make(key + "-child:" + run.id),
            nativeTaskRef: null,
            prompt: "Act as the review sub-agent for this task.\n\n" + frozen,
            title: "Review",
            model: "gemini-4-neon",
            modelSelection: {
              instanceId: providerInstanceId,
              model: "gemini-4-neon",
              options: [{ id: "thought_level", value: "high" }],
            },
            status,
            executedModel,
            result: status !== "completed" ? null : frozen + "\n" + verdict,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        },
      ],
    });
  });
const endReviewedStage = (threadId: ThreadId, answer: string) =>
  Effect.gen(function* () {
    if (answer === "PASS" || answer === "CHANGES_REQUESTED") yield* seedReviewer(threadId, answer);
    return yield* endChild(threadId, "completed", frozen + "\n" + answer);
  });

it.effect("initial review accepts the original manager MCP message only", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    const input = pipeline(parent, "review,verify");
    yield* engine.dispatch({ ...input, task: input.task + "\n" + frozen });
    const child = (yield* snapshot).subagents[0]!.childThreadId!;
    yield* endReviewedStage(child, "PASS");
    yield* engine.recoverDelegatedTasks;
    assert.include(
      (yield* engine.getThreadProjection(child)).messages.at(-1)!.text,
      "Background stage: verify",
    );
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("keeps the same snapshot on ledger decision resume without trusting the answer", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent));
    const task = (yield* snapshot).subagents[0]!;
    const child = task.childThreadId!;
    yield* endReviewedStage(child, "DONE");
    yield* engine.recoverDelegatedTasks;
    const paused = yield* endChild(
      child,
      "completed",
      "SNAPSHOT " + "f".repeat(64) + "\nAPPROVAL_PENDING",
    );
    yield* engine.recoverDelegatedTasks;
    const decision = {
      parent: parent.threadId,
      child,
      delegate: task.id,
      run: paused,
      questionId: 31,
      taskId: "T353",
      question: "Which file?",
      choice: "Only A",
    };
    assert.equal(yield* engine.acceptLedgerDecision!(decision, Effect.succeed(true)), "delivered");
    const request = (yield* engine.getThreadProjection(child)).messages.at(-1)!.text;
    assert.include(request, frozen);
    assert.notInclude(request, "f".repeat(64));
    yield* endReviewedStage(child, "PASS");
    yield* engine.recoverDelegatedTasks;
    assert.equal((yield* snapshot).subagents[0]!.status, "completed");
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["failed", "cancelled", "conflict", "wrong-model"] as const)(
  "checks the unique completed review receipt after %s",
  (scenario) =>
    Effect.gen(function* () {
      const { parent, engine, snapshot } = yield* managerFixture;
      yield* engine.dispatch(pipeline(parent));
      const child = (yield* snapshot).subagents[0]!.childThreadId!;
      yield* endReviewedStage(child, "DONE");
      yield* engine.recoverDelegatedTasks;
      if (scenario === "wrong-model") {
        yield* seedReviewer(child, "PASS", "wrong", "completed", "gemini-4-neon-medium");
        yield* endChild(child, "completed", frozen + "\nPASS");
      } else {
        yield* seedReviewer(
          child,
          "CHANGES_REQUESTED",
          "prior",
          scenario === "conflict" ? "completed" : scenario,
        );
        yield* endReviewedStage(child, "PASS");
      }
      yield* engine.recoverDelegatedTasks;
      assert.equal(
        (yield* snapshot).subagents[0]!.status,
        scenario === "conflict" || scenario === "wrong-model" ? "failed" : "completed",
      );
    }).pipe(Effect.provide(managerLayer)),
);

it.effect("blocks a coordinator that claims PASS without an independent result", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent, "implement,review,push"));
    const id = (yield* snapshot).subagents[0]!.childThreadId!;
    yield* endReviewedStage(id, "DONE");
    yield* engine.recoverDelegatedTasks;
    yield* endChild(id, "completed", frozen + "\nPASS");
    yield* engine.recoverDelegatedTasks;
    assert.equal((yield* snapshot).subagents[0]!.status, "failed");
    assert.lengthOf((yield* engine.getThreadProjection(id)).runs, 2);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(
  (["launch", "delegate"] as const).flatMap((source) =>
    (["completed", "failed", "cancelled"] as const).map((status) => ({ source, status })),
  ),
)("$source projects $status once without interrupting B", ({ source, status }) =>
  Effect.gen(function* () {
    const { engine, parent, beginB, stream, verify, snapshot, rotate } = yield* managerFixture;
    let child;
    if (source === "launch") {
      child = yield* seedLiveThread("launch");
      yield* register(child);
    } else {
      yield* engine.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("local:A"),
        parentThreadId: parent.threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const threadId = (yield* snapshot).subagents[0]!.childThreadId!;
      const run = (yield* engine.getThreadProjection(threadId)).runs[0]!;
      child = { threadId, runId: run.id, rootNodeId: run.rootNodeId! };
    }
    const read = snapshot.pipe(
      Effect.map((view) =>
        view.turnItems.flatMap((i) =>
          (i.type === "subagent" || i.type === "system_notice") && i.managerCompletionReceipt
            ? [i.managerCompletionReceipt]
            : [],
        ),
      ),
    );
    assert.deepEqual(
      (yield* read).map((r) => r.status),
      ["running"],
    );
    yield* beginB;
    yield* stream("B...", true);
    yield* verify;
    const now = yield* DateTime.now;
    const sink = yield* EventSink.EventSinkV2;
    const approval = (state: "pending" | "resolved") =>
      sink.write({
        events: [
          {
            id: EventId.make("approval:" + state),
            type: "runtime-request.updated",
            threadId: child.threadId,
            runId: child.runId,
            occurredAt: now,
            payload: {
              id: RuntimeRequestId.make("decision"),
              nodeId: child.rootNodeId,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: state,
              responseCapability: {
                type: "live",
                providerSessionId: ProviderSessionId.make("child"),
              },
              createdAt: now,
              resolvedAt: state === "pending" ? null : now,
            },
          },
        ],
      });
    yield* approval("pending");
    yield* reconcile;
    assert.deepEqual(
      (yield* read).map((r) => [r.status, r.requestId]),
      [["approval_pending", "decision"]],
    );
    yield* verify;
    assert.equal(
      (yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status,
      "approval_pending",
    );
    yield* approval("resolved");
    yield* rotate("other");
    const actual = yield* endChild(child.threadId, status);
    const recover = source === "launch" ? reconcile : engine.recoverDelegatedTasks;
    yield* recover;
    yield* verify;
    assert.deepEqual(
      (yield* read).map((r) => [r.status, r.parentRunId, r.resultRunId]),
      [[status, parent.runId, actual]],
    );
    if (source === "launch") {
      yield* register(child);
    }
    yield* recover;
    yield* verify;
    assert.equal((yield* read).length, 1);
    assert.equal((yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status, status);
    yield* stream("B done", false);
    assert.deepEqual(
      (yield* snapshot).turnItems.flatMap((i) => (i.type === "assistant_message" ? [i.text] : [])),
      ["B done"],
    );
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["completed", "failed"] as const)(
  "an explicit launch wakes the idle manager exactly once on %s",
  (status) =>
    Effect.gen(function* () {
      const { parent, snapshot, engine } = yield* managerFixture;
      const child = yield* seedLiveThread("explicit");
      yield* register(child);
      yield* endChild(parent.threadId, "completed");
      yield* endChild(child.threadId, status);
      yield* reconcile;
      yield* register(child);
      yield* reconcile;
      const view = yield* snapshot;
      assert.equal((yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status, status);
      const wakes = view.messages.filter((m) => m.id.startsWith("message:launch-notice:"));
      assert.equal(wakes.length, 1);
      assert.equal(wakes[0]?.notification?.outcome, status);
      assert.include(wakes[0]!.text, child.threadId);
      assert.equal(view.runs.length, 2);
      assert.equal(view.runs[1]?.userMessageId, wakes[0]?.id);
    }).pipe(Effect.provide(managerLayer)),
);

it.live.each(["launch", "scheduled send"] as const)(
  "waits for the answering PR watch run before notifying the manager (%s)",
  (source) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const pr = { host: "github.com", repository: "example/project", number: 15 };
      const { parent, child, watchStartedAt } = yield* Effect.gen(function* () {
        const { parent, engine, snapshot } = yield* managerFixture;
        const otherProject = ProjectId.make("project:pr-work");
        const child = yield* seedLiveThread("pr-work", undefined, otherProject);
        if (source === "launch") {
          yield* register({ ...child, projectId: otherProject });
        } else {
          const scheduledTaskId = ScheduledTaskId.make("scheduled-task:check");
          const key = scheduledTaskId + ":123:scheduled";
          const threadId = ThreadId.make("thread:schedule");
          const projectId = (yield* snapshot).thread.projectId;
          yield* engine.dispatch({
            type: "thread.create",
            commandId: CommandId.make("scheduled-task:" + key),
            createdBy: "agent",
            creationSource: "mcp",
            threadId,
            projectId,
            title: "Scheduled work",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            initialMessage: {
              messageId: MessageId.make("scheduled-task-message:" + key),
              scheduledTaskId,
              text: "Resume the review",
              attachments: [],
            },
          });
          const worker = (yield* engine.getThreadProjection(threadId)).runs[0]!;
          // A scheduled thread in the same project alone does not confer ownership.
          assert.isUndefined(
            yield* engine.managerReceipts!.scheduledOwner(
              (yield* engine.getThreadProjection(threadId)).thread,
            ),
          );
          yield* engine.managerReceipts!.publish(
            {
              source: "scheduled",
              key,
              parentThreadId: parent.threadId,
              parentProjectId: projectId,
              parentRunId: null,
              childThreadId: threadId,
              childProjectId: projectId,
              requestedRunId: worker.id,
              status: "running",
            },
            "Scheduled work",
          );
          yield* register(
            child,
            undefined,
            {
              messageId: MessageId.make("send:pr"),
              notifyOnCompletion: true,
            },
            threadId,
          );
        }
        yield* engine.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("watch:pr"),
          threadId: child.threadId,
          ...pr,
          watching: true,
          checksPending: true,
          link: { url: "https://github.com/example/project/pull/15", source: "agent" },
        });
        const link = (yield* engine.getThreadProjection(child.threadId)).thread.pullRequests![0]!;
        yield* endChild(child.threadId, "completed", "Waiting for checks");
        yield* reconcile;
        assert.equal((yield* snapshot).messages.length, 0);
        assert.isTrue(
          (yield* snapshot).turnItems.some(
            (item) =>
              item.type === "system_notice" &&
              item.managerCompletionReceipt?.childThreadId === child.threadId &&
              item.managerCompletionReceipt.status === "running",
          ),
        );
        return { parent, child, watchStartedAt: link.watch!.startedAt };
      }).pipe(Effect.provide(receiptBoot(sql)));
      yield* Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        yield* engine.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("wake:pr"),
          messageId: MessageId.make("message:pr-watch:done"),
          threadId: child.threadId,
          createdBy: "agent",
          creationSource: "server",
          text: "Checks passed",
          attachments: [],
          notification: {
            source: { kind: "monitor", pullRequest: { ...pr, headSha: null, watchStartedAt } },
            outcome: "updated",
            summary: "Checks passed",
          },
          dispatchMode: { type: "queue_after_active" },
        });
        yield* engine.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("unwatch:pr"),
          threadId: child.threadId,
          ...pr,
          watching: false,
        });
        yield* reconcile;
        assert.equal((yield* engine.getThreadProjection(parent.threadId)).messages.length, 0);
        const result = yield* endChild(child.threadId, "completed", "All checks passed");
        // New work in the same thread must neither hold nor answer the earlier request.
        yield* engine.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("independent"),
          messageId: MessageId.make("independent"),
          threadId: child.threadId,
          createdBy: "user",
          creationSource: "web",
          text: "Watch another PR",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        yield* engine.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("watch:unrelated"),
          threadId: child.threadId,
          ...pr,
          number: 16,
          watching: true,
          checksPending: true,
          link: { url: "https://github.com/example/project/pull/16", source: "agent" },
        });
        yield* reconcile;
        yield* reconcile;
        const view = yield* engine.getThreadProjection(parent.threadId);
        assert.equal(view.messages.length, 1);
        assert.isTrue(view.messages[0]!.id.endsWith(encodeURIComponent(result)));
      }).pipe(Effect.provide(receiptBoot(sql)));
    }).pipe(Effect.provide(layerDatabase)),
);

it.live.each(["rewatch", "push", "rerun"] as const)(
  "attributes a reused watch and its final wake to the send that requested a %s",
  (action) =>
    Effect.gen(function* () {
      const { parent, engine, snapshot } = yield* managerFixture;
      const { threadId } = yield* seedLiveThread("reuse");
      const key = { host: "github.com", repository: "example/project", number: 15 };
      const watch = (id: string) =>
        engine.dispatch({
          type: "thread.pull-request.watch",
          threadId,
          commandId: CommandId.make(id),
          ...key,
          watching: true,
          link: { url: "https://github.com/example/project/pull/15", source: "agent" },
        });
      yield* watch("initial");
      const child = engine.getThreadProjection(threadId);
      const original = (yield* child).thread.pullRequests![0]!.watch!;
      const sync = {
        type: "thread.pull-request-watch.sync",
        threadId,
        ...key,
        startedAt: original.startedAt,
      } as const;
      yield* engine.dispatch({
        ...sync,
        commandId: CommandId.make("baseline"),
        watch: { ...original, checksPending: action === "rewatch" },
      });
      yield* endChild(threadId, "completed");
      const messageId = MessageId.make("send:resume");
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send:resume"),
        threadId,
        messageId,
        text: "Continue checking this PR",
        attachments: [],
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: parent.threadId,
        dispatchMode: { type: "start_immediately" },
      });
      const runId = (yield* child).runs.at(-1)!.id;
      yield* register({ threadId, runId }, undefined, { messageId, notifyOnCompletion: true });
      if (action === "rewatch") yield* watch("again");
      else
        yield* engine.dispatch({
          type: "thread.pull-request-watch.checks-reopen",
          commandId: CommandId.make(action),
          threadId,
          ...(action === "push"
            ? { afterPush: true as const, sourceRunId: runId }
            : { pullRequest: key }),
        });
      yield* endChild(threadId, "completed", "Checks pending");
      yield* reconcile;
      assert.equal((yield* snapshot).messages.length, 0);
      const current = (yield* child).thread.pullRequests![0]!.watch!;
      assert.equal(current.startedAt, original.startedAt);
      assert.equal(current.completionRunId, runId);
      // A poll may have read the watch before the agent took ownership.
      yield* engine.dispatch({
        ...sync,
        commandId: CommandId.make("pending"),
        watch: { ...original, checksPending: true },
        ...(current.pushedAt && { pushedAtBefore: current.pushedAt }),
      });
      yield* reconcile;
      assert.equal((yield* snapshot).messages.length, 0);
      yield* engine.dispatch({
        ...sync,
        commandId: CommandId.make("passed"),
        watch: { ...original, checksPending: false },
        checksPendingBefore: true,
        wake: {
          messageId: MessageId.make("pr:passed"),
          text: "Checks passed",
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: "Checks passed",
          },
        },
      });
      yield* reconcile;
      assert.equal((yield* snapshot).messages.length, 0);
      const result = yield* endChild(threadId, "completed", "Verified checks");
      yield* reconcile;
      yield* reconcile;
      const view = yield* snapshot;
      assert.equal(view.messages.length, 1);
      assert.isTrue(view.messages[0]!.id.endsWith(encodeURIComponent(result)));
    }).pipe(Effect.provide(managerLayer)),
);

it.effect("wakes once per explicit launch and send across three runs of one thread", () =>
  Effect.gen(function* () {
    const { engine, parent, snapshot } = yield* managerFixture;
    const child = yield* seedLiveThread("multi");
    yield* register(child);
    yield* endChild(parent.threadId, "completed");
    yield* endChild(child.threadId, "completed");
    yield* reconcile;
    const ids = [child.runId];
    for (const ordinal of [2, 3]) {
      const messageId = MessageId.make("send:" + ordinal);
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send:" + ordinal),
        threadId: child.threadId,
        messageId,
        text: "Continue",
        attachments: [],
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: parent.threadId,
        dispatchMode: { type: "start_immediately" },
      });
      const run = (yield* engine.getThreadProjection(child.threadId)).runs.at(-1)!;
      assert.equal(run.ordinal, ordinal);
      ids.push(run.id);
      const watch = register({ threadId: child.threadId, runId: run.id }, undefined, {
        messageId,
        notifyOnCompletion: true,
      });
      yield* watch;
      yield* watch;
      yield* endChild(child.threadId, ordinal === 2 ? "failed" : "completed");
    }
    yield* reconcile;
    yield* reconcile;
    const view = yield* snapshot;
    assert.equal(view.messages.length, 3);
    assert.equal(view.runs.length, 4);
    for (const [index, id] of ids.entries()) {
      const notice = view.messages.find((m) => m.id.endsWith(":" + encodeURIComponent(id)));
      assert.equal(notice?.notification?.outcome, index === 1 ? "failed" : "completed");
      assert.include(notice!.text, index === 0 ? "launched" : "messaged");
      assert.equal(view.runs.filter((r) => r.userMessageId === notice!.id).length, 1);
    }
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["implicit", "muted", "explicit"] as const)(
  "an %s send on a watched run respects the latest wake preference",
  (preference) =>
    Effect.gen(function* () {
      const { snapshot } = yield* managerFixture;
      const child = yield* seedLiveThread("steer");
      const send = (id: string, notifyOnCompletion?: boolean) =>
        register(child, undefined, { messageId: MessageId.make(id), notifyOnCompletion });
      yield* send("implicit");
      if (preference !== "implicit") {
        yield* send("enable", true);
        yield* send("mute", false);
      }
      if (preference === "explicit") yield* send("reenable", true);
      yield* endChild(child.threadId, "completed");
      yield* reconcile;
      yield* reconcile;
      const view = yield* snapshot;
      assert.equal(view.messages.length, preference === "explicit" ? 1 : 0);
      assert.equal(view.turnItems.filter((i) => i.type === "system_notice").length, 1);
    }).pipe(Effect.provide(Layer.merge(Tracker.layer, managerLayer))),
);

it.effect("a manager send retry preserves approval and the original reply boundary", () =>
  Effect.gen(function* () {
    const { engine, snapshot } = yield* managerFixture;
    const child = yield* seedLiveThread("approval-retry");
    const send = { messageId: MessageId.make("retry"), notifyOnCompletion: true };
    yield* register(child, undefined, send);
    const item = (yield* snapshot).turnItems.find((i) => i.type === "system_notice")!;
    const approval = {
      ...item.managerCompletionReceipt!,
      status: "approval_pending" as const,
      requestId: "pending",
    };
    yield* engine.managerReceipts!.publish(approval, "Pending", item.id);
    yield* register(child, undefined, { ...send, sentAt: 20 });
    const current = (yield* snapshot).turnItems.find((i) => i.type === "system_notice")!;
    assert.equal(current.status, "waiting");
    assert.equal(current.managerCompletionReceipt?.requestId, "pending");
    assert.equal(current.managerCompletionReceipt?.noticeSend?.sentAt, 0);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["completed", "failed"] as const)(
  "a manager send upgrades a silent receipt already closed as %s",
  (status) =>
    Effect.gen(function* () {
      const { snapshot } = yield* managerFixture;
      const child = yield* seedLiveThread("late-steer");
      yield* register(child, undefined, {
        messageId: MessageId.make("silent"),
        notifyOnCompletion: undefined,
      });
      yield* endChild(child.threadId, status);
      yield* reconcile;
      assert.equal((yield* snapshot).messages.length, 0);
      const explicit = register(child, undefined, {
        messageId: MessageId.make("explicit"),
        notifyOnCompletion: true,
      });
      yield* explicit;
      yield* reconcile;
      yield* explicit;
      yield* reconcile;
      const view = yield* snapshot;
      assert.equal(view.messages.length, 1);
      assert.equal(view.messages[0]?.notification?.outcome, status);
      assert.equal(view.turnItems.filter((i) => i.type === "system_notice").length, 1);
    }).pipe(Effect.provide(managerLayer)),
);

it.effect("a manager send ignores replies before its steer despite an older in-memory wait", () =>
  Effect.gen(function* () {
    const { parent, snapshot } = yield* managerFixture;
    const child = yield* seedLiveThread("reply-boundary");
    const now = yield* DateTime.now;
    const ms = DateTime.toEpochMillis(now);
    const tracker = yield* Tracker.LaunchCompletionNoticeTracker;
    tracker.watchRun(
      parent.threadId,
      Tracker.launchTargetKey(undefined, child.threadId),
      child.runId,
      ms,
      undefined,
      {
        messageId: MessageId.make("earlier"),
        sentAt: ms,
      },
    );
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          type: "message.updated",
          id: EventId.make("reply"),
          threadId: parent.threadId,
          runId: parent.runId,
          occurredAt: now,
          payload: makeMessage(parent.threadId, MessageId.make("reply"), now, {
            role: "user",
            runId: parent.runId,
            senderThreadId: child.threadId,
          }),
        },
      ],
    });
    yield* register(child, undefined, {
      messageId: MessageId.make("later"),
      sentAt: ms + 1,
      notifyOnCompletion: true,
    });
    yield* endChild(child.threadId, "completed");
    yield* reconcile;
    assert.equal((yield* snapshot).messages.filter((m) => m.notification).length, 1);
  }).pipe(Effect.provide(Layer.merge(Tracker.layer, managerLayer))),
);

it.effect.each(["peer", "disposed", "active"] as const)(
  "a manager send checks the actual delivery owner for a %s task",
  (owner) =>
    Effect.gen(function* () {
      const { engine, parent, snapshot } = yield* managerFixture;
      if (owner !== "peer") {
        yield* engine.dispatch({
          type: "delegated_task.remote.request",
          commandId: CommandId.make("ownership"),
          parentThreadId: parent.threadId,
          parentRunId: parent.runId,
          parentNodeId: parent.rootNodeId,
          task: "A",
          driver: ProviderDriverKind.make("remote"),
          modelSelection,
          remoteChild,
          completionWake: "always",
        });
        if (owner === "disposed") {
          const task = (yield* snapshot).subagents[0]!;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                type: "subagent.updated",
                id: EventId.make("disposed"),
                threadId: parent.threadId,
                runId: parent.runId,
                occurredAt: yield* DateTime.now,
                payload: {
                  ...task,
                  status: "cancelled",
                  completionDelivery: { state: "disposed", observedByRunId: null },
                },
              },
            ],
          });
        }
      }
      const runId = RunId.make("remote-send");
      yield* register({ threadId: remoteChild.threadId, runId }, remoteChild.environmentId, {
        messageId: MessageId.make("remote"),
        notifyOnCompletion: true,
        ...(owner === "peer" && { taskId: NodeId.make("peer-task") }),
      });
      const check = reconcile.pipe(
        Effect.provideService(PeerForwarding, {
          readThread: () => Effect.succeed({ thread: { title: "Remote", pendingRequestCount: 0 } }),
          waitForThread: () => Effect.succeed({ runId, timedOut: false, status: "completed" }),
        } as unknown as PeerForwarding["Service"]),
      );
      yield* check;
      yield* check;
      assert.equal((yield* snapshot).messages.length, owner === "active" ? 0 : 1);
    }).pipe(Effect.provide(managerLayer)),
);

it.effect.each([false, true])(
  "keeps the Dot-disabled receipt loop awake only for explicit watches (explicit=%s)",
  (explicit) =>
    Effect.gen(function* () {
      const { parent } = yield* managerFixture;
      const child = yield* seedLiveThread("wake-policy");
      yield* register(child, undefined, {
        messageId: MessageId.make("wake-policy"),
        notifyOnCompletion: explicit ? true : undefined,
      });
      const threads = yield* ThreadManagementService;
      const receipts = threads.managerReceipts!;
      const checks: NonNullable<Parameters<typeof reconcileManagerReceipts>[1]> = new Map();
      const sweep = reconcileManagerReceipts(here, checks).pipe(
        Effect.provideService(ThreadManagementService, {
          ...threads,
          managerReceipts: { ...receipts, enabled: false },
        }),
      );
      for (let pass = 0; pass < 2; pass++) {
        yield* receipts.wakePending.close;
        yield* sweep;
        assert.isTrue(checks.has(parent.threadId));
        assert.equal(receipts.wakePending.isOpen(), explicit);
      }
    }).pipe(Effect.provide(Layer.merge(Tracker.layer, managerLayer))),
);

it.effect.each([true, false])(
  "wakes the manager only for a registered ledger batch (%s)",
  (ledger) =>
    Effect.gen(function* () {
      const { parent, snapshot } = yield* managerFixture;
      const child = yield* seedLiveThread("batch");
      const threads = yield* ThreadManagementService;
      const projectId = ProjectId.make("project:remote-delegated-task");
      yield* threads.managerReceipts!.publish(
        {
          source: "background",
          key: (ledger ? "ledger:" : "other:") + "a".repeat(64),
          internalDelivery: { origin: "ledger", visibility: "attention" },
          parentThreadId: parent.threadId,
          parentRunId: null,
          parentProjectId: projectId,
          childThreadId: child.threadId,
          childProjectId: projectId,
          requestedRunId: child.runId,
          status: "running",
        },
        "ledger",
      );
      yield* endChild(child.threadId, "completed");
      yield* reconcile;
      yield* reconcile;
      const { messages } = yield* snapshot;
      assert.equal(messages.length, ledger ? 1 : 0);
      if (ledger) assert.equal(messages[0]?.notification?.outcome, "completed");
    }).pipe(Effect.provide(managerLayer)),
);

it.effect(
  "wakes the owner once before archiving a ledger batch even if its final receipt is lost",
  () =>
    Effect.gen(function* () {
      const { parent, snapshot } = yield* managerFixture;
      const threads = yield* ThreadManagementService;
      const sink = yield* EventSink.EventSinkV2;
      const projectId = ProjectId.make("project:remote-delegated-task");
      const child = ThreadId.make("thread:ledger-batch");
      const runId = RunId.make("run:ledger-batch");
      const now = yield* DateTime.now;
      const origin = { createdBy: "agent", creationSource: "server" } as const;
      const key = "ledger:" + "b".repeat(64);
      const userMessageId = MessageId.make(key);
      const title = "台账同步 · T452 · 1 条";
      yield* sink.write({
        events: [
          threadCreatedEvent(
            "create:batch",
            makeThread(child, now, {
              ...origin,
              projectId,
              title,
              titleRenamed: true,
              modelSelection,
              providerInstanceId: instanceId,
            }),
          ),
          runEvent(
            "finish:batch",
            "run.created",
            makeRun(child, runId, now, {
              userMessageId,
              modelSelection,
              providerInstanceId: instanceId,
            }),
          ),
          messageUpdatedEvent(
            "prompt:batch",
            makeMessage(child, userMessageId, now, {
              ...origin,
              role: "user",
              runId,
            }),
          ),
        ],
      });
      yield* threads.managerReceipts!.publish(
        {
          source: "background",
          key,
          internalDelivery: { origin: "ledger", visibility: "attention" },
          parentThreadId: parent.threadId,
          parentRunId: null,
          parentProjectId: projectId,
          childThreadId: child,
          childProjectId: projectId,
          requestedRunId: runId,
          status: "running",
        },
        title,
      );
      // Lose only the last receipt write, after dispatch and archive have committed.
      yield* reconcile.pipe(
        Effect.provideService(ThreadManagementService, {
          ...threads,
          managerReceipts: { ...threads.managerReceipts!, publish: () => Effect.void },
        }),
      );
      const notice =
        "message:launch-notice:" + launchNoticeKey(parent.threadId, undefined, child, runId);
      const notices = Effect.map(snapshot, (view) =>
        view.messages
          .filter((message) => message.id === notice)
          .map((message) => message.notification?.outcome),
      );
      assert.deepEqual(yield* notices, ["completed"]);
      assert.isNotNull((yield* threads.getThreadRecords(child, [])).thread.archivedAt);
      assert.equal(
        (yield* threads.getThreadShell(parent.threadId))?.managerReceipt?.status,
        "running",
      );
      yield* reconcile;
      assert.deepEqual(yield* notices, ["completed"]);
      assert.equal(
        (yield* threads.getThreadShell(parent.threadId))?.managerReceipt?.status,
        "completed",
      );
    }).pipe(Effect.provide(managerLayer)),
);

it.effect("skips idle manager receipts until the fallback or a child-only event", () =>
  Effect.gen(function* () {
    const { snapshot } = yield* managerFixture;
    const child = yield* seedLiveThread("dirty-check");
    yield* register(child);
    const threads = yield* ThreadManagementService;
    let reads = 0;
    const sweep = reconcileManagerReceipts(here, new Map()).pipe(
      Effect.provideService(ThreadManagementService, {
        ...threads,
        inspectDelegatedWorkSettlement: (input) => {
          reads++;
          return threads.inspectDelegatedWorkSettlement(input);
        },
      }),
    );
    yield* sweep;
    yield* sweep;
    assert.equal(reads, 1);
    yield* TestClock.adjust("60 seconds");
    yield* sweep;
    assert.equal(reads, 2);
    yield* endChild(child.threadId, "completed");
    yield* sweep;
    assert.equal(reads, 3);
    assert.equal((yield* snapshot).messages.length, 1);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("replays a launch dispatch without duplicating it if the receipt write was lost", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    const child = yield* seedLiveThread("retry");
    yield* register(child);
    yield* endChild(child.threadId, "completed");
    const threads = yield* ThreadManagementService;
    yield* reconcile.pipe(
      Effect.provideService(ThreadManagementService, {
        ...threads,
        managerReceipts: { ...threads.managerReceipts!, publish: () => Effect.void },
      }),
    );
    assert.equal((yield* snapshot).messages.length, 1);
    assert.equal(
      (yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status,
      "running",
    );
    yield* reconcile;
    assert.equal(
      (yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status,
      "completed",
    );
    assert.equal((yield* snapshot).messages.length, 1);
    assert.equal((yield* snapshot).runs.length, 2);
    assert.isUndefined((yield* snapshot).runs.at(-1)?.internalDelivery);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["archived", "settled", "settledAt"] as const)(
  "closes a local %s receipt without entering wake dispatch",
  (state) =>
    Effect.gen(function* () {
      const { parent, engine, snapshot } = yield* managerFixture;
      const child = yield* seedLiveThread(state);
      yield* register(child);
      yield* endChild(child.threadId, "completed");
      const threads = yield* ThreadManagementService;
      const now = yield* DateTime.now;
      let parentReads = 0;
      yield* reconcile.pipe(
        Effect.provideService(ThreadManagementService, {
          ...threads,
          getThreadShell: (id) => {
            if (id === parent.threadId) parentReads++;
            return threads.getThreadShell(id).pipe(
              Effect.map((shell) =>
                shell && id === child.threadId
                  ? {
                      ...shell,
                      archivedAt: state === "archived" ? now : null,
                      settledOverride: state === "settled" ? ("settled" as const) : null,
                      settledAt: state === "settledAt" ? now : null,
                    }
                  : shell,
              ),
            );
          },
        }),
      );
      assert.equal(
        (yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status,
        "completed",
      );
      assert.equal((yield* snapshot).messages.length, 0);
      assert.equal(parentReads, 0);
    }).pipe(Effect.provide(managerLayer)),
);

it.effect("a terminal read suppresses the manager wake but still completes its card", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    const child = yield* seedLiveThread("read");
    yield* register(child);
    yield* endChild(child.threadId, "completed");
    const tracker = yield* Tracker.LaunchCompletionNoticeTracker;
    tracker.noteTerminalRead(
      parent.threadId,
      Tracker.launchTargetKey(undefined, child.threadId),
      [child.runId],
      DateTime.toEpochMillis(yield* DateTime.now),
    );
    yield* reconcile;
    assert.equal(
      (yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status,
      "completed",
    );
    assert.equal((yield* snapshot).messages.length, 0);
  }).pipe(Effect.provide(Layer.merge(Tracker.layer, managerLayer))),
);

it.effect("linked launches wake once for the answering run and preserve the environment", () =>
  Effect.gen(function* () {
    const { snapshot } = yield* managerFixture;
    const runId = RunId.make("remote-first");
    const resultRunId = RunId.make("remote-final");
    yield* register({ threadId: remoteChild.threadId, runId }, remoteChild.environmentId);
    const check = reconcile.pipe(
      Effect.provideService(PeerForwarding, {
        readThread: () => Effect.succeed({ thread: { title: "Remote", pendingRequestCount: 0 } }),
        waitForThread: () =>
          Effect.succeed({
            runId,
            timedOut: false,
            resultRun: { status: "failed", runId: resultRunId },
          }),
      } as unknown as PeerForwarding["Service"]),
    );
    yield* check;
    yield* check;
    const view = yield* snapshot;
    assert.equal(view.messages.length, 1);
    assert.equal(view.messages[0]?.notification?.outcome, "failed");
    assert.include(view.messages[0]!.text, remoteChild.environmentId);
    assert.include(view.messages[0]!.id, resultRunId);
  }).pipe(Effect.provide(managerLayer)),
);

const receiptBoot = (
  sql: SqlClient.SqlClient,
  dot = true,
  continuationRequests: Layer.Layer<never> = ProviderContinuationRequests.layer,
) => {
  const db = Layer.succeed(SqlClient.SqlClient, sql);
  return Layer.mergeAll(
    ProviderReplayHarness.layerWithRegistry(
      { name: "receipt-restart" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: db, runEffectWorker: false, continuationRequests },
    ),
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(db)),
    ProjectStore.layer.pipe(Layer.provide(db)),
    layerOffers,
    NodeServices.layer,
  ).pipe(Layer.provide(Layer.succeed(HostProcess.Environment, dot ? { Z3_GUAGUA_DOT: "1" } : {})));
};

it.live.each([false, true])(
  "an async delegate wakes the idle manager once (restart before completion: %s)",
  (restart) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const start = Effect.gen(function* () {
        const { engine, parent, snapshot } = yield* managerFixture;
        yield* engine.dispatch({
          ...pipeline(parent),
          commandId: CommandId.make("manager:async"),
          task: "Inspect disk usage",
          resourceClass: "light",
        });
        const task = (yield* snapshot).subagents[0]!;
        yield* endChild(parent.threadId, "completed");
        return { parent, taskId: task.id, child: task.childThreadId! };
      });
      const finish = ({ parent, taskId, child }: Effect.Success<typeof start>) =>
        Effect.gen(function* () {
          const engine = yield* Orchestrator.OrchestratorV2;
          if (restart) {
            const run = (yield* engine.getThreadProjection(child)).runs[0]!;
            const now = yield* DateTime.now;
            const resumed = RunId.make("resumed:async");
            yield* (yield* EventSink.EventSinkV2).write({
              commandId: CommandId.make("command:runtime-reconcile:async"),
              events: [
                {
                  id: EventId.make("interrupted:async"),
                  type: "run.updated",
                  threadId: child,
                  runId: run.id,
                  occurredAt: now,
                  payload: { ...run, status: "cancelled", completedAt: now },
                },
                {
                  id: EventId.make("resumed:async"),
                  type: "run.updated",
                  threadId: child,
                  runId: resumed,
                  occurredAt: now,
                  payload: {
                    ...run,
                    id: resumed,
                    ordinal: 2,
                    userMessageId: MessageId.make("resumed:async"),
                    restartContinuationOfRunId: run.id,
                    status: "running",
                    completedAt: null,
                  },
                },
              ],
            });
          }
          const result = yield* endChild(child, "completed", "Disk usage checked");
          const events = engine.streamStoredEventsFrom({
            threadId: parent.threadId,
            afterSequence: 0,
          });
          yield* events.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "subagent.updated" &&
                event.payload.id === taskId &&
                event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.timeout("3 seconds"),
          );
          const task = (yield* engine.getThreadProjection(parent.threadId)).subagents[0]!;
          assert.equal(task.managerCompletionReceipt?.resultRunId, result);
          assert.equal(task.managerCompletionReceipt?.status, "completed");
          assert.equal(task.completionDelivery?.state, "claimed");
          yield* events.pipe(
            Stream.filter(({ event }) => event.type === "run.created"),
            Stream.runHead,
            Effect.timeout("3 seconds"),
          );
          yield* engine.recoverDelegatedTasks;
          yield* engine.recoverDelegatedTasks;
          const view = yield* engine.getThreadProjection(parent.threadId);
          assert.equal(view.messages.length, 1);
          assert.deepEqual(view.messages[0]?.delegatedCompletion?.taskIds, [taskId]);
          assert.equal(view.runs.length, 2);
          assert.equal(view.runs[1]?.userMessageId, view.messages[0]?.id);
          assert.notEqual(view.runs[1]?.status, "queued");
        });
      if (restart) {
        const seed = yield* start.pipe(Effect.provide(receiptBoot(sql)));
        yield* finish(seed).pipe(Effect.provide(receiptBoot(sql)));
      } else {
        yield* start.pipe(Effect.flatMap(finish), Effect.provide(receiptBoot(sql)));
      }
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each(["wait", "cancelled"] as const)("keeps a manager delegate silent for %s", (state) =>
  Effect.gen(function* () {
    const { engine, parent, snapshot } = yield* managerFixture;
    yield* engine.dispatch({
      ...pipeline(parent),
      task: "Inspect disk usage",
      completionWake: state === "wait" ? "settled_only" : "always",
    });
    const task = (yield* snapshot).subagents[0]!;
    const outcome = state === "wait" ? "completed" : "cancelled";
    yield* endChild(task.childThreadId!, outcome);
    yield* engine.recoverDelegatedTasks;
    const view = yield* snapshot;
    assert.equal(view.subagents[0]?.managerCompletionReceipt?.status, outcome);
    assert.isUndefined(view.runs[0]?.delegatedCompletion);
    assert.deepEqual(yield* Ref.get(yield* Offers), []);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["timeout", "parent ended", "timeout after parent ended"] as const)(
  "wakes the manager once when a blocking wait cannot read the result (%s)",
  (reason) =>
    Effect.gen(function* () {
      const { engine, parent, snapshot } = yield* managerFixture;
      yield* engine.dispatch({
        ...pipeline(parent),
        task: "Inspect disk usage",
        completionWake: "settled_only",
      });
      const task = (yield* snapshot).subagents[0]!;
      if (reason === "parent ended") yield* endChild(parent.threadId, "completed");
      yield* endChild(task.childThreadId!, "completed");
      yield* engine.recoverDelegatedTasks;
      if (reason !== "parent ended") {
        assert.deepEqual(yield* Ref.get(yield* Offers), []);
        if (reason === "timeout after parent ended") yield* endChild(parent.threadId, "completed");
        yield* engine.dispatch({
          type: "delegated_task.wake-policy",
          commandId: CommandId.make("timeout"),
          parentThreadId: parent.threadId,
          taskId: task.id,
          completionWake: "always",
        });
      }
      yield* engine.recoverDelegatedTasks;
      const delivery = (yield* snapshot).runs[0]?.delegatedCompletion?.delivery;
      assert.deepEqual(delivery?.taskIds, [task.id]);
      const offers = yield* Ref.get(yield* Offers);
      assert.deepEqual(
        [...new Set(offers.map((o) => o.delegatedCompletion?.messageId))],
        [delivery?.messageId],
      );
    }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["claimed", "read", "rotated", "legacy"] as const)(
  "replays only outstanding manager wakes after a restart (%s)",
  (state) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // Stop the first runtime after the claim commits, before its queue can deliver.
      const { parent, delivery } = yield* Effect.gen(function* () {
        const { parent, engine, snapshot, rotate } = yield* managerFixture;
        if (state === "legacy") yield* rotate("other");
        yield* engine.dispatch({ ...pipeline(parent), task: "Inspect disk usage" });
        const task = (yield* snapshot).subagents[0]!;
        yield* endChild(task.childThreadId!, "failed");
        yield* engine.recoverDelegatedTasks;
        const delivery = (yield* snapshot).runs[0]!.delegatedCompletion!.delivery!;
        assert.deepEqual(delivery.taskIds, [task.id]);
        if (state === "rotated") yield* rotate("other");
        if (state === "legacy") yield* rotate(parent.threadId);
        if (state === "read" || state === "claimed") {
          yield* engine.dispatch({
            type: "delegated_task.completion-delivery.acknowledge",
            commandId: CommandId.make("read-before-dispatch"),
            parentThreadId: parent.threadId,
            observedByRunId: state === "read" ? parent.runId : null,
            taskId: task.id,
          });
        }
        return { parent, delivery };
      }).pipe(Effect.provide(receiptBoot(sql, true, Layer.empty)));
      const idle = Quiescence.makeController();
      yield* Effect.gen(function* () {
        const resumed = yield* Orchestrator.OrchestratorV2;
        yield* resumed.recoverDelegatedTasks;
        yield* resumed.recoverDelegatedTasks;
        yield* idle.awaitIdle;
        const view = yield* resumed.getThreadProjection(parent.threadId);
        assert.deepEqual(
          view.messages.map((m) => m.id),
          state === "claimed" ? [delivery.messageId] : [],
        );
        assert.equal(view.runs.length, state === "claimed" ? 2 : 1);
        assert.equal(
          view.subagents[0]?.completionDelivery?.state,
          state === "claimed" ? "claimed" : state === "rotated" ? "disposed" : "acknowledged",
        );
      }).pipe(
        Effect.provide(
          receiptBoot(sql).pipe(Layer.provide(Layer.succeed(Quiescence.Quiescence, idle.tracker))),
        ),
      );
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each([
  { before: false, after: true },
  { before: true, after: true },
  { before: true, after: false },
])(
  "resumes an explicit send across a restart (Dot $before to $after) and a lost receipt write",
  ({ before, after }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { parent, child } = yield* Effect.gen(function* () {
        const { parent } = yield* managerFixture;
        const child = yield* seedLiveThread("resume-send");
        yield* register(child, undefined, {
          messageId: MessageId.make("message:seed-user:resume-send"),
          notifyOnCompletion: true,
        });
        return { parent, child };
      }).pipe(Effect.provide(receiptBoot(sql, before)));
      const resumed = RunId.make("run:resumed");
      yield* Effect.gen(function* () {
        yield* endChild(child.threadId, "cancelled");
        const engine = yield* Orchestrator.OrchestratorV2;
        const run = (yield* engine.getThreadProjection(child.threadId)).runs[0]!;
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("resume"),
              type: "run.updated",
              threadId: child.threadId,
              runId: resumed,
              occurredAt: yield* DateTime.now,
              payload: {
                ...run,
                id: resumed,
                ordinal: 2,
                userMessageId: MessageId.make("resume"),
                restartContinuationOfRunId: child.runId,
                status: "running",
                completedAt: null,
              },
            },
          ],
        });
        yield* endChild(child.threadId, "completed");
        const threads = yield* ThreadManagementService;
        yield* reconcile.pipe(
          Effect.provideService(ThreadManagementService, {
            ...threads,
            managerReceipts: { ...threads.managerReceipts!, publish: () => Effect.void },
          }),
        );
        assert.equal((yield* engine.getThreadProjection(parent.threadId)).messages.length, 1);
      }).pipe(Effect.provide(receiptBoot(sql, after)), Effect.scoped);
      yield* Effect.gen(function* () {
        yield* reconcile;
        const view = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
          parent.threadId,
        );
        assert.equal(view.messages.length, 1);
        assert.isTrue(view.messages[0]!.id.endsWith(encodeURIComponent(resumed)));
        assert.equal(view.runs.length, 2);
        assert.equal(view.runs[1]?.status, "queued");
        assert.equal(view.turnItems.find((i) => i.type === "system_notice")?.status, "completed");
      }).pipe(Effect.provide(receiptBoot(sql, after)), Effect.scoped);
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each(["DONE", "BLOCKED", "failure"])(
  "restores launch owner for a new implicit run after restart (%s)",
  (outcome) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { parent, child } = yield* Effect.gen(function* () {
        const { parent } = yield* managerFixture;
        const child = yield* seedLiveThread("implicit");
        yield* register(child);
        yield* endChild(child.threadId, "completed");
        yield* reconcile;
        return { parent, child };
      }).pipe(Effect.provide(receiptBoot(sql)));
      const second = RunId.make("run:second");
      yield* Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        const run = (yield* engine.getThreadProjection(child.threadId)).runs[0]!;
        const now = yield* DateTime.now;
        const messageId = MessageId.make("second");
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("second-run"),
              type: "run.created",
              threadId: child.threadId,
              runId: second,
              occurredAt: now,
              payload: {
                ...run,
                id: second,
                ordinal: 2,
                userMessageId: messageId,
                status: "running",
                completedAt: null,
              },
            },
          ],
        });
        const send = { messageId, standalone: true, notifyOnCompletion: undefined };
        yield* register({ ...child, runId: second }, undefined, send);
        yield* register({ ...child, runId: second }, undefined, send);
        yield* endChild(child.threadId, outcome === "failure" ? "failed" : "completed", outcome);
      }).pipe(Effect.provide(receiptBoot(sql)), Effect.scoped);
      yield* Effect.gen(function* () {
        yield* reconcile;
        yield* reconcile;
        const view = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
          parent.threadId,
        );
        const notices = view.messages.filter((m) => m.id.endsWith(encodeURIComponent(second)));
        assert.lengthOf(notices, 1);
        assert.equal(
          notices[0]?.notification?.outcome,
          outcome === "DONE" ? "completed" : "failed",
        );
      }).pipe(Effect.provide(receiptBoot(sql)), Effect.scoped);
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect("recreates the server runtime over SQLite and reconciles a dropped launch result", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const boot = () => receiptBoot(sql);
    // Keep the manager identity file alive outside the per-boot service scopes.
    const parent = yield* Effect.gen(function* () {
      const f = yield* managerFixture;
      const child = yield* seedLiveThread("restart");
      yield* register(child);
      yield* f.engine.dispatch(pipeline(f.parent));
      const coordinator = (yield* f.snapshot).subagents[0]!.childThreadId!;
      yield* endChild(child.threadId, "completed");
      yield* endReviewedStage(coordinator, "DONE");
      return f.parent.threadId;
    }).pipe(Effect.provide(boot()));
    for (const _attempt of [1, 2]) {
      yield* Effect.gen(function* () {
        yield* reconcile;
        const engine = yield* Orchestrator.OrchestratorV2;
        yield* engine.recoverDelegatedTasks;
        const view = yield* engine.getThreadProjection(parent);
        const task = view.subagents[0]!;
        const coordinator = task.childThreadId!;
        assert.equal((yield* engine.getThreadProjection(coordinator)).runs.length, 2);
        assert.equal(
          task.managerCompletionReceipt?.status,
          _attempt === 1 ? "running" : "completed",
        );
        if (_attempt === 1) yield* endReviewedStage(coordinator, "PASS");
        assert.deepEqual(
          view.turnItems.flatMap((i) =>
            i.type === "system_notice" ? [i.managerCompletionReceipt?.status] : [],
          ),
          ["completed"],
        );
        assert.equal(view.runs.length, 2);
        assert.equal(view.runs[1]?.status, "queued");
        assert.equal(view.messages.length, 1);
        assert.equal(view.messages[0]?.notification?.outcome, "completed");
      }).pipe(Effect.provide(boot()), Effect.scoped);
    }
  }).pipe(Effect.provide(layerDatabase)),
);

it.live(
  "held fake provider streams B through both completions, duplicate delivery and reconnect",
  () =>
    Effect.gen(function* () {
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const release = yield* Deferred.make<void>();
      const fake = makeCapturingCodexAdapter(captured, {
        response: "B done",
        partialResponse: "B...",
        modelSelection,
        holdTurn: Deferred.await(release),
      });
      const layer = Layer.mergeAll(
        ProviderReplayHarness.layerWithRegistry(
          { name: "held-manager" },
          ProviderAdapterRegistry.layerFromAdapters([fake]),
          {
            databaseLayer: layerDatabase,
            responseStreamingMode: "paragraph",
          },
        ),
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
        ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
        layerOffers,
        NodeServices.layer,
      ).pipe(Layer.provide(Layer.succeed(HostProcess.Environment, { Z3_GUAGUA_DOT: "1" })));
      yield* Effect.gen(function* () {
        const { engine, parent, snapshot } = yield* managerFixture;
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const launch = yield* seedLiveThread("held-launch");
        yield* register(launch);
        yield* engine.dispatch({
          type: "delegated_task.remote.request",
          commandId: CommandId.make("held-delegate"),
          parentThreadId: parent.threadId,
          parentRunId: parent.runId,
          parentNodeId: parent.rootNodeId,
          task: "A",
          driver: ProviderDriverKind.make("remote"),
          modelSelection,
          remoteChild: { ...remoteChild, runId: RunId.make("A") },
          completionWake: "always",
        });
        const before = yield* snapshot;
        const taskId = before.subagents[0]!.id;
        const threadId = parent.threadId;
        yield* sink.write({
          events: [
            {
              type: "run.updated",
              threadId,
              runId: parent.runId,
              id: EventId.make("held:end-first"),
              occurredAt: now,
              payload: { ...before.runs[0]!, status: "completed", completedAt: now },
            },
          ],
        });
        const waitForText = (text: string) =>
          engine
            .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "turn-item.updated" })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "turn-item.updated" &&
                  event.payload.type === "assistant_message" &&
                  event.payload.text === text,
              ),
              Stream.runHead,
            );
        yield* engine.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("ask:B"),
          messageId: MessageId.make("question:B"),
          threadId,
          text: "B",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "queue_after_active" },
        });

        yield* waitForText("B...");

        const b = (yield* snapshot).runs[1]!;
        const verify = (queued: boolean) =>
          Effect.gen(function* () {
            const view = yield* snapshot;
            assert.deepEqual(
              view.runs.slice(0, 2).map((r) => [r.id, r.status]),
              [
                [parent.runId, "completed"],
                [b.id, "running"],
              ],
            );
            assert.equal(view.runs.length, queued ? 4 : 2);
            if (queued) {
              assert.equal(view.runs[2]?.status, "queued");
              assert.equal(view.runs[3]?.status, "queued");
              const wake = view.messages.find((m) => m.id === view.runs[2]?.userMessageId);
              assert.deepEqual(wake?.delegatedCompletion?.taskIds, [taskId]);
              const notice = view.messages.find((m) => m.id === view.runs[3]?.userMessageId);
              assert.equal(notice?.notification?.outcome, "completed");
              assert.include(notice!.text, launch.threadId);
            }
            assert.deepEqual(
              view.messages
                .filter((m) => m.role === "user" && !m.notification && !m.delegatedCompletion)
                .map((m) => m.text),
              ["B"],
            );
            assert.deepEqual(
              view.turnItems.flatMap((i) =>
                i.type === "assistant_message" ? [[i.text, i.streaming]] : [],
              ),
              [["B...", true]],
            );
            assert.deepEqual(
              (yield* Ref.get(captured)).map((t) => t.text),
              ["B"],
            );
          });
        yield* verify(false);
        const finish = engine.dispatch({
          type: "delegated_task.remote.complete",
          commandId: CommandId.make("held:done"),
          parentThreadId: threadId,
          taskId,
          status: "completed",
          result: "A done",
          stoppedThere: "ran-out",
        });
        yield* finish;
        yield* engine
          .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.created" })
          .pipe(
            Stream.filter(
              ({ event }) => event.type === "run.created" && event.payload.status === "queued",
            ),
            Stream.runHead,
            Effect.timeout("5 seconds"),
          );
        yield* endChild(launch.threadId, "completed");
        yield* reconcile;
        yield* verify(true);
        yield* register(launch);
        yield* finish;
        yield* reconcile;
        yield* verify(true);
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        for (const receiptKey of ["check-1", "check-1", "check-2"]) {
          const acknowledged = yield* Deferred.make<void>();
          yield* requests.offer({
            threadId,
            providerThreadId: b.providerThreadId!,
            driver,
            receiptKey,
            notification: {
              source: { kind: "monitor" },
              outcome: "updated",
              summary: "Review updated",
            },
            detail: "Review updated",
            dispatchIfCurrent: (publish) => Effect.asSome(publish),
            clearIfCurrent: () => Deferred.succeed(acknowledged, undefined).pipe(Effect.asVoid),
          });
          yield* Deferred.await(acknowledged);
        }
        yield* verify(true);
        const reconnected = yield* engine.getThreadProjection(threadId);
        assert.equal(
          reconnected.turnItems.filter(
            (item) =>
              item.type === "system_notice" &&
              item.managerCompletionReceipt?.source === "background",
          ).length,
          2,
        );
        assert.deepEqual(
          reconnected.turnItems
            .flatMap((i) =>
              (i.type === "system_notice" || i.type === "subagent") &&
              i.managerCompletionReceipt?.status === "completed"
                ? [i.managerCompletionReceipt.source]
                : [],
            )
            .sort(),
          ["delegate", "launch"],
        );
        yield* Deferred.succeed(release, undefined);
        yield* waitForText("B done");
        const final = yield* snapshot;
        assert.deepEqual(
          final.turnItems.flatMap((i) =>
            i.type === "assistant_message" && i.runId === b.id ? [[i.text, i.streaming]] : [],
          ),
          [["B done", false]],
        );
        assert.equal(final.runs.length, 4);
        yield* engine
          .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.runId === final.runs[3]!.id &&
                event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.timeout("5 seconds"),
          );
        const turns = yield* Ref.get(captured);
        assert.equal(turns.length, 3);
        assert.equal(turns[0]?.text, "B");
        assert.include(turns[1]!.text, taskId);
        assert.include(turns[2]!.text, launch.threadId);
      }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)), Effect.provide(layer));
    }),
);

it.effect(
  "a home installation keeps the original wake even with a pinned matching manager file",
  () =>
    Effect.gen(function* () {
      const { parent, engine, snapshot } = yield* managerFixture;
      yield* engine.dispatch({
        type: "delegated_task.remote.request",
        commandId: CommandId.make("home-delegate"),
        parentThreadId: parent.threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "A",
        driver: ProviderDriverKind.make("remote"),
        modelSelection,
        remoteChild,
        completionWake: "always",
      });
      const task = (yield* snapshot).subagents[0]!;
      assert.isUndefined(task.managerCompletionReceipt);
      yield* engine.dispatch({
        type: "delegated_task.remote.complete",
        commandId: CommandId.make("home-done"),
        parentThreadId: parent.threadId,
        taskId: task.id,
        status: "completed",
        result: "done",
        stoppedThere: "ran-out",
      });
      assert.equal((yield* Ref.get(yield* Offers)).length, 1);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          layerTest,
          NodeServices.layer,
          ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
        ).pipe(Layer.provide(Layer.succeed(HostProcess.Environment, {}))),
      ),
    ),
);

it.effect("subagent.stop clears an orphaned manager approval from the task and sidebar", () =>
  Effect.gen(function* () {
    const { engine, parent, snapshot } = yield* managerFixture;
    const threadId = parent.threadId;
    yield* engine.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("stop:A"),
      parentThreadId: threadId,
      parentRunId: parent.runId,
      parentNodeId: parent.rootNodeId,
      task: "review",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* snapshot).subagents[0]!;
    const child = (yield* engine.getThreadProjection(task.childThreadId!)).thread;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    // Stop owns the parent-side cleanup only after the child has lost its original binding.
    yield* sink.write({
      events: [
        {
          type: "thread.metadata-updated",
          id: EventId.make("orphan"),
          threadId: child.id,
          occurredAt: now,
          payload: { ...child, forkedFrom: null },
        },
      ],
    });
    yield* engine.managerReceipts!.question(task, "request-1", "Confirm change");
    assert.equal(
      (yield* engine.getThreadShell(threadId))?.managerReceipt?.status,
      "approval_pending",
    );
    yield* engine.dispatch({
      type: "subagent.stop",
      threadId,
      commandId: CommandId.make("stop:orphan"),
      runId: parent.runId,
      subagentId: task.id,
    });
    const after = yield* snapshot;
    assert.equal(after.subagents[0]?.status, "cancelled");
    assert.equal(after.subagents[0]?.managerCompletionReceipt?.status, "cancelled");
    const item = after.turnItems.find((i) => i.type === "subagent")!;
    assert.equal(item.status, "cancelled");
    assert.isUndefined(item.progress);
    assert.isUndefined(item.managerCompletionReceipt?.requestId);
    assert.equal((yield* engine.getThreadShell(threadId))?.managerReceipt?.status, "cancelled");
    yield* engine.managerReceipts!.question(task, "request-1", "Confirm change");
    assert.equal((yield* engine.getThreadShell(threadId))?.managerReceipt?.status, "cancelled");
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("a dropped steer reports to the manager once without interrupting its reply", () =>
  Effect.gen(function* () {
    const { engine, parent, beginB, stream, verify, snapshot } = yield* managerFixture;
    const child = yield* seedLiveThread("steer-target");
    yield* beginB;
    yield* stream("B...", true);
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const { threadId, runId } = child;
    const messageId = MessageId.make("steer-A");
    const run = (yield* engine.getThreadProjection(threadId)).runs[0]!;
    const terminal = (id: string) =>
      sink.write({
        events: [
          {
            type: "run.updated",
            threadId,
            runId,
            id: EventId.make(id),
            occurredAt: now,
            payload: { ...run, status: "interrupted", completedAt: now },
          },
        ],
      });
    yield* sink.write({
      events: [
        {
          type: "message.updated",
          threadId,
          runId,
          id: EventId.make("steer:msg"),
          occurredAt: now,
          payload: makeMessage(threadId, messageId, now, {
            role: "user",
            runId,
            senderThreadId: parent.threadId,
            text: "note",
          }),
        },
        {
          type: "turn-item.updated",
          threadId,
          runId,
          id: EventId.make("steer:item"),
          occurredAt: now,
          payload: {
            ...makeDynamicToolItem(threadId, TurnItemId.make("steer"), now),
            type: "user_message",
            createdBy: "agent",
            creationSource: "mcp",
            messageId,
            text: "note",
            attachments: [],
            runId,
            inputIntent: "steer",
            status: "cancelled",
          },
        },
      ],
    });
    yield* terminal("steer:stop");
    yield* engine.streamStoredEventsFrom({ threadId: parent.threadId, afterSequence: 0 }).pipe(
      Stream.filter(
        ({ event }) =>
          (event.type === "turn-item.updated" && event.payload.type === "system_notice") ||
          event.type === "message.updated",
      ),
      Stream.runHead,
    );
    yield* verify;
    yield* terminal("steer:replay");
    const notices = (yield* snapshot).turnItems.filter((i) => i.type === "system_notice");
    assert.equal(notices.length, 1);
    assert.equal(notices[0]?.managerCompletionReceipt?.childThreadId, threadId);
    assert.equal(notices[0]?.managerCompletionReceipt?.resultRunId, runId);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["thread_not_found", "run_not_found"] as const)(
  "remote %s closes a launch watch after a transient error",
  (missing) =>
    Effect.gen(function* () {
      const { engine, parent, snapshot } = yield* managerFixture;
      const { thread } = yield* snapshot;
      const runId = RunId.make("remote-run");
      yield* engine.managerReceipts!.publish(
        {
          source: "launch",
          key: "remote-watch",
          parentThreadId: parent.threadId,
          parentProjectId: thread.projectId,
          parentRunId: parent.runId,
          childThreadId: remoteChild.threadId,
          environmentId: remoteChild.environmentId,
          requestedRunId: runId,
          status: "running",
        },
        "Waiting",
      );
      const check = (code: "orchestration_error" | "thread_not_found" | "run_not_found") =>
        reconcile.pipe(
          Effect.provideService(PeerForwarding, {
            readThread: () =>
              code === "run_not_found"
                ? Effect.succeed({ thread: { title: "Remote", pendingRequestCount: 0 } })
                : Effect.fail(new OrchestratorMcpFailure({ code, message: "unavailable" })),
            waitForThread: () =>
              Effect.fail(new OrchestratorMcpFailure({ code, message: "unknown run" })),
          } as unknown as PeerForwarding["Service"]),
        );
      yield* check("orchestration_error");
      assert.equal((yield* engine.getThreadShell(thread.id))?.managerReceipt?.status, "running");
      yield* check(missing);
      yield* check(missing);
      const view = yield* snapshot;
      assert.deepEqual(
        view.turnItems.flatMap((i) =>
          i.type === "system_notice" ? [i.managerCompletionReceipt?.status] : [],
        ),
        ["cancelled"],
      );
      assert.equal(view.runs.length, 1);
    }).pipe(Effect.provide(managerLayer)),
);

it.live.each([false, true])(
  "only manager registration propagates persistence errors (manager: %s)",
  (manager) =>
    Effect.gen(function* () {
      const { parent, rotate } = yield* managerFixture;
      if (!manager) yield* rotate("new-main");
      const threads = yield* ThreadManagementService;
      const child = yield* seedLiveThread("ordinary-launch");
      const error = new ProjectionStore.ProjectionStoreReadError({
        threadId: parent.threadId,
        cause: "unavailable",
      });
      let attempts = 0;
      const attempt = register(child).pipe(
        Effect.provideService(ThreadManagementService, {
          ...threads,
          managerReceipts: {
            ...threads.managerReceipts!,
            registered: () =>
              Effect.suspend(() => {
                attempts++;
                return Effect.fail(error);
              }),
          },
        }),
      );
      if (manager) assert.equal((yield* attempt.pipe(Effect.flip)).code, "orchestration_error");
      else yield* attempt;
      assert.equal(attempts, manager ? 4 : 1);
    }).pipe(Effect.provide(managerLayer)),
);

const pipeline = (
  parent: Effect.Success<typeof managerFixture>["parent"],
  stages = "implement,review+fix",
) =>
  ({
    type: "delegated_task.request",
    commandId: CommandId.make("pipeline"),
    parentThreadId: parent.threadId,
    parentRunId: parent.runId,
    parentNodeId: parent.rootNodeId,
    task: "@pipeline " + stages + "\nOnly local changes to file A. No external actions.",
    title: "A",
    modelSelection,
    allowFallback: false,
    runtimeMode: "approval-required",
    interactionMode: "default",
    completionWake: "always",
    createdBy: "agent",
    creationSource: "mcp",
  }) as const;

it.effect.each([
  { title: "Android Master 排队文案", expected: "Android Master 排队文案" },
  { title: "T3 Code 侧栏标题", expected: "T3 Code 侧栏标题" },
  { title: "T403", expected: "后台任务" },
  { title: undefined, expected: "后台任务" },
  { title: "@pipeline implement,verify", expected: "后台任务" },
])("keeps the manager task title separate from the pipeline ($title)", ({ title, expected }) =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    const { title: _defaultTitle, ...request } = pipeline(parent, "implement,verify");
    yield* engine.dispatch({ ...request, ...(title === undefined ? {} : { title }) });
    const view = yield* snapshot;
    const task = view.subagents[0]!;
    const item = view.turnItems.find((row) => row.type === "subagent")!;
    assert.equal(task.prompt, request.task);
    assert.equal(item.title, expected);
    assert.equal(task.title, expected);
    const child = yield* engine.getThreadProjection(task.childThreadId!);
    assert.equal(child.thread.title, expected);
    assert.include(child.messages.at(-1)!.text, "Background stage: implement (1/2)");
    yield* endChild(task.childThreadId!, "completed", "DONE");
    yield* engine.recoverDelegatedTasks;
    const next = yield* engine.getThreadProjection(task.childThreadId!);
    assert.include(next.messages.at(-1)!.text, "Background stage: verify (2/2)");
    assert.equal(
      (yield* snapshot).turnItems.find((row) => row.type === "subagent")?.title,
      expected,
    );
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("observes classified manager delegates on the durable receipt without gating work", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    const requests = [
      { key: "heavy-a", resourceClass: "heavy" },
      { key: "heavy-b", resourceClass: "heavy" },
      { key: "light-a", resourceClass: "light" },
      { key: "light-b", resourceClass: "light" },
      { key: "light-c", resourceClass: "light" },
      { key: "light-d", resourceClass: "light" },
      { key: "light-e", resourceClass: "light" },
      { key: "light-f", resourceClass: "light" },
    ] as const;
    for (const request of requests) {
      yield* engine.dispatch({
        ...pipeline(parent, "implement,verify"),
        commandId: CommandId.make(request.key),
        title: request.key,
        resourceClass: request.resourceClass,
      });
    }
    const tasks = (yield* snapshot).subagents;
    assert.equal(tasks.length, 8);
    const observation = (title: string) =>
      tasks.find((task) => task.title === title)?.managerCompletionReceipt?.resourceObservation;
    assert.deepEqual(observation("heavy-a"), {
      heavy: 0,
      light: 0,
      unclassified: 0,
      decision: "within_limit",
    });
    assert.deepEqual(observation("heavy-b"), {
      heavy: 1,
      light: 0,
      unclassified: 0,
      decision: "would_wait",
    });
    assert.deepEqual(observation("light-c"), {
      heavy: 2,
      light: 2,
      unclassified: 0,
      decision: "within_limit",
    });
    assert.deepEqual(observation("light-f"), {
      heavy: 2,
      light: 5,
      unclassified: 0,
      decision: "within_limit",
    });
    const child = tasks.find((task) => task.title === "heavy-a")!.childThreadId!;
    yield* endChild(child, "completed", "DONE");
    yield* engine.recoverDelegatedTasks;
    const continued = (yield* snapshot).subagents.find((task) => task.title === "heavy-a")!;
    assert.deepEqual(continued.managerCompletionReceipt?.resourceObservation, {
      heavy: 1,
      light: 6,
      unclassified: 0,
      decision: "would_wait",
    });
    assert.equal(continued.managerCompletionReceipt?.followUpOwnership?.index, 1);
    // An approval wait is not a running local reservation.
    yield* endChild(child, "completed", "APPROVAL_PENDING");
    yield* engine.recoverDelegatedTasks;
    yield* engine.dispatch({
      ...pipeline(parent, "implement,verify"),
      commandId: CommandId.make("heavy-c"),
      title: "heavy-c",
      resourceClass: "heavy",
    });
    const afterPause = (yield* snapshot).subagents.find((task) => task.title === "heavy-c")!;
    assert.deepEqual(afterPause.managerCompletionReceipt?.resourceObservation, {
      heavy: 1,
      light: 6,
      unclassified: 0,
      decision: "would_wait",
    });
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("serializes concurrent observations and drops terminal work from the next snapshot", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    const request = (id: string) => ({
      ...pipeline(parent),
      commandId: CommandId.make(id),
      task: "Read local state",
      title: id,
      resourceClass: "light" as const,
    });
    const ids = Array.from({ length: 16 }, (_, index) => "concurrent-" + index);
    yield* Effect.forEach(ids, (id) => engine.dispatch(request(id)), { concurrency: 6 });
    yield* engine.dispatch(request("concurrent-1"));
    const tasks = (yield* snapshot).subagents;
    assert.equal(tasks.length, 16);
    const observations = tasks.map((task) => task.managerCompletionReceipt!.resourceObservation!);
    assert.deepEqual(
      observations.map((item) => item.light).sort((a, b) => a - b),
      ids.map((_, index) => index),
    );
    assert.deepEqual(
      observations.filter((item) => item.decision === "would_wait").map((item) => item.light),
      [15],
    );
    const outcomes = ["completed", "failed", "cancelled"] as const;
    yield* Effect.forEach(
      tasks,
      (task, index) => endChild(task.childThreadId!, outcomes[index % outcomes.length]!),
      {
        concurrency: 3,
      },
    );
    yield* engine.recoverDelegatedTasks;
    yield* engine.dispatch(request("after-terminal"));
    const after = (yield* snapshot).subagents.find((task) => task.title === "after-terminal")!;
    assert.deepEqual(after.managerCompletionReceipt?.resourceObservation, {
      heavy: 0,
      light: 0,
      unclassified: 0,
      decision: "within_limit",
    });
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("does not infer resources for unclassified manager delegates", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent, "implement,verify"));
    const first = (yield* snapshot).subagents[0]!;
    assert.isUndefined(first.managerCompletionReceipt?.resourceClass);
    assert.isUndefined(first.managerCompletionReceipt?.resourceObservation);
    yield* engine.dispatch({
      ...pipeline(parent, "implement,verify"),
      commandId: CommandId.make("classified-after-unknown"),
      title: "classified-after-unknown",
      resourceClass: "light",
    });
    const classified = (yield* snapshot).subagents.find(
      (task) => task.title === "classified-after-unknown",
    )!;
    assert.deepEqual(classified.managerCompletionReceipt?.resourceObservation, {
      heavy: 0,
      light: 0,
      unclassified: 1,
      decision: "unknown",
    });
  }).pipe(Effect.provide(managerLayer)),
);

it.effect(
  "recovers two pipelines across SQLite boots without replaying checks or interrupting chat",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { threadId, a, b } = yield* Effect.gen(function* () {
        const f = yield* managerFixture;
        yield* f.engine.dispatch(pipeline(f.parent, "implement,work,verify@1,review@1,work"));
        yield* f.engine.dispatch({
          ...pipeline(f.parent, "research,verify"),
          commandId: CommandId.make("pipeline-b"),
          title: "B",
        });
        const tasks = (yield* f.snapshot).subagents;
        const a = tasks.find((t) => t.title === "A")!.childThreadId!;
        const b = tasks.find((t) => t.title === "B")!.childThreadId!;
        yield* f.beginB;
        yield* f.stream("B...", true);
        yield* endChild(a, "completed", "DONE");
        yield* f.engine.recoverDelegatedTasks;
        yield* f.verify;
        yield* Effect.all(
          [endChild(a, "completed", "CI pending\nEXTERNAL_WAIT"), endChild(b, "completed", "DONE")],
          { concurrency: 2 },
        );
        return { threadId: f.parent.threadId, a, b };
      }).pipe(Effect.provide(receiptBoot(sql)));
      for (const [index, expected] of [
        "verify",
        "review",
        "recheck",
        "work",
        "finished",
      ].entries()) {
        yield* Effect.gen(function* () {
          const engine = yield* Orchestrator.OrchestratorV2;
          for (let n = 0; n < 2; n++) {
            yield* engine.recoverDelegatedTasks;
            yield* reconcile;
          }
          const view = yield* engine.getThreadProjection(threadId);
          assert.deepEqual(
            view.runs.map((r) => r.status),
            ["completed", "running"],
          );
          assert.isEmpty(view.messages);
          assert.deepEqual(
            view.turnItems.flatMap((i) =>
              i.type === "assistant_message" ? [[i.text, i.streaming]] : [],
            ),
            [["B...", true]],
          );
          const receipts = view.turnItems.flatMap((i) =>
            i.type === "subagent" ? [i.managerCompletionReceipt!] : [],
          );
          assert.equal(new Set(receipts.map((r) => r.key)).size, 2);
          assert.lengthOf(receipts, 2);
          assert.equal(
            receipts.find((r) => r.childThreadId === a)?.status,
            index === 4 ? "completed" : "running",
          );
          assert.equal(
            receipts.find((r) => r.childThreadId === b)?.status,
            index === 0 ? "running" : "failed",
          );
          assert.lengthOf((yield* engine.getThreadProjection(b)).runs, 2);
          if (index === 0) yield* endChild(b, "failed", "timeout");
          const child = yield* engine.getThreadProjection(a);
          assert.lengthOf(child.runs, Math.min(index + 3, 6));
          assert.isFalse(child.thread.allowFallback);
          assert.isTrue(child.runs.every((r) => r.allowFallback === false));
          if (expected === "finished") return;
          assert.include(child.messages.at(-1)!.text, "Background stage: " + expected + " ");
          yield* endReviewedStage(a, expected === "review" ? "PASS" : "DONE");
        }).pipe(Effect.provide(receiptBoot(sql)), Effect.scoped);
      }
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each([
  "failed",
  "timeout",
  "denied",
  "BLOCKED",
  "EXTERNAL_WAIT",
  "APPROVAL_PENDING",
  "cancelled",
] as const)("keeps gates closed during %s and only advances independent checks", (outcome) =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent, "implement,work,review,verify@1,push"));
    const child = (yield* snapshot).subagents[0]!.childThreadId!;
    const finish = (answer: string) =>
      Effect.gen(function* () {
        yield* endChild(
          child,
          answer === "timeout" || answer === "denied"
            ? "failed"
            : answer === "failed" || answer === "cancelled"
              ? answer
              : "completed",
          answer,
          answer === "timeout"
            ? "transport_error"
            : answer === "denied"
              ? "permission_error"
              : undefined,
        );
        yield* engine.recoverDelegatedTasks;
        yield* engine.recoverDelegatedTasks;
        return yield* engine.getThreadProjection(child);
      });
    yield* finish("DONE");
    let view = yield* finish(outcome);
    if (outcome === "denied") {
      assert.lengthOf(view.runs, 2);
      assert.equal((yield* snapshot).subagents[0]!.managerCompletionReceipt?.status, "failed");
      return;
    }
    if (outcome === "cancelled" || outcome === "APPROVAL_PENDING") {
      assert.lengthOf(view.runs, 2);
      assert.equal(
        (yield* snapshot).subagents[0]!.managerCompletionReceipt?.status,
        outcome === "cancelled" ? "cancelled" : "approval_pending",
      );
      return;
    }
    assert.include(view.messages.at(-1)!.text, "Background stage: verify ");
    view = yield* finish("DONE");
    if (outcome === "EXTERNAL_WAIT") {
      assert.include(view.messages.at(-1)!.text, "Background stage: recheck ");
      view = yield* finish("EXTERNAL_WAIT");
    }
    assert.lengthOf(view.runs, outcome === "EXTERNAL_WAIT" ? 4 : 3);
    assert.equal((yield* snapshot).subagents[0]!.managerCompletionReceipt?.status, "failed");
  }).pipe(Effect.provide(managerLayer)),
);

it.effect.each([
  { answers: ["DONE", "needs input\nAPPROVAL_PENDING"], status: "updated" },
  { answers: ["DONE", "missing checkout\nBLOCKED"], status: "failed" },
  { answers: ["DONE", "DONE"], status: "failed" },
  {
    answers: ["DONE", "CHANGES_REQUESTED", "DONE", "CHANGES_REQUESTED"],
    status: "failed",
  },
  { answers: ["DONE", "CHANGES_REQUESTED", "DONE", "PASS"], status: "completed" },
])("coordinator $status with $answers", ({ answers, status }) =>
  Effect.gen(function* () {
    const { parent, engine, snapshot, beginB, stream, verify, rotate } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent));
    const task = (yield* snapshot).subagents[0]!;
    const child = task.childThreadId!;
    yield* beginB;
    yield* stream("B...", true);
    yield* rotate("other");
    for (const [index, answer] of answers.entries()) {
      const before = yield* engine.getThreadProjection(child);
      assert.equal(before.runs.length, index + 1);
      assert.equal(before.thread.runtimeMode, "approval-required");
      assert.equal(before.thread.allowFallback, false);
      assert.include(
        before.messages.at(-1)!.text,
        "Only local changes to file A. No external actions.",
      );
      const id = yield* endReviewedStage(child, answer);
      yield* engine.recoverDelegatedTasks;
      yield* engine.recoverDelegatedTasks;
      yield* reconcile;
      yield* verify;
      const view = yield* snapshot;
      assert.equal(view.subagents.length, 1);
      const items = view.turnItems.filter((i) => i.type === "subagent");
      assert.equal(items.length, 1);
      const receipt = items[0]!.managerCompletionReceipt!;
      assert.equal(receipt.key, task.id);
      assert.equal(receipt.parentRunId, parent.runId);
      assert.equal(
        receipt.status,
        index + 1 === answers.length ? status : "running",
        JSON.stringify(items[0]),
      );
      if (receipt.status === "running") assert.equal(receipt.followUpOwnership?.afterRunId, id);
      if (receipt.status === "completed" || receipt.status === "failed") {
        assert.equal(receipt.resultRunId, id);
        assert.equal(view.subagents[0]!.completionDelivery?.state, "delivered");
      }
      assert.equal(
        (yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status,
        receipt.status,
      );
    }
    assert.equal((yield* engine.getThreadProjection(child)).runs.length, answers.length);
  }).pipe(Effect.provide(managerLayer)),
);

it.live("runs two pipelines through a fake provider while B and C stay ordered in front", () =>
  Effect.gen(function* () {
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const release = yield* Deferred.make<void>();
    const begin = yield* Deferred.make<void>();
    const firstReview = yield* Deferred.make<void>();
    const secondReview = yield* Deferred.make<void>();
    const releaseOther = yield* Deferred.make<void>();
    const fake = makeCapturingCodexAdapter(captured, {
      response: (turn) =>
        turn.message.text === "C"
          ? "C done"
          : turn.message.text.includes("Independent timeout")
            ? "Timed out\nBLOCKED"
            : turn.message.text === "B"
              ? "B done"
              : frozen +
                "\n" +
                ["implemented\nDONE", "issue\nCHANGES_REQUESTED", "fixed\nDONE", "verified\nPASS"][
                  turn.runOrdinal - 1
                ]!,
      partialResponse: "B...",
      modelSelection,
      holdTurn: (turn) =>
        turn.message.text.includes("Independent timeout")
          ? Deferred.await(releaseOther)
          : turn.message.text === "B"
            ? Deferred.await(release)
            : turn.runOrdinal === 1
              ? Deferred.await(begin)
              : turn.runOrdinal === 2
                ? Deferred.await(firstReview)
                : turn.runOrdinal === 4
                  ? Deferred.await(secondReview)
                  : undefined,
    });
    const layer = Layer.mergeAll(
      ProviderReplayHarness.layerWithRegistry(
        { name: "pipeline" },
        ProviderAdapterRegistry.layerFromAdapters([fake]),
        {
          databaseLayer: layerDatabase,
          runEffectWorker: true,
          responseStreamingMode: "paragraph",
        },
      ),
      ProjectionStore.layer.pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provide(layerDatabase),
      ),
      ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
      layerOffers,
      NodeServices.layer,
    ).pipe(Layer.provide(Layer.succeed(HostProcess.Environment, { Z3_GUAGUA_DOT: "1" })));
    yield* Effect.gen(function* () {
      const { engine, parent, snapshot } = yield* managerFixture;
      const threadId = parent.threadId;

      yield* engine.dispatch({ ...pipeline(parent), resourceClass: "heavy" });
      yield* engine.dispatch({
        ...pipeline(parent),
        commandId: CommandId.make("other-pipeline"),
        title: "Other",
        resourceClass: "heavy",
        task: "@pipeline work,verify\nIndependent timeout",
      });
      const initial = yield* snapshot;
      const task = initial.subagents.find((t) => t.title === "A")!;
      const other = initial.subagents.find((t) => t.title === "Other")!;
      assert.equal(other.managerCompletionReceipt?.resourceObservation?.decision, "would_wait");
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            type: "run.updated",
            threadId,
            runId: parent.runId,
            id: EventId.make("end:manager"),
            occurredAt: now,
            payload: { ...initial.runs[0]!, status: "completed", completedAt: now },
          },
        ],
      });
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("ask:B"),
        messageId: MessageId.make("question:B"),
        threadId,
        text: "B",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "queue_after_active" },
      });
      const wait = (text: string) =>
        engine
          .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "turn-item.updated" })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "turn-item.updated" &&
                (event.payload.type === "assistant_message"
                  ? event.payload.text === text
                  : event.payload.type === "subagent" &&
                    (event.payload.progress ?? event.payload.result) === text),
            ),
            Stream.runHead,
          );
      yield* wait("B...");
      const b = (yield* snapshot).runs[1]!.id;
      yield* Deferred.succeed(begin, undefined);
      for (const expected of [
        "复审 · 2/2",
        "修复 · 2/2 · 第 1 轮返修",
        "复审 · 2/2 · 第 1 轮返修",
        frozen + "\nverified\nPASS",
      ]) {
        yield* wait(expected);
        if (expected.startsWith("复审")) {
          const initial = expected === "复审 · 2/2";
          yield* seedReviewer(task.childThreadId!, initial ? "CHANGES_REQUESTED" : "PASS");
          yield* Deferred.succeed(initial ? firstReview : secondReview, undefined);
        }
        const view = yield* snapshot;
        assert.deepEqual(
          view.runs.map((r) => [r.id, r.status]),
          [
            [parent.runId, "completed"],
            [b, "running"],
          ],
        );
        assert.deepEqual(
          view.messages.filter((m) => m.role === "user").map((m) => m.text),
          ["B"],
        );
        assert.deepEqual(
          view.turnItems.flatMap((i) =>
            i.type === "assistant_message" ? [[i.text, i.streaming]] : [],
          ),
          [["B...", true]],
        );
        const items = view.turnItems.filter((i) => i.type === "subagent");
        assert.equal(items.length, 2);
        const current = items.find((i) => i.managerCompletionReceipt?.key === task.id)!;
        assert.equal(
          items.find((i) => i.managerCompletionReceipt?.key === other.id)?.managerCompletionReceipt
            ?.status,
          "running",
        );
        assert.equal(current.managerCompletionReceipt?.resourceObservation?.heavy, 1);
        assert.equal(
          current.managerCompletionReceipt?.status,
          expected.endsWith("PASS") ? "completed" : "running",
        );
      }
      yield* engine.recoverDelegatedTasks;
      yield* reconcile;

      const calls = yield* Ref.get(captured);
      assert.deepEqual(
        calls.filter((t) => t.threadId === threadId).map((t) => t.text),
        ["B"],
      );
      assert.deepEqual(
        calls
          .filter((t) => t.threadId === task.childThreadId)
          .map((t) => t.text.split("Background stage: ")[1]?.split(" ")[0]),
        ["implement", "review+fix", "fix", "review+fix"],
      );
      assert.equal(calls.filter((t) => t.threadId === other.childThreadId).length, 1);
      yield* engine.dispatch({
        type: "message.dispatch",
        threadId,
        commandId: CommandId.make("ask:C"),
        messageId: MessageId.make("question:C"),
        text: "C",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "queue_after_active" },
      });
      yield* Deferred.succeed(releaseOther, undefined);
      yield* wait("后台任务受阻\nTimed out\nBLOCKED");
      yield* engine.recoverDelegatedTasks;
      yield* reconcile;
      const settled = yield* snapshot;
      assert.equal(settled.subagents.find((t) => t.id === other.id)?.status, "failed");
      assert.deepEqual(
        settled.runs.map((r) => r.status),
        ["completed", "running", "queued"],
      );
      yield* Deferred.succeed(release, undefined);
      yield* wait("B done");
      yield* wait("C done");
      const finalCalls = yield* Ref.get(captured);
      assert.deepEqual(
        finalCalls.filter((t) => t.threadId === threadId).map((t) => t.text),
        ["B", "C"],
      );
      assert.equal(finalCalls.filter((t) => t.threadId === other.childThreadId).length, 1);
      assert.equal(finalCalls.filter((t) => t.threadId === task.childThreadId).length, 4);
    }).pipe(
      Effect.ensuring(Deferred.succeed(releaseOther, undefined)),
      Effect.ensuring(Deferred.succeed(begin, undefined)),
      Effect.ensuring(Deferred.succeed(release, undefined)),
      Effect.provide(layer),
    );
  }),
);

it.effect.each(["paused", "running", "external"] as const)(
  "cancels a %s coordinator without a late restart",
  (state) =>
    Effect.gen(function* () {
      const { parent, engine, snapshot } = yield* managerFixture;
      yield* engine.dispatch(pipeline(parent, state === "external" ? "work,verify@0" : undefined));
      const task = (yield* snapshot).subagents[0]!;
      const child = task.childThreadId!;
      yield* endChild(
        child,
        "completed",
        state === "paused"
          ? "decision\nAPPROVAL_PENDING"
          : state === "external"
            ? "EXTERNAL_WAIT"
            : "DONE",
      );
      yield* engine.recoverDelegatedTasks;
      const childRuns = state === "paused" ? 1 : 2;
      assert.equal((yield* engine.getThreadProjection(child)).runs.length, childRuns);
      const threads = yield* ThreadManagementService;
      const commandId = CommandId.make("cancel-pipeline");
      yield* engine.cancelDelegatedTask({
        parentThreadId: parent.threadId,
        taskId: task.id,
        command: { type: "thread.stop", threadId: child, commandId },
        stopDescendants: (remoteDispatch) =>
          threads.stopDelegatedTasks({ threadId: child, commandId, remoteDispatch }),
      });
      if (state === "external") yield* endChild(child, "completed", "DONE");
      if (state === "running") yield* endChild(child, "completed", "CHANGES_REQUESTED");
      yield* engine.recoverDelegatedTasks;
      yield* reconcile;
      assert.equal((yield* snapshot).subagents[0]?.managerCompletionReceipt?.status, "cancelled");
      assert.equal((yield* engine.getThreadProjection(child)).runs.length, childRuns);
      assert.equal((yield* Ref.get(yield* Offers)).length, 0);
    }).pipe(Effect.provide(managerLayer)),
);

it.effect("ordinary coding threads keep normal delegation even with a pipeline header", () =>
  Effect.gen(function* () {
    const { engine, parent, snapshot, rotate } = yield* managerFixture;
    yield* rotate("new-manager");
    const request = { ...pipeline(parent), resourceClass: "heavy" as const };
    yield* engine.dispatch(request);
    const task = (yield* snapshot).subagents[0]!;
    assert.isUndefined(task.managerCompletionReceipt);
    assert.equal(
      (yield* engine.getThreadProjection(task.childThreadId!)).messages[0]?.text,
      request.task,
    );
    yield* endChild(task.childThreadId!, "completed", "DONE");
    yield* engine.recoverDelegatedTasks;
    const offers = yield* Ref.get(yield* Offers);
    const delivery = (yield* snapshot).runs[0]?.delegatedCompletion?.delivery;
    assert.isDefined(delivery?.messageId);
    assert.deepEqual(
      [...new Set(offers.map((offer) => offer.delegatedCompletion?.messageId))],
      [delivery?.messageId],
    );
    assert.equal((yield* engine.getThreadProjection(task.childThreadId!)).runs.length, 1);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("reconciles an old coordinator pause without authorizing another stage", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent));
    const child = (yield* snapshot).subagents[0]!.childThreadId!;
    const pausedRunId = yield* endChild(child, "completed", "Choose scope\nAPPROVAL_PENDING");
    yield* engine.recoverDelegatedTasks;
    const view = yield* snapshot;
    const task = view.subagents[0]!;
    const item = view.turnItems.find((i) => i.type === "subagent")!;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make("legacy-pause"),
          type: "turn-item.updated",
          threadId: parent.threadId,
          occurredAt: now,
          payload: { ...item, managerCompletionReceipt: task.managerCompletionReceipt },
        },
      ],
    });
    yield* reconcile;
    const read = engine
      .getThreadShell(parent.threadId)
      .pipe(Effect.map((shell) => shell?.managerReceipt));
    assert.equal((yield* read)?.status, "updated");
    assert.equal(
      (yield* snapshot).subagents[0]?.managerCompletionReceipt?.followUpOwnership?.pausedRunId,
      pausedRunId,
    );
    const request = (status: "pending" | "resolved") =>
      sink.write({
        events: [
          {
            id: EventId.make("pause:" + status),
            type: "runtime-request.updated",
            threadId: child,
            runId: pausedRunId,
            occurredAt: now,
            payload: {
              id: RuntimeRequestId.make("live"),
              nodeId: task.id,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status,
              responseCapability: {
                type: "live",
                providerSessionId: ProviderSessionId.make("child"),
              },
              createdAt: now,
              resolvedAt: status === "pending" ? null : now,
            },
          },
        ],
      });
    yield* request("pending");
    yield* reconcile;
    assert.equal((yield* read)?.status, "approval_pending");
    assert.equal((yield* read)?.requestId, "live");
    yield* request("resolved");
    yield* reconcile;
    yield* reconcile;
    assert.equal((yield* read)?.status, "updated");
    assert.isUndefined((yield* read)?.requestId);
    assert.equal((yield* engine.getThreadProjection(child)).runs.length, 1);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("parent Stop immediately settles a coordinator paused between stages", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent));
    const child = (yield* snapshot).subagents[0]!.childThreadId!;
    yield* endChild(child, "completed", "Choose scope\nAPPROVAL_PENDING");
    yield* engine.recoverDelegatedTasks;
    yield* engine.dispatch({
      type: "thread.stop",
      threadId: parent.threadId,
      commandId: CommandId.make("stop-parent"),
    });
    assert.equal((yield* snapshot).subagents[0]!.managerCompletionReceipt?.status, "cancelled");
    const stopped = yield* snapshot;
    assert.isUndefined(
      stopped.subagents[0]?.managerCompletionReceipt?.followUpOwnership?.pausedRunId,
    );
    assert.equal(
      stopped.turnItems.find((item) => item.type === "subagent")?.result,
      "Cancelled while awaiting a decision.",
    );
    yield* engine.recoverDelegatedTasks;
    assert.equal(
      (yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status,
      "cancelled",
    );
    assert.equal((yield* engine.getThreadProjection(child)).runs.length, 1);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("a read-only review cannot append fixes or push via its result", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch({
      ...pipeline(parent),
      task: "@pipeline research,review\nRead-only. Inspect A.",
    });
    const task = (yield* snapshot).subagents[0]!;
    const child = task.childThreadId!;
    yield* endChild(child, "completed", "@pipeline implement,push\nDONE");
    yield* engine.recoverDelegatedTasks;
    yield* engine.managerReceipts!.question(task, "late", "stale question");
    assert.equal(
      (yield* engine.getThreadShell(parent.threadId))?.managerReceipt?.status,
      "running",
    );
    yield* endChild(child, "completed", "@pipeline implement,push\nCHANGES_REQUESTED");
    yield* engine.recoverDelegatedTasks;
    const view = yield* engine.getThreadProjection(child);
    assert.equal(view.runs.length, 2);
    assert.notInclude(view.messages.at(-1)!.text, "implement,push");
    assert.equal((yield* snapshot).subagents[0]!.managerCompletionReceipt?.status, "failed");
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("surfaces an independent reviewer's approval under the original coordinator key", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot, beginB, stream, verify } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent));
    const task = (yield* snapshot).subagents[0]!;
    const child = task.childThreadId!;
    yield* beginB;
    yield* stream("B...", true);
    yield* endChild(child, "completed", "DONE");
    yield* engine.recoverDelegatedTasks;
    const review = (yield* engine.getThreadProjection(child)).runs.at(-1)!;
    yield* engine.dispatch({
      ...pipeline(parent),
      commandId: CommandId.make("independent-review"),
      parentThreadId: child,
      parentRunId: review.id,
      parentNodeId: review.rootNodeId!,
      task: "Inspect A only.",
      title: "Independent review",
    });
    const nested = (yield* engine.getThreadProjection(child)).subagents[0]!;
    assert.isUndefined(nested.managerCompletionReceipt);
    const reviewer = nested.childThreadId!;
    const run = (yield* engine.getThreadProjection(reviewer)).runs[0]!;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make("nested-request"),
          type: "runtime-request.updated",
          threadId: reviewer,
          runId: run.id,
          occurredAt: now,
          payload: {
            id: RuntimeRequestId.make("nested-approval"),
            nodeId: run.rootNodeId!,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            createdAt: now,
            resolvedAt: null,
            responseCapability: {
              type: "live",
              providerSessionId: ProviderSessionId.make("reviewer"),
            },
          },
        },
      ],
    });
    yield* reconcile;
    yield* reconcile;
    yield* verify;
    const receipt = (yield* engine.getThreadShell(parent.threadId))?.managerReceipt;
    assert.equal(receipt?.status, "approval_pending");
    assert.equal(receipt?.requestId, "nested-approval");
    assert.equal(receipt?.key, task.id);
    assert.equal((yield* engine.getThreadProjection(child)).runs.length, 2);
    const threads = yield* ThreadManagementService;
    const commandId = CommandId.make("cancel-nested");
    yield* engine.cancelDelegatedTask({
      parentThreadId: parent.threadId,
      taskId: task.id,
      command: { type: "thread.stop", threadId: child, commandId },
      stopDescendants: (remoteDispatch) =>
        threads.stopDelegatedTasks({ threadId: child, commandId, remoteDispatch }),
    });
    assert.isTrue(
      yield* (yield* ProjectionStore.ProjectionStoreV2).hasRunInterruptRequest(reviewer, run.id),
    );
    yield* verify;
  }).pipe(Effect.provide(managerLayer)),
);

it.effect(
  "only a user decision resumes the paused stage and PASS still waits for the authorized last step",
  () =>
    Effect.gen(function* () {
      const { parent, engine, snapshot } = yield* managerFixture;
      yield* engine.dispatch({
        ...pipeline(parent),
        task: "@pipeline implement,review,push\nUpdate file A and push the feature branch after review. Never merge.",
      });
      const task = (yield* snapshot).subagents[0]!;
      const child = task.childThreadId!;
      const finish = (answer: string) =>
        endReviewedStage(child, answer).pipe(Effect.andThen(engine.recoverDelegatedTasks));
      yield* finish("Need a choice\nAPPROVAL_PENDING");
      for (const actor of ["agent", "user"] as const) {
        yield* engine.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("reply:" + actor),
          messageId: MessageId.make("reply:" + actor),
          threadId: child,
          text: "Use option one",
          attachments: [],
          createdBy: actor,
          creationSource: actor === "user" ? "web" : "server",
          dispatchMode: { type: "start_immediately" },
        });
        yield* finish("DONE");
        assert.equal(
          (yield* snapshot).subagents[0]?.managerCompletionReceipt?.status,
          actor === "user" ? "running" : "approval_pending",
        );
      }
      yield* finish("PASS");
      assert.equal((yield* snapshot).subagents[0]?.managerCompletionReceipt?.status, "running");
      const last = (yield* engine.getThreadProjection(child)).messages.at(-1)!;
      assert.include(last.text, "Background stage: push");
      assert.include(last.text, "Never merge.");
      yield* finish("Pushed feature branch\nDONE");
      assert.equal((yield* snapshot).subagents[0]?.managerCompletionReceipt?.status, "completed");
      assert.equal((yield* snapshot).subagents.length, 1);
    }).pipe(Effect.provide(managerLayer)),
);

it.effect.each(["wake", "restart", "restart-after-wake", "unrelated", "cycle"] as const)(
  "a paused coordinator checks the user decision behind a %s result",
  (path) =>
    Effect.gen(function* () {
      const { parent, engine, snapshot } = yield* managerFixture;
      yield* engine.dispatch(pipeline(parent));
      const threadId = (yield* snapshot).subagents[0]!.childThreadId!;
      const pausedId = yield* endChild(threadId, "completed", "Choose scope\nAPPROVAL_PENDING");
      yield* engine.recoverDelegatedTasks;
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("decision"),
        messageId: MessageId.make("decision"),
        threadId,
        text: "Use option one",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
      const decision = (yield* engine.getThreadProjection(threadId)).runs.at(-1)!;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      // Commit the handoff in one batch. Only the last turn can report a verdict.
      const handoff = (from: typeof decision, restart: boolean) =>
        Effect.gen(function* () {
          const id = RunId.make("continuation:" + from.ordinal);
          const userMessageId = MessageId.make("continuation:" + from.ordinal);
          const source = path === "unrelated" ? pausedId : path === "cycle" ? id : from.id;
          const next = {
            ...from,
            id,
            userMessageId,
            ordinal: from.ordinal + 1,
            restartContinuationOfRunId: restart ? source : undefined,
            activeAttemptId: null,
            startedAt: now,
            status: "running" as const,
          };
          yield* sink.write({
            events: [
              {
                type: "run.updated",
                id: EventId.make("source:" + from.id),
                threadId,
                runId: from.id,
                occurredAt: now,
                payload: { ...from, status: "completed", startedAt: now, completedAt: now },
              },
              {
                type: "message.updated",
                id: EventId.make("message:" + id),
                threadId,
                runId: id,
                occurredAt: now,
                payload: makeMessage(threadId, userMessageId, now, {
                  role: "user",
                  runId: id,
                  createdBy: "agent",
                  creationSource: "server",
                  delegatedCompletion: restart
                    ? undefined
                    : { parentRunId: source, generation: 1, taskIds: [NodeId.make("reviewer")] },
                }),
              },
              {
                type: "run.created",
                id: EventId.make("run:" + id),
                threadId,
                runId: id,
                occurredAt: now,
                payload: next,
              },
            ],
          });
          return next;
        });
      const first = yield* handoff(decision, path === "restart");
      if (path === "restart-after-wake") yield* handoff(first, true);
      const actual = yield* endReviewedStage(threadId, "DONE");
      yield* engine.recoverDelegatedTasks;
      yield* engine.recoverDelegatedTasks;
      const receipt = (yield* snapshot).subagents[0]!.managerCompletionReceipt!;
      if (path === "unrelated" || path === "cycle") {
        assert.equal(receipt.status, "approval_pending");
        assert.equal(receipt.followUpOwnership?.pausedRunId, pausedId);
      } else {
        assert.equal(receipt.status, "running");
        assert.equal(receipt.followUpOwnership?.afterRunId, actual);
        assert.equal(receipt.followUpOwnership?.index, 1);
        yield* endReviewedStage(threadId, "PASS");
        yield* engine.recoverDelegatedTasks;
        assert.equal((yield* snapshot).subagents[0]!.managerCompletionReceipt?.status, "completed");
      }
      assert.equal((yield* snapshot).runs.length, 1);
      assert.equal((yield* Ref.get(yield* Offers)).length, 0);
    }).pipe(Effect.provide(managerLayer)),
);

const finishForeground = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const run = (yield* engine.getThreadProjection(threadId)).runs.find(
      (r) => r.status === "running" || r.status === "starting",
    )!;
    const now = yield* DateTime.now;
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          type: "run.updated",
          threadId,
          runId: run.id,
          id: EventId.make("finish:" + run.id),
          occurredAt: now,
          payload: {
            ...run,
            status: "completed",
            startedAt: run.startedAt ?? now,
            completedAt: now,
          },
        },
      ],
    });
  });

function managerQuestion(threadId: ThreadId, text: string) {
  return {
    type: "message.dispatch",
    commandId: CommandId.make("user:" + text),
    messageId: MessageId.make("message:" + text),
    threadId,
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "queue_after_active" },
  } as const;
}

const heldManagerLayer = (fake: ProviderAdapter.ProviderAdapter["Service"]) =>
  Layer.mergeAll(
    ProviderReplayHarness.layerWithRegistry(
      { name: "manager-latency" },
      ProviderAdapterRegistry.layerFromAdapters([fake]),
      { databaseLayer: layerDatabase, responseStreamingMode: "paragraph" },
    ),
    ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
    NodeServices.layer,
  ).pipe(Layer.provide(Layer.succeed(HostProcess.Environment, { Z3_GUAGUA_DOT: "1" })));

const askManager = Effect.fn(function* (
  engine: Effect.Success<typeof managerFixture>["engine"],
  snapshot: Effect.Success<typeof managerFixture>["snapshot"],
  threadId: ThreadId,
  text: string,
  freshContext = false,
  creationSource: "web" | "mobile" | "mcp" = "web",
) {
  const send = engine.dispatch({
    ...managerQuestion(threadId, text),
    freshContext,
    creationSource,
    createdBy: creationSource === "mcp" ? "agent" : "user",
    dispatchMode: { type: "start_immediately" },
  });
  yield* send;
  yield* send;
  const run = (yield* snapshot).runs.at(-1)!;
  yield* engine
    .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.updated" &&
          event.runId === run.id &&
          event.payload.status === "completed",
      ),
      Stream.runHead,
      Effect.timeout("5 seconds"),
    );
  yield* (yield* EffectOutbox.EffectOutboxV2)
    .awaitSettled(`effect:checkpoint.capture:${run.id}`)
    .pipe(Effect.timeout("5 seconds"));
  return (yield* snapshot).runs.at(-1)!;
});

const stageHandoff = (
  root: string,
  threadId: ThreadId,
  runId: RunId,
  ordinal: number,
  mode = "daytime",
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(root + "/memory", { recursive: true });
    yield* fs.writeFileString(root + "/memory/PROFILE.md", "before-dream");
    yield* fs.writeFileString(root + "/memory/TODOS.md", "current-todos");
    yield* fs.writeFileString(
      root + "/state/scheduled_handoff.json",
      JSON.stringify({
        version: 2,
        mode,
        threadId,
        anchor: { runId, ordinal },
        snapshot: "snapshot-marker",
        preparedAt: DateTime.formatIso(yield* DateTime.now),
      }),
    );
  });

it.effect("keeps provider switches independent of a silent manager handoff", () =>
  Effect.gen(function* () {
    const { engine, parent, snapshot, root } = yield* managerFixture;
    yield* finishForeground(parent.threadId);
    yield* stageHandoff(root, parent.threadId, parent.runId, 1);
    yield* engine.dispatch({
      ...managerQuestion(parent.threadId, "switch provider"),
      modelSelection: { ...modelSelection, instanceId: ProviderInstanceId.make("other") },
    });
    const view = yield* snapshot;
    assert.equal(view.runs.at(-1)?.providerInstanceId, "other");
    assert.isUndefined(view.runs.at(-1)?.freshContext);
    assert.notInclude(JSON.stringify(view.contextHandoffs), "snapshot-marker");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        ProviderReplayHarness.layerWithRegistry(
          { name: "manager-switch" },
          ProviderAdapterRegistry.layerFromAdapters([
            adapter,
            { ...adapter, instanceId: ProviderInstanceId.make("other") },
          ]),
          { databaseLayer: layerDatabase, runEffectWorker: false },
        ),
        ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
        NodeServices.layer,
      ).pipe(Layer.provide(Layer.succeed(HostProcess.Environment, { Z3_GUAGUA_DOT: "1" }))),
    ),
  ),
);

it.live("keeps the real send when native work starts during a silent manager handoff", () =>
  Effect.gen(function* () {
    const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const fake = makeCapturingCodexAdapter(turns, { modelSelection, response: "reply" });
    const capabilities = {
      ...CodexProviderCapabilities,
      sessions: {
        ...CodexProviderCapabilities.sessions,
        supportsMultipleProviderThreadsPerSession: false,
      },
    };
    let probes = 0;
    let armed = false;
    const single = {
      ...fake,
      getCapabilities: () => Effect.succeed(capabilities),
      openSession: (input: Parameters<typeof fake.openSession>[0]) =>
        fake.openSession(input).pipe(
          Effect.map((session) => ({
            ...session,
            providerSession: { ...session.providerSession, capabilities },
            hasPendingBackgroundWork: Effect.sync(() => armed && ++probes >= 2),
          })),
        ),
    };
    yield* Effect.gen(function* () {
      const { engine, parent, snapshot, root } = yield* managerFixture;
      yield* finishForeground(parent.threadId);
      const before = yield* askManager(engine, snapshot, parent.threadId, "old");
      yield* stageHandoff(root, parent.threadId, before.id, before.ordinal);
      armed = true;
      const next = yield* askManager(engine, snapshot, parent.threadId, "keep working");
      assert.isAtLeast(probes, 2);
      assert.isUndefined(next.freshContext);
      assert.equal(next.providerThreadId, before.providerThreadId);
      assert.deepEqual(
        (yield* Ref.get(turns)).map((t) => t.text),
        ["old", "keep working"],
      );
    }).pipe(Effect.provide(heldManagerLayer(single)));
  }),
);

it.live("consumes a silent manager handoff exactly once without posting it", () =>
  Effect.gen(function* () {
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const fake = makeCapturingCodexAdapter(captured, { modelSelection, response: "reply" });
    yield* Effect.gen(function* () {
      const { engine, parent, snapshot, root } = yield* managerFixture;
      const threadId = parent.threadId;
      yield* finishForeground(threadId);
      const ask = (text: string, fresh = false, source: "web" | "mobile" | "mcp" = "web") =>
        askManager(engine, snapshot, threadId, text, fresh, source);
      const before = yield* ask("old text");
      const history = yield* snapshot;
      yield* stageHandoff(root, threadId, before.id, before.ordinal);
      assert.deepEqual((yield* snapshot).turnItems, history.turnItems);
      assert.lengthOf(yield* Ref.get(captured), 1);
      const first = yield* ask("real question");
      assert.isTrue(first.freshContext);
      assert.notEqual(first.providerThreadId, before.providerThreadId);
      const next = yield* ask("next question");
      assert.equal(next.providerThreadId, first.providerThreadId);
      yield* stageHandoff(root, threadId, next.id, next.ordinal, "nightly");
      yield* (yield* FileSystem.FileSystem).writeFileString(
        root + "/memory/PROFILE.md",
        "after-dream",
      );
      const nightly = yield* ask("from mobile", false, "mobile");
      assert.isTrue(nightly.freshContext);
      assert.notEqual(nightly.providerThreadId, next.providerThreadId);
      yield* stageHandoff(root, threadId, nightly.id, nightly.ordinal);
      const background = yield* ask("background receipt", false, "mcp");
      assert.isUndefined(background.freshContext);
      const stale = yield* ask("after receipt");
      assert.isUndefined(stale.freshContext);
      yield* stageHandoff(root, threadId, stale.id, stale.ordinal);
      const manual = yield* ask("manual reset", true);
      assert.isTrue(manual.freshContext);
      assert.notEqual(manual.providerThreadId, stale.providerThreadId);
      const turns = yield* Ref.get(captured);
      assert.lengthOf(turns, 7);
      assert.equal(turns[0]?.text, "old text");
      assert.include(turns[1]!.text, "snapshot-marker");
      assert.include(turns[1]!.text, "before-dream");
      assert.include(turns[1]!.text, "current-todos");
      assert.include(turns[1]!.text, "real question");
      assert.notInclude(turns[1]!.text, "old text");
      assert.equal(turns[2]?.text, "next question");
      assert.include(turns[3]!.text, "snapshot-marker");
      assert.include(turns[3]!.text, "from mobile");
      assert.include(turns[3]!.text, "after-dream");
      assert.notInclude(turns[3]!.text, "before-dream");
      assert.notInclude(turns[4]!.text, "snapshot-marker");
      assert.equal(turns[5]?.text, "after receipt");
      assert.equal(turns[6]?.text, "manual reset");
      const view = yield* snapshot;
      assert.deepEqual(
        view.messages.filter((m) => m.role === "user").map((m) => m.text),
        [
          "old text",
          "real question",
          "next question",
          "from mobile",
          "background receipt",
          "after receipt",
          "manual reset",
        ],
      );
      assert.notInclude(JSON.stringify(view.turnItems), "snapshot-marker");
      assert.deepEqual(
        view.turnItems
          .filter((i) => i.type === "user_message" && i.freshContext)
          .map((i) => i.runId),
        [manual.id],
      );
    }).pipe(Effect.provide(heldManagerLayer(fake)));
  }),
);

const waitingTodo = {
  version: 1,
  kind: "guagua-card",
  contextId: ComposerContextId.make("guagua-card_manager-todo_12345678_abcdef01"),
  label: "Z3 Dot · 修复旧 worktree 清理脚本报错",
  payload: {
    runId: "manager-todo",
    code: "T42",
    title: "Z3 Dot · 修复旧 worktree 清理脚本报错",
    questionName: "12345678",
    todo: {
      id: "T42",
      title: "修复旧 worktree 清理脚本报错",
      project: "Z3 Dot",
      revision: 1,
      group: "waiting",
      status: "待排查",
      threadId: null,
    },
  },
} as const;
const todoQuote = `[${waitingTodo.label}](t3-context://v1/guagua-card/${waitingTodo.contextId})`;

it.live("acknowledges a quoted waiting todo once without waiting for the provider", () =>
  Effect.gen(function* () {
    const { engine, parent, snapshot } = yield* managerFixture;
    yield* finishForeground(parent.threadId);
    const input = {
      ...managerQuestion(parent.threadId, todoQuote + " 这个排查下吧"),
      context: { version: 1, records: [waitingTodo] },
    } as const;
    const send = engine.dispatch(input);
    const accepted = yield* send.pipe(Effect.andThen(snapshot), Effect.timeout("2 seconds"));
    assert.equal(accepted.runs.at(-1)?.status, "completed");
    assert.lengthOf(
      accepted.turnItems.filter((i) => i.type === "assistant_message" && i.delivery === "async"),
      1,
    );
    yield* send;
    const replay = yield* snapshot;
    assert.lengthOf(
      replay.turnItems.filter((i) => i.type === "assistant_message"),
      1,
    );
    assert.lengthOf(replay.subagents, 1);
    const child = yield* engine.getThreadProjection(replay.subagents[0]!.childThreadId!);
    assert.deepEqual(child.messages[0]?.context, input.context);
    assert.include(child.messages[0]!.text, input.text);
    assert.include(child.messages[0]!.text, "read-only");
  }).pipe(Effect.provide(managerLayer)),
);

it("keeps ambiguous todo requests on the foreground path", () => {
  const message = managerQuestion(ThreadId.make("manager"), todoQuote + " 这个排查下吧");
  const context = { version: 1, records: [waitingTodo] } as const;
  for (const text of [
    todoQuote,
    todoQuote + " 怎么回事？",
    todoQuote + " 这个排查下吧，修好再提交",
    todoQuote + " 不要后台，排查一下",
    message.text.replace(waitingTodo.contextId, "other"),
  ]) {
    assert.isUndefined(backgroundInvestigation({ ...message, text, context }));
  }
  for (const fields of [{ group: "decision" }, { group: "working" }, { threadId: "active" }]) {
    const todo = { ...waitingTodo.payload.todo, ...fields };
    const card = { ...waitingTodo, payload: { ...waitingTodo.payload, todo } };
    assert.isUndefined(
      backgroundInvestigation({ ...message, context: { version: 1, records: [card] } }),
    );
  }
  assert.isUndefined(
    backgroundInvestigation({
      ...message,
      context: { version: 1, records: [waitingTodo, waitingTodo] },
    }),
  );
});

it.live("answers three manager questions while a slow investigation is still blocked", () =>
  Effect.gen(function* () {
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const release = yield* Deferred.make<void>();
    const blocked = yield* Deferred.make<void>();
    const investigation = "排查飞书机器人连接一直超时的问题";
    const fake = makeCapturingCodexAdapter(captured, {
      modelSelection,
      response: (input) => "answer " + input.message.text,
      holdTurn: (input) =>
        input.message.text.includes(investigation)
          ? Deferred.succeed(blocked, undefined).pipe(Effect.andThen(Deferred.await(release)))
          : undefined,
    });
    const layer = heldManagerLayer(fake);
    yield* Effect.gen(function* () {
      const { engine, parent, snapshot } = yield* managerFixture;
      const threadId = parent.threadId;
      yield* finishForeground(threadId);
      const send = engine.dispatch(managerQuestion(threadId, investigation));
      yield* send;
      yield* send;
      const accepted = yield* snapshot;
      assert.lengthOf(accepted.subagents, 1);
      const child = accepted.subagents[0]!.childThreadId!;
      assert.equal(accepted.runs.at(-1)?.status, "completed");
      assert.lengthOf(
        accepted.turnItems.filter((i) => i.type === "assistant_message" && i.delivery === "async"),
        1,
      );
      yield* Deferred.await(blocked);
      const questions = ["第一问", "第二问", "第三问"];
      for (const q of questions) yield* engine.dispatch(managerQuestion(threadId, q));
      yield* engine
        .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "turn-item.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "turn-item.updated" &&
              event.payload.type === "assistant_message" &&
              event.payload.text === "answer 第三问" &&
              !event.payload.streaming,
          ),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        );
      assert.equal((yield* engine.getThreadProjection(child)).runs[0]?.status, "running");
      assert.deepEqual(
        (yield* Ref.get(captured)).filter((t) => t.threadId === threadId).map((t) => t.text),
        questions,
      );
      assert.lengthOf(
        (yield* Ref.get(captured)).filter((t) => t.threadId === child),
        1,
      );
    }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)), Effect.provide(layer));
  }),
);

it.effect(
  "keeps launch notices for distinct parent turns separate while the manager drains its queue",
  () =>
    Effect.gen(function* () {
      const { parent, engine, snapshot } = yield* managerFixture;
      const first = yield* seedLiveThread("first");
      yield* register(first);
      yield* finishForeground(parent.threadId);
      yield* engine.dispatch({
        ...managerQuestion(parent.threadId, "voice"),
        messageId: MessageId.make("dot:voice:second"),
        createdBy: "agent",
        creationSource: "server",
      });
      const voice = (yield* snapshot).runs.at(-1)!;
      const second = yield* seedLiveThread("second");
      yield* register(second);
      yield* endChild(first.threadId, "completed");
      yield* reconcile;
      yield* endChild(second.threadId, "completed");
      yield* reconcile;
      assert.lengthOf(
        (yield* snapshot).runs.filter((r) => r.status === "queued"),
        2,
      );
      yield* finishForeground(parent.threadId);
      yield* engine.resumeQueuedRuns;
      const check = (yield* makeWorkObserver)({
        threadId: parent.threadId,
        projectId: (yield* snapshot).thread.projectId,
        runId: voice.id,
        workRequestId: "second",
        requestId: "voice",
      });
      assert.equal((yield* check)?.status, "waiting");
      const view = yield* snapshot;
      const firstWake = view.runs.find((r) => r.status === "starting")!;
      const queued = view.runs.filter((r) => r.status === "queued");
      assert.lengthOf(queued, 1);
      assert.notInclude(
        view.messages.find((m) => m.id === firstWake.userMessageId)!.text,
        second.threadId,
      );
      yield* finishForeground(parent.threadId);
      yield* engine.resumeQueuedRuns;
      assert.equal((yield* snapshot).runs.find((r) => r.status === "starting")?.id, queued[0]!.id);
      assert.equal((yield* check)?.status, "waiting");
      yield* finishForeground(parent.threadId);
      assert.equal((yield* check)?.status, "succeeded");
    }).pipe(Effect.provide(managerLayer)),
);

it.effect(
  "prioritizes manager input after SQLite restart and drains two launch notices exactly once",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threadId = yield* Effect.gen(function* () {
        const { engine, parent } = yield* managerFixture;
        for (const name of ["alpha", "beta"]) {
          const child = yield* seedLiveThread(name);
          yield* register(child);
          yield* endChild(child.threadId, "completed");
        }
        yield* reconcile;
        yield* engine.dispatch(managerQuestion(parent.threadId, "latest"));
        yield* finishForeground(parent.threadId);
        return parent.threadId;
      }).pipe(Effect.provide(receiptBoot(sql)));
      for (const phase of ["question", "batch", "replay"]) {
        yield* Effect.gen(function* () {
          const engine = yield* Orchestrator.OrchestratorV2;
          yield* engine.resumeQueuedRuns;
          yield* reconcile;
          const view = yield* engine.getThreadProjection(threadId);
          const current = view.runs.filter((r) => r.status === "starting");
          assert.lengthOf(current, 1);
          const message = view.messages.find((m) => m.id === current[0]!.userMessageId)!;
          if (phase === "question") {
            assert.equal(message.text, "latest");
            assert.lengthOf(
              view.runs.filter((r) => r.status === "queued"),
              2,
            );
            yield* finishForeground(threadId);
          } else {
            assert.lengthOf(
              view.runs.filter((r) => r.status === "queued"),
              0,
            );
            for (const name of ["thread:alpha", "thread:beta"])
              assert.equal(message.text.split("t3_thread_read threadId " + name).length, 2);
            assert.lengthOf(
              view.turnItems.filter((i) => i.type === "notification"),
              1,
            );
          }
        }).pipe(Effect.provide(receiptBoot(sql)), Effect.scoped);
      }
    }).pipe(Effect.provide(layerDatabase)),
);

it.live("deduplicates steers and queued input without posting acknowledgments", () =>
  Effect.gen(function* () {
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const release = yield* Deferred.make<void>();
    const fake = makeCapturingCodexAdapter(captured, {
      modelSelection,
      response: "finished",
      partialResponse: "working",
      holdTurn: Deferred.await(release),
    });
    yield* Effect.gen(function* () {
      const { engine, parent, snapshot } = yield* managerFixture;
      const threadId = parent.threadId;
      yield* finishForeground(threadId);
      yield* engine.dispatch(managerQuestion(threadId, "hold"));
      yield* engine
        .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "turn-item.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "turn-item.updated" &&
              event.payload.type === "assistant_message" &&
              event.payload.text === "working",
          ),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        );
      const targetRunId = (yield* snapshot).runs.at(-1)!.id;
      for (const text of ["one", "two", "three"]) {
        const send = engine.dispatch({
          ...managerQuestion(threadId, text),
          dispatchMode: { type: "steer_active", targetRunId },
        });
        yield* send;
        yield* send;
      }
      const queued = engine.dispatch(managerQuestion(threadId, "queued"));
      yield* queued;
      yield* queued;
      const view = yield* snapshot;
      assert.equal(view.runs.find((run) => run.id === targetRunId)?.status, "running");
      assert.equal(view.runs.at(-1)?.status, "queued");
      assert.deepEqual(
        view.messages.filter((m) => m.role === "user").map((m) => m.text),
        ["hold", "one", "two", "three", "queued"],
      );
      const receipts = view.turnItems.filter(
        (i) => i.type === "assistant_message" && i.delivery === "async",
      );
      assert.lengthOf(receipts, 0);
      assert.lengthOf(yield* Ref.get(captured), 1);
    }).pipe(
      Effect.ensuring(Deferred.succeed(release, undefined)),
      Effect.provide(heldManagerLayer(fake)),
    );
  }),
);

it.live(
  "preserves image evidence and returns the investigation result once across SQLite boots",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const image = { name: "image.png", mimeType: "image/png", sizeBytes: 100 };
      const start = yield* Effect.gen(function* () {
        const { engine, parent, snapshot } = yield* managerFixture;
        yield* finishForeground(parent.threadId);
        const input = {
          ...managerQuestion(parent.threadId, "我飞书@了没反应"),
          attachments: [{ type: "image", id: "image-1", ...image }],
          context: {
            version: 1,
            records: [
              {
                version: 1,
                kind: "image",
                label: image.name,
                contextId: ComposerContextId.make("image-1"),
                attachmentId: "image-1",
                ...image,
              },
            ],
          },
        } as const;
        yield* engine.dispatch(input);
        const task = (yield* snapshot).subagents[0]!;
        const child = yield* engine.getThreadProjection(task.childThreadId!);
        assert.deepEqual(child.messages[0]?.context, input.context);
        assert.deepEqual(child.messages[0]?.attachments, input.attachments);
        return { input, task };
      }).pipe(Effect.provide(receiptBoot(sql)));
      yield* Effect.gen(function* () {
        const { input, task } = start;
        const engine = yield* Orchestrator.OrchestratorV2;
        yield* engine.dispatch(input);
        yield* endChild(task.childThreadId!, "completed", "Socket timed out");
        yield* engine.recoverDelegatedTasks;
        yield* engine
          .streamStoredEventsFrom({
            threadId: input.threadId,
            afterSequence: 0,
            eventType: "message.updated",
          })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "message.updated" && !!event.payload.delegatedCompletion,
            ),
            Stream.runHead,
            Effect.timeout("5 seconds"),
          );
        yield* engine.recoverDelegatedTasks;
        const view = yield* engine.getThreadProjection(input.threadId);
        assert.lengthOf(view.subagents, 1);
        assert.equal(view.subagents[0]?.result, "Socket timed out");
        assert.deepEqual(
          view.messages.flatMap((m) => m.delegatedCompletion?.taskIds ?? []),
          [task.id],
        );
        assert.lengthOf(
          view.turnItems.filter((i) => i.type === "assistant_message" && i.delivery === "async"),
          1,
        );
      }).pipe(Effect.provide(receiptBoot(sql)), Effect.scoped);
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect.each(["rotated", "worktree", "context"] as const)(
  "keeps a %s investigation on the normal planning path",
  (reason) =>
    Effect.gen(function* () {
      const { engine, parent, snapshot, rotate } = yield* managerFixture;
      yield* finishForeground(parent.threadId);
      if (reason === "rotated") yield* rotate("another-manager");
      const text =
        reason === "worktree"
          ? "排查构建错误，在独立工作树处理"
          : reason === "context"
            ? "排查刚才的构建错误"
            : "排查构建流水线失败";
      yield* engine.dispatch(managerQuestion(parent.threadId, text));
      const view = yield* snapshot;
      assert.equal(view.runs.at(-1)?.status, "starting");
      assert.isEmpty(view.subagents);
      assert.isEmpty(view.turnItems.filter((item) => item.type === "assistant_message"));
    }).pipe(Effect.provide(managerLayer)),
);

it.effect(
  "does not start an older launch notice in the pre-dispatch drain before a user send",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threadId = yield* Effect.gen(function* () {
        const { parent } = yield* managerFixture;
        const child = yield* seedLiveThread("old-notice");
        yield* register(child);
        yield* endChild(child.threadId, "completed");
        yield* reconcile;
        yield* finishForeground(parent.threadId);
        return parent.threadId;
      }).pipe(Effect.provide(receiptBoot(sql)));
      yield* Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        const input = managerQuestion(threadId, "foreground");
        yield* engine.dispatch(input);
        const after = yield* engine.getThreadProjection(threadId);
        assert.equal(
          after.runs.find((run) => run.userMessageId.startsWith("message:launch-notice:"))?.status,
          "queued",
        );
        assert.equal(
          after.runs.find((run) => run.userMessageId === input.messageId)?.status,
          "starting",
        );
      }).pipe(Effect.provide(receiptBoot(sql)), Effect.scoped);
    }).pipe(Effect.provide(layerDatabase)),
);

it.effect("applies a ledger decision once to its exact paused run across recovery", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent));
    const task = (yield* snapshot).subagents[0]!;
    const child = task.childThreadId!;
    const paused = yield* endChild(child, "completed", "Choose scope\nAPPROVAL_PENDING");
    yield* engine.recoverDelegatedTasks;
    const decision = {
      parent: parent.threadId,
      child,
      delegate: task.id,
      run: paused,
      questionId: 30,
      taskId: "T353",
      question: "Which file?",
      choice: "Only A",
    };
    const apply = (input: typeof decision) =>
      engine.acceptLedgerDecision!(input, Effect.succeed(true));
    assert.equal(yield* engine.acceptLedgerDecision!(decision, Effect.succeed(false)), "stale");
    assert.equal(yield* apply({ ...decision, run: RunId.make("old") }), "stale");
    assert.equal(yield* apply({ ...decision, child: parent.threadId }), "stale");
    assert.equal(
      (yield* snapshot).subagents[0]!.managerCompletionReceipt?.status,
      "approval_pending",
    );
    const now = yield* DateTime.now;
    const sink = yield* EventSink.EventSinkV2;
    const original = (yield* engine.getThreadProjection(child)).runs[0]!;
    const approval = (state: "pending" | "resolved") =>
      sink.write({
        events: [
          {
            id: EventId.make("approval:" + state),
            type: "runtime-request.updated",
            threadId: child,
            runId: paused,
            occurredAt: now,
            payload: {
              id: RuntimeRequestId.make("decision"),
              nodeId: original.rootNodeId!,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: state,
              responseCapability: {
                type: "live",
                providerSessionId: ProviderSessionId.make("child"),
              },
              createdAt: now,
              resolvedAt: state === "pending" ? null : now,
            },
          },
        ],
      });
    yield* approval("pending");
    assert.equal(yield* apply(decision), "retry");
    assert.equal((yield* engine.getThreadShell(child))?.pendingRuntimeRequest?.id, "decision");
    assert.equal((yield* engine.getThreadProjection(child)).runs.length, 1);
    yield* approval("resolved");
    assert.deepEqual(yield* Effect.all([apply(decision), apply(decision)], { concurrency: 2 }), [
      "delivered",
      "delivered",
    ]);
    yield* engine.recoverDelegatedTasks;
    const resumed = yield* snapshot;
    assert.equal(resumed.subagents[0]!.managerCompletionReceipt?.status, "running");
    assert.equal(
      resumed.turnItems.find((i) => i.type === "subagent")?.managerCompletionReceipt?.status,
      "running",
    );
    assert.equal((yield* engine.getThreadProjection(child)).runs.length, 2);
    yield* endChild(child, "completed", "New question\nAPPROVAL_PENDING");
    yield* engine.recoverDelegatedTasks;
    yield* apply(decision);
    assert.equal(
      (yield* snapshot).subagents[0]!.managerCompletionReceipt?.status,
      "approval_pending",
    );
    assert.equal((yield* engine.getThreadProjection(child)).runs.length, 2);
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("retires the exact ledger delivery after the original child has moved on", () =>
  Effect.gen(function* () {
    const { parent, engine, snapshot } = yield* managerFixture;
    yield* engine.dispatch(pipeline(parent));
    const task = (yield* snapshot).subagents[0]!;
    const child = task.childThreadId!;
    const run = yield* endChild(child, "completed", "Choose scope\nAPPROVAL_PENDING");
    yield* engine.recoverDelegatedTasks;
    yield* engine.dispatch({
      type: "thread.stop",
      threadId: parent.threadId,
      commandId: CommandId.make("stop-pause"),
    });
    const outcome = yield* engine.acceptLedgerDecision!(
      {
        parent: parent.threadId,
        child,
        delegate: task.id,
        run,
        taskId: "T353",
        questionId: 30,
        question: "Which file?",
        choice: "Only A",
      },
      Effect.succeed(true),
    );
    assert.equal(outcome, "stale");
    assert.equal((yield* engine.getThreadProjection(child)).runs.length, 1);
  }).pipe(Effect.provide(managerLayer)),
);
