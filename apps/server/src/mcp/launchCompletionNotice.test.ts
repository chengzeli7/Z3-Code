import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadWaitResult,
  type OrchestratorMcpThreadSendResult,
  type Project as ProjectRecord,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Project from "../project/ProjectService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as LaunchCompletionNoticeTracker from "./LaunchCompletionNoticeTracker.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as OrchestratorHandlers from "./toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import * as ProjectHandlers from "./toolkits/project/handlers.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import * as ThreadHandlers from "./toolkits/thread/handlers.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";

const PROJECT_ID = ProjectId.make("project:launch-notice");
const CALLER_THREAD_ID = ThreadId.make("thread:parent");
const PROVIDER_INSTANCE_ID = ProviderInstanceId.make("claudeAgent");
const MODEL_SELECTION = { instanceId: PROVIDER_INSTANCE_ID, model: "claude-opus" };
const BASE_TIME = DateTime.makeUnsafe("2026-06-01T10:00:00.000Z");

const makeShell = (
  id: ThreadId,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell =>
  ({
    id,
    projectId: PROJECT_ID,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    title: id === CALLER_THREAD_ID ? "Parent" : "Child",
    modelSelection: MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    providerInstanceId: PROVIDER_INSTANCE_ID,
    activeRunId: id === CALLER_THREAD_ID ? RunId.make("run:parent") : null,
    latestRunId: id === CALLER_THREAD_ID ? RunId.make("run:parent") : null,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    pendingBackgroundTasks: [],
    blockedOnThreadWait: false,
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;

const makeRun = (
  threadId: ThreadId,
  runId: RunId,
  status: OrchestrationV2Run["status"],
  overrides: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run =>
  ({
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId: PROVIDER_INSTANCE_ID,
    modelSelection: MODEL_SELECTION,
    providerThreadId: null,
    userMessageId: MessageId.make(`msg:${runId}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: BASE_TIME,
    startedAt: BASE_TIME,
    completedAt: status === "running" || status === "queued" ? null : BASE_TIME,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  }) as unknown as OrchestrationV2Run;

const makeUserMessage = (
  threadId: ThreadId,
  id: MessageId,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage =>
  ({
    id,
    threadId,
    runId: null,
    nodeId: null,
    role: "user",
    text: "receipt",
    attachments: [],
    streaming: false,
    createdBy: "agent",
    creationSource: "mcp",
    createdAt: DateTime.add(BASE_TIME, { seconds: 5 }),
    updatedAt: DateTime.add(BASE_TIME, { seconds: 5 }),
    ...overrides,
  }) as unknown as OrchestrationV2ConversationMessage;

const makeReadResult = (
  threadId: ThreadId,
  runId: RunId,
  status: OrchestratorMcpThreadReadResult["thread"]["status"],
  overrides: {
    readonly archived?: boolean;
    readonly settled?: boolean;
  } = {},
): OrchestratorMcpThreadReadResult => ({
  thread: {
    threadId,
    projectId: PROJECT_ID,
    title: "Child",
    createdBy: "agent",
    creationSource: "mcp",
    status,
    latestRunId: runId,
    activeRunId: status === "running" ? runId : null,
    providerInstanceId: PROVIDER_INSTANCE_ID,
    model: MODEL_SELECTION.model,
    runtimeMode: "full-access",
    interactionMode: "default",
    linkedPullRequest: null,
    titleRegeneration: null,
    branch: null,
    worktreePath: null,
    parentThreadId: null,
    relationshipToParent: null,
    runCount: 1,
    itemCount: 1,
    pendingRequestCount: 0,
    archived: overrides.archived ?? false,
    settled: overrides.settled ?? false,
    settledAt: overrides.settled ? "2026-06-01T10:01:00.000Z" : null,
    snoozed: false,
    snoozedUntil: null,
    blockedOnThreadWait: false,
    pendingBackgroundTasks: [],
    createdAt: "2026-06-01T10:00:00.000Z",
    updatedAt: "2026-06-01T10:00:05.000Z",
  },
  recentRuns: [
    {
      runId,
      ordinal: 1,
      status: status === "idle" ? "completed" : status,
      providerInstanceId: PROVIDER_INSTANCE_ID,
      model: MODEL_SELECTION.model,
      requestedAt: "2026-06-01T10:00:00.000Z",
      startedAt: "2026-06-01T10:00:01.000Z",
      completedAt: status === "running" ? null : "2026-06-01T10:00:05.000Z",
    },
  ],
  items: [],
  nextPosition: null,
  hasMore: false,
});

const createHarness = Effect.fn("test.launchNoticeHarness")(function* (
  options: {
    readonly remoteSendDelayMs?: number;
    readonly initialCallerMessages?: ReadonlyArray<OrchestrationV2ConversationMessage>;
    readonly remoteEnvId?: EnvironmentId;
    readonly remoteChildState?: { readonly archived?: boolean; readonly settled?: boolean };
  } = {},
) {
  const dispatched: Array<OrchestrationV2Command> = [];
  const callerMessages: Array<OrchestrationV2ConversationMessage> = [
    ...(options.initialCallerMessages ?? []),
  ];
  const callerRuns: Array<OrchestrationV2Run> = [
    makeRun(CALLER_THREAD_ID, RunId.make("run:parent"), "running"),
  ];
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
    [CALLER_THREAD_ID, makeShell(CALLER_THREAD_ID)],
  ]);
  let waitGate = yield* Deferred.make<ThreadManagement.ThreadManagementWaitResult>();
  let remoteWaitGate = yield* Deferred.make<OrchestratorMcpThreadWaitResult>();
  const waitEntered = yield* Deferred.make<void>();
  let childRunId = RunId.make("run:child-1");
  const waits: Array<RunId> = [];
  const tasks: Array<{
    childThreadId?: ThreadId;
    remoteChild?: { environmentId: EnvironmentId; threadId: ThreadId; runId?: RunId };
    result: string | null;
  }> = [];
  let sent: OrchestratorMcpThreadSendResult;
  const startRound = (
    threadId: ThreadId,
    runId: RunId,
    delivery: OrchestratorMcpThreadSendResult["delivery"] = "started",
    metadata: Pick<OrchestratorMcpThreadSendResult, "delegatedFrom" | "taskId"> = {},
  ) =>
    Effect.gen(function* () {
      if (childRunId !== runId) {
        childRunId = runId;
        waitGate = yield* Deferred.make<ThreadManagement.ThreadManagementWaitResult>();
        remoteWaitGate = yield* Deferred.make<OrchestratorMcpThreadWaitResult>();
      }
      sent = {
        threadId,
        runId,
        delivery,
        ...metadata,
        messageId: MessageId.make(`msg:${runId}`),
        status: delivery === "queued" ? "queued" : "running",
      };
      const shell = shells.get(threadId)!;
      shells.set(threadId, {
        ...shell,
        latestRunId: runId,
        activeRunId: delivery === "queued" ? shell.activeRunId : runId,
      });
    });
  let launchedChildId: ThreadId | undefined;
  let queuedCounter = 0;

  const tracker = yield* LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker.pipe(
    Effect.provide(LaunchCompletionNoticeTracker.layer),
  );
  const trackerLayer = Layer.succeed(
    LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker,
    tracker,
  );

  const readThreadImpl = (threadId: ThreadId, environmentId?: EnvironmentId) =>
    Effect.gen(function* () {
      const shell = shells.get(threadId);
      const runStatus =
        shell?.activeRunId !== null && shell?.activeRunId !== undefined ? "running" : "completed";
      const read = makeReadResult(threadId, childRunId, runStatus, {
        archived: shell?.archivedAt !== null,
        settled: shell?.settledOverride === "settled" || shell?.settledAt !== null,
      });
      if (environmentId === undefined) {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (scope.thread !== undefined) {
          yield* LaunchCompletionNoticeTracker.recordLaunchTerminalRead({
            callerId: scope.thread.threadId,
            read,
            threads,
          });
        }
      }
      return read;
    });

  const makeScopeLayer = (threadId: ThreadId) =>
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: `thread:${threadId}`,
      thread: {
        threadId,
        providerSessionId: `provider-session:${threadId}`,
        providerInstanceId: PROVIDER_INSTANCE_ID,
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    });

  const baseDeps = Layer.mergeAll(
    trackerLayer,
    ProviderRegistryMock.layer(),
    ServerSettings.layerTest({}),
    Layer.succeed(ThreadManagement.ThreadManagementService, {
      getThreadShell: (threadId: ThreadId) => Effect.succeed(shells.get(threadId) ?? null),
      getProjectThreadRecords: (target: { readonly threadId: ThreadId }) =>
        Effect.succeed({
          thread: shells.get(target.threadId)!,
          runs: target.threadId === CALLER_THREAD_ID ? callerRuns : [],
          messages: target.threadId === CALLER_THREAD_ID ? callerMessages : [],
        }),
      getThreadRecords: (threadId: ThreadId, fields: ReadonlyArray<string>) =>
        Effect.succeed({
          ...(fields.includes("subagents")
            ? {
                subagents: tasks.map((task) => ({ ...task, threadId, origin: "app_owned" })),
              }
            : {}),
          ...(fields.includes("messages")
            ? { messages: threadId === CALLER_THREAD_ID ? [...callerMessages] : [] }
            : {}),
          ...(fields.includes("runs")
            ? { runs: threadId === CALLER_THREAD_ID ? [...callerRuns] : [] }
            : {}),
        }),
      waitForThread: ({ runId }: { runId: RunId }) => {
        waits.push(runId);
        return Deferred.succeed(waitEntered, undefined).pipe(
          Effect.andThen(Deferred.await(waitGate)),
        );
      },
      settleThread: (input: { readonly threadId: ThreadId; readonly byOwnAgent?: boolean }) => {
        const shell = shells.get(input.threadId);
        if (input.byOwnAgent && shell?.activeRunId !== null && shell?.activeRunId !== undefined) {
          return Effect.succeed({ settlesWhenTurnEnds: true } as const);
        }
        if (shell !== undefined) {
          shells.set(input.threadId, {
            ...shell,
            settledOverride: "settled",
            settledAt: DateTime.add(BASE_TIME, { seconds: 10 }),
          });
        }
        return Effect.succeed({ sequence: 1 });
      },
      dispatch: (command: OrchestrationV2Command) =>
        Effect.sync(() => {
          dispatched.push(command);
          if (command.type === "message.dispatch" && command.threadId === CALLER_THREAD_ID) {
            queuedCounter += 1;
            const runId = RunId.make(`run:caller-queued-${queuedCounter}`);
            callerRuns.push(
              makeRun(CALLER_THREAD_ID, runId, "queued", {
                userMessageId: command.messageId,
              }),
            );
          }
          if (command.type === "queued-run.cancel" && command.threadId === CALLER_THREAD_ID) {
            const index = callerRuns.findIndex((run) => run.id === command.runId);
            if (index >= 0) {
              callerRuns[index] = { ...callerRuns[index]!, status: "cancelled" };
            }
          }
          if (command.type === "thread.unsettle") {
            const shell = shells.get(command.threadId);
            if (shell !== undefined) {
              shells.set(command.threadId, {
                ...shell,
                settledOverride: "active",
                settledAt: null,
              });
            }
          }
          return { sequence: dispatched.length, storedEvents: [] };
        }),
    } as unknown as ThreadManagement.ThreadManagementService["Service"]),
    Layer.succeed(ThreadLaunch.ThreadLaunchService, {
      checkWorktreeBase: () => Effect.void,
      launch: (launch: ThreadLaunch.ThreadLaunchInput) => {
        const threadId = launch.threadId ?? ThreadId.make("thread:child");
        launchedChildId = threadId;
        const run = makeRun(threadId, childRunId, "running", {
          userMessageId: launch.initialMessage?.messageId ?? MessageId.make("msg:init"),
        });
        shells.set(
          threadId,
          makeShell(threadId, {
            activeRunId: childRunId,
            latestRunId: childRunId,
          }),
        );
        return Effect.succeed({
          threadId,
          projection: {
            thread: {
              id: threadId,
              projectId: launch.projectId,
              title: launch.title,
              modelSelection: launch.modelSelection,
            },
            runs: [run],
          },
          resumed: false,
        } as unknown as ThreadLaunch.ThreadLaunchResult);
      },
    } as unknown as ThreadLaunch.ThreadLaunchService["Service"]),
    Layer.succeed(Project.ProjectService, {
      getById: (id: ProjectId) =>
        Effect.succeed(
          id === PROJECT_ID
            ? Option.some({
                id,
                workspaceRoot: "/projects/launch-notice",
                defaultModelSelection: MODEL_SELECTION,
              } as unknown as ProjectRecord)
            : Option.none(),
        ),
      workspaceScanDirectory: Effect.succeed,
    } as unknown as Project.ProjectService["Service"]),
    Layer.succeed(PeerForwarding.PeerForwarding, {
      call: (
        _scope: McpInvocationContext.McpInvocationScope,
        tool: { readonly name: string },
        environmentId: EnvironmentId,
        params: unknown,
      ) => {
        if (tool.name === "t3_thread_launch") {
          const threadId = ThreadId.make("thread:remote-child");
          launchedChildId = threadId;
          shells.set(
            threadId,
            makeShell(threadId, {
              activeRunId: childRunId,
              latestRunId: childRunId,
            }),
          );
          return Effect.succeed({
            threadId,
            link: `[Remote](t3-thread://v2/${environmentId}/${threadId})`,
            projectId: PROJECT_ID,
            modelSelection: MODEL_SELECTION,
            runId: childRunId,
            status: "running",
          });
        }
        if (tool.name === "t3_thread_send")
          return options.remoteSendDelayMs === undefined
            ? Effect.succeed(sent)
            : TestClock.adjust(options.remoteSendDelayMs).pipe(Effect.as(sent));
        if (tool.name === "t3_thread_read") {
          const { threadId } = params as { readonly threadId: ThreadId };
          return readThreadImpl(threadId, environmentId);
        }
        return Effect.succeed({});
      },
      waitForThread: (_scope: unknown, _env: EnvironmentId, { runId }: { runId: RunId }) => {
        waits.push(runId);
        return Deferred.succeed(waitEntered, undefined).pipe(
          Effect.andThen(Deferred.await(remoteWaitGate)),
        );
      },
      readThread: (
        _scope: McpInvocationContext.McpInvocationScope,
        _environmentId: EnvironmentId,
        input: { readonly threadId: ThreadId },
      ) => {
        const shell = shells.get(input.threadId);
        return Effect.succeed(
          makeReadResult(input.threadId, childRunId, "completed", {
            archived: options.remoteChildState?.archived ?? shell?.archivedAt !== null,
            settled:
              options.remoteChildState?.settled ??
              (shell?.settledOverride === "settled" || shell?.settledAt !== null),
          }),
        );
      },
    } as unknown as PeerForwarding.PeerForwarding["Service"]),
    Layer.succeed(RemoteDelegation.RemoteDelegation, {
      delegate: () => Effect.die("Unexpected delegation"),
      cancel: () => Effect.die("Unexpected cancellation"),
      runStatus: () => Effect.succeed(null),
      start: () => Effect.void,
      listUnresolvedIntents: () => Effect.succeed([]),
      streamIntentReconciliations: Stream.empty,
      followUp: (_scope, _env, _request, result) => Effect.succeed(result),
    }),
    Layer.succeed(OrchestratorMcpService.OrchestratorMcpService, {
      sendToThread: () => Effect.succeed(sent),
      readThread: (
        _scope: McpInvocationContext.McpInvocationScope,
        input: { readonly threadId: ThreadId },
      ) => readThreadImpl(input.threadId),
    } as unknown as OrchestratorMcpService.OrchestratorMcpService["Service"]),
    Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    } as unknown as ManagedProjectFolders.ManagedProjectFolders["Service"]),
    DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  ).pipe(
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-launch-notice-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  const runWithScope = <
    A,
    E,
    R extends Layer.Success<typeof baseDeps> | McpInvocationContext.McpInvocationContext,
  >(
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
  ) => effect.pipe(Effect.provide(Layer.mergeAll(baseDeps, makeScopeLayer(threadId))));

  const launchChild = (environmentId?: EnvironmentId, notifyOnCompletion = true) =>
    runWithScope(
      CALLER_THREAD_ID,
      Effect.gen(function* () {
        const toolkit = yield* ProjectToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer)),
        );
        const collected = yield* toolkit
          .handle("t3_thread_launch", {
            title: "Child Worker",
            message: "Do the work",
            notifyOnCompletion,
            ...(environmentId === undefined ? {} : { environmentId }),
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        if (notifyOnCompletion) yield* Deferred.await(waitEntered);
        return collected.at(-1)?.result as { readonly threadId: ThreadId; readonly runId: RunId };
      }),
    );

  const send = (
    params: {
      environmentId?: EnvironmentId;
      mode?: "queue" | "steer" | "restart";
      notifyOnCompletion?: boolean;
    } = {},
    callerId = CALLER_THREAD_ID,
  ) =>
    runWithScope(
      callerId,
      Effect.gen(function* () {
        const toolkit = yield* OrchestratorToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer)),
        );
        const output = yield* toolkit
          .handle("t3_thread_send", {
            threadId: sent.threadId,
            message: "Continue",
            ...params,
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        expect(output.at(-1)?.result).toMatchObject({ runId: sent.runId, delivery: sent.delivery });
        yield* settleDetached;
      }),
    );

  const parentReadChild = (threadId: ThreadId, environmentId?: EnvironmentId) =>
    runWithScope(
      CALLER_THREAD_ID,
      Effect.gen(function* () {
        const toolkit = yield* OrchestratorToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer)),
        );
        yield* toolkit
          .handle("t3_thread_read", {
            threadId,
            ...(environmentId === undefined ? {} : { environmentId }),
          })
          .pipe(Stream.unwrap, Stream.runCollect);
      }),
    );

  const organizeThread = (
    actorThreadId: ThreadId,
    targetThreadId: ThreadId,
    action: "settle" | "unsettle" | "archive",
  ) =>
    runWithScope(
      actorThreadId,
      Effect.gen(function* () {
        const toolkit = yield* ThreadToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(ThreadHandlers.layer)),
        );
        yield* toolkit
          .handle("t3_thread_organize", { threadId: targetThreadId, action })
          .pipe(Stream.unwrap, Stream.runCollect);
      }),
    );

  const settleDetached = Effect.forEach(Array.from({ length: 12 }), () => Effect.yieldNow, {
    discard: true,
  });

  const finishChild = (
    status: OrchestrationV2Run["status"],
    shellPatch: Partial<OrchestrationV2ThreadShell> = {},
    runPatch: Partial<OrchestrationV2Run> = {},
  ) =>
    Effect.gen(function* () {
      const threadId = launchedChildId!;
      const existing = shells.get(threadId)!;
      shells.set(threadId, { ...existing, activeRunId: null, ...shellPatch });
      yield* Deferred.succeed(waitGate, {
        threadId,
        run: makeRun(threadId, childRunId, status, runPatch),
        timedOut: false,
      });
      yield* settleDetached;
    });

  const finishRemoteChild = (
    status: OrchestrationV2Run["status"],
    answeredBy = childRunId,
    startedAt?: string,
  ) =>
    Effect.gen(function* () {
      const threadId = launchedChildId!;
      const existing = shells.get(threadId)!;
      shells.set(threadId, { ...existing, activeRunId: null });
      yield* Deferred.succeed(remoteWaitGate, {
        threadId,
        runId: answeredBy,
        startedAt,
        status,
        timedOut: false,
      });
      yield* settleDetached;
    });

  const launchNotices = () =>
    dispatched.filter(
      (
        command,
      ): command is Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> =>
        command.type === "message.dispatch" &&
        command.messageId.startsWith("message:launch-notice:"),
    );

  return {
    childRunId,
    startRound,
    send,
    waits,
    tasks,
    shells,
    callerMessages,
    callerRuns,
    dispatched,
    launchNotices,
    launchChild,
    parentReadChild,
    organizeThread,
    finishChild,
    finishRemoteChild,
    settleDetached,
  };
});

it.effect("wakes parent exactly once on normal completion and on failure", () =>
  Effect.gen(function* () {
    for (const status of ["completed", "failed"] as const) {
      const harness = yield* createHarness();
      const launched = yield* harness.launchChild();
      yield* harness.finishChild(status);

      const notices = harness.launchNotices();
      expect(notices, status).toHaveLength(1);
      expect(notices[0]?.text, status).toContain(`ended: ${status}`);
      expect(notices[0]?.text, status).toContain(launched.threadId);
    }
  }),
);

it.effect("still wakes parent when parent only read child progress mid-run", () =>
  Effect.gen(function* () {
    const harness = yield* createHarness();
    const launched = yield* harness.launchChild();

    // Child is still running when parent checks progress.
    yield* harness.parentReadChild(launched.threadId);
    yield* harness.finishChild("completed");

    expect(harness.launchNotices()).toHaveLength(1);
  }),
);

it.effect(
  "skips duplicate ended: completed wakeup when child already messaged parent during run",
  () =>
    Effect.gen(function* () {
      const harness = yield* createHarness();
      const launched = yield* harness.launchChild();

      harness.callerMessages.push(
        makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:child-receipt"), {
          senderThreadId: launched.threadId,
        }),
      );
      yield* harness.finishChild("completed");

      expect(harness.launchNotices()).toHaveLength(0);
    }),
);

it.effect(
  "does not suppress wakeup for unrelated senders or when child fails after progress message",
  () =>
    Effect.gen(function* () {
      // Message from another thread or human does not suppress completion wakeup.
      const unrelated = yield* createHarness();
      yield* unrelated.launchChild();
      unrelated.callerMessages.push(
        makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:other-thread"), {
          senderThreadId: ThreadId.make("thread:someone-else"),
        }),
        makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:human"), {
          createdBy: "user",
          creationSource: "web",
        }),
      );
      yield* unrelated.finishChild("completed");
      expect(unrelated.launchNotices()).toHaveLength(1);

      // Child sent an interim update but later failed: parent still gets the failure notice.
      const failedAfterProgress = yield* createHarness();
      const launched = yield* failedAfterProgress.launchChild();
      failedAfterProgress.callerMessages.push(
        makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:child-progress"), {
          senderThreadId: launched.threadId,
        }),
      );
      yield* failedAfterProgress.finishChild("failed");
      expect(failedAfterProgress.launchNotices()).toHaveLength(1);
      expect(failedAfterProgress.launchNotices()[0]?.text).toContain("ended: failed");
    }),
);

it.effect(
  "skips wakeup when parent already read the child run's terminal state before dispatch",
  () =>
    Effect.gen(function* () {
      const harness = yield* createHarness();
      const launched = yield* harness.launchChild();

      // Child reaches terminal state and parent reads it before the launch notice fiber dispatches.
      const existing = harness.shells.get(launched.threadId)!;
      harness.shells.set(launched.threadId, { ...existing, activeRunId: null });
      yield* harness.parentReadChild(launched.threadId);
      yield* harness.finishChild("completed");

      expect(harness.launchNotices()).toHaveLength(0);
    }),
);

it.effect(
  "cancels an already-queued launch notice if parent reads child terminal state in-turn",
  () =>
    Effect.gen(function* () {
      const harness = yield* createHarness();
      const launched = yield* harness.launchChild();

      // Child finishes first while parent is still active, queueing the launch notice.
      yield* harness.finishChild("completed");
      expect(harness.launchNotices()).toHaveLength(1);
      expect(harness.callerRuns.some((run) => run.status === "queued")).toBe(true);

      // Parent reads child's terminal state before its active turn ends -> queued notice is cancelled.
      yield* harness.parentReadChild(launched.threadId);
      const cancellations = harness.dispatched.filter((cmd) => cmd.type === "queued-run.cancel");
      expect(cancellations).toHaveLength(1);
      expect(harness.callerRuns.some((run) => run.status === "queued")).toBe(false);
    }),
);

it.effect("suppresses wakeup on interrupted, cancelled, and rolled_back terminal statuses", () =>
  Effect.gen(function* () {
    for (const status of ["interrupted", "cancelled", "rolled_back"] as const) {
      const harness = yield* createHarness();
      yield* harness.launchChild();
      yield* harness.finishChild(status);

      expect(harness.launchNotices(), status).toHaveLength(0);
    }
  }),
);

it.effect("suppresses wakeup when child thread is archived or settled", () =>
  Effect.gen(function* () {
    const archived = yield* createHarness();
    yield* archived.launchChild();
    yield* archived.finishChild("completed", {
      archivedAt: DateTime.add(BASE_TIME, { seconds: 8 }),
    });
    expect(archived.launchNotices()).toHaveLength(0);

    const settled = yield* createHarness();
    yield* settled.launchChild();
    yield* settled.finishChild("completed", {
      settledOverride: "settled",
      settledAt: DateTime.add(BASE_TIME, { seconds: 8 }),
    });
    expect(settled.launchNotices()).toHaveLength(0);

    // Child requests self-settle mid-run (`settlesWhenTurnEnds: true`), racing ahead of settledAt write.
    const selfSettled = yield* createHarness();
    const selfSettledLaunch = yield* selfSettled.launchChild();
    yield* selfSettled.organizeThread(
      selfSettledLaunch.threadId,
      selfSettledLaunch.threadId,
      "settle",
    );
    yield* selfSettled.finishChild("completed");
    expect(selfSettled.launchNotices()).toHaveLength(0);

    // Unsettling clears pending settle so normal completion still wakes parent.
    const unsettled = yield* createHarness();
    const unsettledLaunch = yield* unsettled.launchChild();
    yield* unsettled.organizeThread(unsettledLaunch.threadId, unsettledLaunch.threadId, "settle");
    yield* unsettled.organizeThread(CALLER_THREAD_ID, unsettledLaunch.threadId, "unsettle");
    yield* unsettled.finishChild("completed");
    expect(unsettled.launchNotices()).toHaveLength(1);
  }),
);

it.effect(
  "applies interrupt, archive/settle, linkedSender, and remote read guards for remote launches",
  () =>
    Effect.gen(function* () {
      const remoteEnv = EnvironmentId.make("env:box");

      // Normal remote completion wakes parent once.
      const normal = yield* createHarness({ remoteEnvId: remoteEnv });
      const normalLaunch = yield* normal.launchChild(remoteEnv);
      yield* normal.finishRemoteChild("completed");
      expect(normal.launchNotices()).toHaveLength(1);
      expect(normal.launchNotices()[0]?.text).toContain(`environmentId ${remoteEnv}`);
      expect(normal.launchNotices()[0]?.text).toContain(normalLaunch.threadId);

      // Remote interrupt suppressed.
      const interrupted = yield* createHarness({ remoteEnvId: remoteEnv });
      yield* interrupted.launchChild(remoteEnv);
      yield* interrupted.finishRemoteChild("interrupted");
      expect(interrupted.launchNotices()).toHaveLength(0);

      // Remote archived / settled suppressed.
      const archived = yield* createHarness({
        remoteEnvId: remoteEnv,
        remoteChildState: { archived: true },
      });
      yield* archived.launchChild(remoteEnv);
      yield* archived.finishRemoteChild("completed");
      expect(archived.launchNotices()).toHaveLength(0);

      const settled = yield* createHarness({
        remoteEnvId: remoteEnv,
        remoteChildState: { settled: true },
      });
      yield* settled.launchChild(remoteEnv);
      yield* settled.finishRemoteChild("completed");
      expect(settled.launchNotices()).toHaveLength(0);

      // Remote child sent linked message back to parent -> suppressed.
      const sent = yield* createHarness({ remoteEnvId: remoteEnv });
      const sentLaunch = yield* sent.launchChild(remoteEnv);
      sent.callerMessages.push(
        makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:remote-receipt"), {
          linkedSender: {
            environmentId: remoteEnv,
            threadId: sentLaunch.threadId,
            title: "Remote",
          },
        }),
      );
      yield* sent.finishRemoteChild("completed");
      expect(sent.launchNotices()).toHaveLength(0);

      // Parent already read remote child's terminal state via t3_thread_read -> suppressed.
      const read = yield* createHarness({ remoteEnvId: remoteEnv });
      const readLaunch = yield* read.launchChild(remoteEnv);
      const remoteShell = read.shells.get(readLaunch.threadId)!;
      read.shells.set(readLaunch.threadId, { ...remoteShell, activeRunId: null });
      yield* read.parentReadChild(readLaunch.threadId, remoteEnv);
      yield* read.finishRemoteChild("completed");
      expect(read.launchNotices()).toHaveLength(0);
    }),
);

it.effect("inherits a launch notice for a queued second run and opts out for one send only", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const child = yield* h.launchChild();
    yield* h.finishChild("completed");
    h.callerMessages.push(
      makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:prior"), {
        senderThreadId: child.threadId,
        createdAt: DateTime.subtract(BASE_TIME, { seconds: 1 }),
      }),
    );
    const second = RunId.make("run:second");
    yield* h.startRound(child.threadId, second, "queued");
    yield* h.send({ mode: "queue" });
    yield* h.finishChild("completed");
    expect(h.waits).toEqual([child.runId, second]);
    expect(h.launchNotices()).toHaveLength(2);
    yield* h.startRound(child.threadId, RunId.make("run:muted"));
    yield* h.send({ notifyOnCompletion: false });
    yield* h.finishChild("completed");
    expect(h.waits).toHaveLength(2);
    yield* h.startRound(child.threadId, RunId.make("run:next"));
    yield* h.send();
    yield* h.finishChild("failed");
    expect(h.launchNotices()).toHaveLength(3);
  }),
);

it.effect("explicit send tracks only the returned run, once across retries and steers", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const child = yield* h.launchChild(undefined, false);
    yield* h.finishChild("completed");
    const runId = RunId.make("run:second");
    yield* h.startRound(child.threadId, runId, "steered");
    yield* h.send({ mode: "steer", notifyOnCompletion: true });
    yield* h.send({ mode: "steer", notifyOnCompletion: true });
    expect(h.waits).toEqual([runId]);
    yield* h.finishChild("completed");
    yield* h.send({ notifyOnCompletion: true });
    expect(h.launchNotices().map((n) => n.threadId)).toEqual([CALLER_THREAD_ID]);
    yield* h.parentReadChild(child.threadId);
    expect(h.dispatched.filter((c) => c.type === "queued-run.cancel")).toHaveLength(1);
    yield* h.startRound(child.threadId, RunId.make("run:third"));
    yield* h.send();
    expect(h.waits).toEqual([runId]);
  }),
);

it.effect("never inherits another caller's launch, self-wakes, or duplicates a task delivery", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const child = yield* h.launchChild();
    yield* h.finishChild("completed");
    const other = ThreadId.make("thread:other");
    h.shells.set(other, makeShell(other, { activeRunId: RunId.make("run:caller-other") }));
    yield* h.startRound(child.threadId, RunId.make("run:other"));
    yield* h.send({}, other);
    yield* h.send({ notifyOnCompletion: true }, child.threadId);
    h.shells.set(child.threadId, {
      ...h.shells.get(child.threadId)!,
      lineage: {
        rootThreadId: CALLER_THREAD_ID,
        parentThreadId: CALLER_THREAD_ID,
        relationshipToParent: "subagent",
      },
    });
    yield* h.startRound(child.threadId, RunId.make("run:task"), "started", {
      taskId: NodeId.make("task:1"),
    });
    yield* h.send({ notifyOnCompletion: true });
    expect(h.waits).toEqual([child.runId]);
    expect(h.launchNotices()).toHaveLength(1);
    yield* h.send({ notifyOnCompletion: true }, other);
    yield* h.finishChild("completed");
    expect(h.launchNotices().map((n) => n.threadId)).toEqual([CALLER_THREAD_ID, other]);
  }),
);

it.effect("a false steer silences the current watch without muting later runs", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const child = yield* h.launchChild();
    yield* h.finishChild("completed");
    yield* h.startRound(child.threadId, RunId.make("run:active"), "steered");
    yield* h.send({ mode: "steer" });
    yield* h.send({ mode: "steer", notifyOnCompletion: false });
    yield* h.finishChild("completed");
    expect(h.launchNotices()).toHaveLength(1);
    yield* h.startRound(child.threadId, RunId.make("run:restart"), "restarted");
    yield* h.send({ mode: "restart" });
    yield* h.finishChild("completed");
    expect(h.launchNotices()).toHaveLength(2);
  }),
);

it.effect("suppresses stopped sends and wakes on a later failure or completion", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const child = yield* h.launchChild(undefined, false);
    yield* h.finishChild("completed");
    for (const status of [
      "cancelled",
      "interrupted",
      "rolled_back",
      "failed",
      "completed",
    ] as const) {
      yield* h.startRound(child.threadId, RunId.make(`run:${status}`));
      yield* h.send({ notifyOnCompletion: true });
      yield* h.finishChild(status);
    }
    expect(h.waits).toHaveLength(5);
    expect(h.launchNotices().map((n) => n.notification?.outcome)).toEqual(["failed", "completed"]);
  }),
);

it.effect("tracks forwarded sends on the calling machine and scopes inheritance to the link", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const environmentId = EnvironmentId.make("env:box");
    const child = yield* h.launchChild(environmentId);
    yield* h.finishRemoteChild("completed");
    const second = RunId.make("run:remote");
    yield* h.startRound(child.threadId, second);
    yield* h.send({ environmentId: EnvironmentId.make("env:other") });
    yield* h.send({ environmentId });
    yield* h.send({ environmentId, notifyOnCompletion: true });
    yield* h.finishRemoteChild("completed");
    expect(h.waits).toEqual([child.runId, second]);
    expect(h.launchNotices()).toHaveLength(2);
    expect(h.launchNotices()[1]?.text).toContain(`environmentId ${environmentId}`);
  }),
);

it.effect("matches both fields of delegatedFrom without a remembered launch", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const environmentId = EnvironmentId.make("env:box");
    const child = yield* h.launchChild(environmentId, false);
    const owner = {
      environmentId: EnvironmentId.make("environment"),
      threadId: CALLER_THREAD_ID,
      title: "Parent",
    };
    yield* h.startRound(child.threadId, RunId.make("run:foreign"), "started", {
      delegatedFrom: { ...owner, environmentId },
    });
    yield* h.send({ environmentId });
    const runId = RunId.make("run:owned");
    yield* h.startRound(child.threadId, runId, "started", { delegatedFrom: owner });
    yield* h.send({ environmentId });
    yield* h.finishRemoteChild("failed");
    expect(h.waits).toEqual([runId]);
    expect(h.launchNotices()).toHaveLength(1);
  }),
);

it.effect("explicit true re-enables a muted run without forking another waiter", () =>
  Effect.gen(function* () {
    for (const initiallyWatching of [true, false]) {
      const h = yield* createHarness();
      const child = yield* h.launchChild();
      yield* h.finishChild("completed");
      const active = RunId.make("run:active");
      yield* h.startRound(child.threadId, active, "steered");
      if (initiallyWatching) yield* h.send({ mode: "steer" });
      yield* h.send({ mode: "steer", notifyOnCompletion: false });
      yield* h.send({ mode: "steer" });
      expect(h.waits.length).toBe(initiallyWatching ? 2 : 1);
      yield* h.send({ mode: "steer", notifyOnCompletion: true });
      yield* h.finishChild("completed");
      expect(h.waits).toEqual([child.runId, active]);
      expect(h.launchNotices()).toHaveLength(2);
    }
  }),
);

it.effect("a live local delegation owns its untagged restart and queue", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const child = yield* h.launchChild(undefined, false);
    h.shells.set(child.threadId, {
      ...h.shells.get(child.threadId)!,
      lineage: {
        rootThreadId: CALLER_THREAD_ID,
        parentThreadId: CALLER_THREAD_ID,
        relationshipToParent: "subagent",
      },
    });
    h.tasks.push({ childThreadId: child.threadId, result: null });
    for (const delivery of ["restarted", "queued"] as const) {
      yield* h.startRound(child.threadId, RunId.make("run:" + delivery), delivery);
      yield* h.send({ notifyOnCompletion: true });
      yield* h.finishChild("completed");
    }
    expect(h.launchNotices()).toHaveLength(0);
  }),
);

it.effect("a peer task ID alone cannot suppress the local caller's explicit notice", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("env:peer");
    const h = yield* createHarness();
    const child = yield* h.launchChild(environmentId, false);
    yield* h.startRound(child.threadId, RunId.make("run:grandchild"), "started", {
      taskId: NodeId.make("task:there"),
    });
    yield* h.send({ environmentId, notifyOnCompletion: true });
    yield* h.finishRemoteChild("completed");
    expect(h.launchNotices().map((n) => n.threadId)).toEqual([CALLER_THREAD_ID]);
  }),
);

it.effect("remote delegation owns restarts, steers and queued sends moved to its run", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("env:peer");
    const h = yield* createHarness();
    const child = yield* h.launchChild(environmentId, false);
    const delegatedFrom = {
      environmentId: EnvironmentId.make("environment"),
      threadId: CALLER_THREAD_ID,
      title: "Parent",
    };
    h.tasks.push({
      remoteChild: { environmentId, threadId: child.threadId, runId: child.runId },
      result: null,
    });
    for (const delivery of ["restarted", "steered", "queued"] as const) {
      yield* h.startRound(child.threadId, RunId.make("run:" + delivery), delivery, {
        delegatedFrom,
      });
      yield* h.send({ environmentId });
      yield* h.finishRemoteChild("completed", delivery === "queued" ? child.runId : undefined);
    }
    expect(h.launchNotices()).toHaveLength(0);
    yield* h.startRound(child.threadId, RunId.make("run:separate"), "queued", { delegatedFrom });
    yield* h.send({ environmentId, notifyOnCompletion: true });
    yield* h.finishRemoteChild("completed");
    expect(h.launchNotices()).toHaveLength(1);
  }),
);

it.effect("old progress before a steer cannot suppress the launch wait already in flight", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME));
    const h = yield* createHarness();
    const child = yield* h.launchChild();
    yield* h.startRound(child.threadId, child.runId, "steered");
    h.callerMessages.push(
      makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:old"), {
        senderThreadId: child.threadId,
      }),
    );
    yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME) + 6000);
    yield* h.send({ mode: "steer", notifyOnCompletion: true });
    yield* h.finishChild("completed");
    expect(h.waits).toEqual([child.runId]);
    expect(h.launchNotices()).toHaveLength(1);
  }),
);

it.effect("an earlier run's progress while queued does not count as this run's reply", () =>
  Effect.gen(function* () {
    const h = yield* createHarness();
    const child = yield* h.launchChild(undefined, false);
    yield* h.startRound(child.threadId, RunId.make("run:queued"), "queued");
    yield* h.send({ mode: "queue", notifyOnCompletion: true });
    h.callerMessages.push(
      makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:prior"), {
        senderThreadId: child.threadId,
      }),
    );
    yield* h.finishChild("completed", {}, { startedAt: DateTime.add(BASE_TIME, { seconds: 10 }) });
    expect(h.launchNotices()).toHaveLength(1);
  }),
);

it.effect("a linked receipt during the send round trip suppresses the completion", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("env:peer");
    const h = yield* createHarness({ remoteSendDelayMs: 10000 });
    const child = yield* h.launchChild(environmentId, false);
    yield* h.startRound(child.threadId, RunId.make("run:fast"));
    yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME));
    yield* h.send({ environmentId, notifyOnCompletion: true });
    h.callerMessages.push(
      makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:fast"), {
        linkedSender: { environmentId, threadId: child.threadId, title: "Peer" },
      }),
    );
    yield* h.finishRemoteChild("completed");
    expect(h.waits).toHaveLength(1);
    expect(h.launchNotices()).toHaveLength(0);
  }),
);

it.effect("a linked queued run ignores prior progress and accepts a reply after starting", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("env:peer");
    const h = yield* createHarness();
    const child = yield* h.launchChild(environmentId, false);
    yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME));
    h.callerMessages.push(
      makeUserMessage(CALLER_THREAD_ID, MessageId.make("msg:progress"), {
        linkedSender: { environmentId, threadId: child.threadId, title: "Peer" },
      }),
    );
    for (const seconds of [10, 2]) {
      const runId = RunId.make("run:queued-" + seconds);
      yield* h.startRound(child.threadId, runId, "queued");
      yield* h.send({ environmentId, mode: "queue", notifyOnCompletion: true });
      yield* h.finishRemoteChild(
        "completed",
        runId,
        DateTime.formatIso(DateTime.add(BASE_TIME, { seconds })),
      );
      expect(h.launchNotices()).toHaveLength(1);
    }
  }),
);
