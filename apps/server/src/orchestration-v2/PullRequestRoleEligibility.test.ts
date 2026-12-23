import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it, vi } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { WatchCheckoutClaim } from "./watchOwnership.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by PR role eligibility tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:test" },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerPlatformTest = Layer.mergeAll(
  Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
    runForThread: () => Effect.succeed({ status: "no-script" }),
  } as unknown as ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]),
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
  Layer.succeed(SourceControlProviderRegistry.SourceControlProviderRegistry, {
    resolveLink: () => Effect.die("unused"),
  } as unknown as SourceControlProviderRegistry.SourceControlProviderRegistry["Service"]),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-pr-role-eligibility-",
});

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(layerServerConfig),
  Layer.provide(layerPlatformTest),
);

const layerTest = Layer.mergeAll(
  RuntimeLayer.layer,
  RuntimeLayer.layerEventSink,
  ThreadCommandExecutor.layer,
  ProjectionStore.layer,
  ProjectStore.layer,
).pipe(
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(CheckpointStore.layer.pipe(Layer.provide(layerVcsDriverRegistryTest))),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(
    Layer.merge(
      ModelManifest.layerTest,
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) =>
          Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
        listInstances: Effect.succeed([providerInstance]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
  ),
  Layer.provide(
    Layer.merge(
      Layer.succeed(GitWorkflow.GitWorkflowService, {
        pruneWorktrees: () => Effect.void,
        createWorktree: () => Effect.succeed({} as never),
      } as unknown as GitWorkflow.GitWorkflowService["Service"]),
      layerNoTaskFolders,
    ),
  ),
  Layer.provide(
    Layer.succeed(ProjectService.ProjectService, {
      getById: () => Effect.succeedNone,
    } as unknown as ProjectService.ProjectService["Service"]),
  ),
  Layer.provideMerge(layerPlatformTest),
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

const createThread = Effect.fn("createThread")(function* (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly lineage?: OrchestrationV2AppThread["lineage"];
  readonly workflowRun?: OrchestrationV2AppThread["workflowRun"];
  readonly delegatedFrom?: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
  };
}) {
  if (input.lineage !== undefined) {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    yield* eventSink.write({
      commandId: CommandId.make(`create-${input.threadId}`),
      events: [
        {
          id: EventId.make(`event-create-${input.threadId}`),
          type: "thread.created",
          threadId: input.threadId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: input.threadId,
            projectId: input.projectId,
            title: input.title,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            pullRequests: [],
            lineage: input.lineage,
            ...(input.workflowRun ? { workflowRun: input.workflowRun } : {}),
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            pinnedAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        },
      ],
    });
    return;
  }
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create-${input.threadId}`),
    threadId: input.threadId,
    projectId: input.projectId,
    title: input.title,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
    ...(input.delegatedFrom === undefined
      ? {}
      : {
          linkOrigin: { sessionId: "peer-session-1", label: "Laptop", access: "full-access" },
          delegatedFrom: input.delegatedFrom,
        }),
  });
});

describe("PullRequestRoleEligibility", () => {
  it.effect.each(["subagent", "manager", "checkout", "unpin", "workflow"] as const)(
    "orders watch claim locks and skips peer discovery for ineligible targets: %s",
    (scenario) =>
      Effect.scoped(
        Effect.gen(function* () {
          const engine = yield* Orchestrator.OrchestratorV2;
          const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
          const store = yield* ProjectionStore.ProjectionStoreV2;
          const fs = yield* FileSystem.FileSystem;
          const root = yield* fs.makeTempDirectoryScoped();
          const projectId = ProjectId.make("dot-claim");
          yield* seedProject({
            projectId,
            title: "Z3 Dot",
            workspaceRoot: root + "/.z3-code-dot",
          });
          const manager = ThreadId.make("z-manager");
          const parent = ThreadId.make("y-parent");
          const middle = ThreadId.make("middle");
          const child = ThreadId.make("a-child");
          yield* createThread({ threadId: manager, projectId, title: "呱呱" });
          yield* engine.dispatch({
            type: "thread.pin",
            threadId: manager,
            commandId: CommandId.make("pin-manager"),
          });
          yield* createThread({ threadId: parent, projectId, title: "Parent" });
          yield* createThread({
            threadId: middle,
            projectId,
            title: "Middle",
            lineage: {
              rootThreadId: parent,
              parentThreadId: parent,
              relationshipToParent: "fork",
              sideChat: scenario === "subagent",
            },
          });
          yield* createThread({
            threadId: child,
            ...(scenario === "workflow"
              ? {
                  workflowRun: {
                    environmentId: EnvironmentId.make("workflow-host"),
                    runId: "run-1",
                    workflow: "fix",
                    step: "write",
                  },
                }
              : {}),
            projectId,
            title: "Child",
            lineage: {
              rootThreadId: parent,
              parentThreadId: middle,
              relationshipToParent: scenario === "subagent" ? "subagent" : "fork",
            },
          });
          const watch = (threadId: ThreadId, number: number) =>
            engine.dispatch({
              type: "thread.pull-request.watch",
              commandId: CommandId.make("watch-" + threadId),
              threadId,
              host: "github.com",
              repository: "acme/app",
              number,
              watching: true,
              link: { url: "https://github.com/acme/app/pull/" + number, source: "agent" },
            });
          const bind = (threadId: ThreadId) =>
            engine.dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make("bind-" + threadId),
              threadId,
              worktreePath: root,
            });
          const previous = scenario === "subagent" ? middle : parent;
          yield* bind(previous);
          yield* watch(previous, 1);
          if (scenario === "checkout") {
            yield* bind(child);
            yield* watch(child, 2);
          }
          const discovered = vi.spyOn(store, "getThreadsWithPullRequests");
          const acquired: ThreadId[] = [];
          const lock = executor.withLock;
          const recordLock: typeof lock = (id, effect) =>
            lock(
              id,
              Effect.andThen(
                Effect.sync(() => acquired.push(id)),
                effect,
              ),
            );
          const locks = vi.spyOn(executor, "withLock").mockImplementation(recordLock);
          try {
            if (scenario === "unpin") {
              // The manager becomes eligible while waiting for its own lock.
              const unpin = engine
                .dispatch({
                  type: "thread.unpin",
                  threadId: manager,
                  commandId: CommandId.make("unpin-manager"),
                })
                .pipe(Effect.orDie);
              const unpinFirst: typeof lock = (id, effect) =>
                Effect.andThen(unpin, lock(id, effect));
              locks.mockImplementationOnce(unpinFirst);
              yield* watch(manager, 1);
              assert.isDefined((yield* engine.getThreadShell(manager))?.pullRequests?.[0]?.watch);
              assert.isUndefined((yield* engine.getThreadShell(parent))?.pullRequests?.[0]?.watch);
            } else if (scenario === "checkout") {
              yield* bind(manager).pipe(Effect.provideService(WatchCheckoutClaim, root));
              assert.deepEqual(acquired, [manager, parent, child]);
              assert.equal(discovered.mock.calls.length, 1);
            } else if (scenario !== "workflow") {
              const target = scenario === "manager" ? manager : child;
              const error = yield* watch(target, 1).pipe(Effect.flip);
              assert.include(
                String(error.cause),
                scenario === "manager" ? "Guagua manager thread" : "is a subagent",
              );
              assert.deepEqual(acquired, [target]);
              assert.isEmpty(discovered.mock.calls);
            }
            if (scenario === "subagent" || scenario === "workflow") {
              acquired.length = 0;
              yield* bind(child).pipe(Effect.provideService(WatchCheckoutClaim, root));
              assert.deepEqual(acquired, [child]);
              assert.isEmpty(discovered.mock.calls);
              assert.isDefined((yield* engine.getThreadShell(previous))?.pullRequests?.[0]?.watch);
            }
          } finally {
            locks.mockRestore();
            discovered.mockRestore();
          }
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "clears active watches and rejects sync wakes when a watched thread is pinned and renamed into the Guagua manager",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-watch-pin-rename-" });
          const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
          yield* fs.makeDirectory(dotWorkspace, { recursive: true });

          const dotProject = ProjectId.make("proj-dot-pin-rename");
          const threadId = ThreadId.make("thread-watch-then-pin-rename");
          yield* seedProject({
            projectId: dotProject,
            title: "Z3 Dot",
            workspaceRoot: dotWorkspace,
          });
          yield* createThread({
            threadId,
            projectId: dotProject,
            title: "Ordinary PR task",
          });

          // Start watching while ordinary & unpinned.
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make("watch-start-ordinary"),
            threadId,
            host: "github.com",
            repository: "acme/repo",
            number: 42,
            watching: true,
            link: { url: "https://github.com/acme/repo/pull/42", source: "agent" },
          });
          const beforePin = yield* orchestrator.getThreadShell(threadId);
          const startedAt = beforePin?.pullRequests?.[0]?.watch?.startedAt;
          assert.isDefined(startedAt);

          // Pin first (title still ordinary -> watch stays active), then rename to Guagua manager.
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-ordinary"),
            threadId,
          });
          assert.isDefined(
            (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch,
          );

          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("rename-to-guagua"),
            threadId,
            title: "呱呱 · 主线",
          });

          const afterRename = yield* orchestrator.getThreadShell(threadId);
          assert.isUndefined(afterRename?.pullRequests?.[0]?.watch);
          assert.equal(afterRename?.pullRequests?.[0]?.endedWatch?.startedAt, startedAt);

          // Subsequent wake sync is rejected.
          const syncError = yield* orchestrator
            .dispatch({
              type: "thread.pull-request-watch.sync",
              commandId: CommandId.make("sync-after-rename"),
              threadId,
              host: "github.com",
              repository: "acme/repo",
              number: 42,
              startedAt: startedAt!,
              watch: null,
              wake: {
                messageId: MessageId.make("msg-stale-wake"),
                text: "PR checks failed",
                notification: {
                  source: { kind: "monitor" },
                  outcome: "updated",
                  summary: "PR #42 checks failed",
                },
              },
            })
            .pipe(Effect.flip);
          assert.equal(syncError._tag, "OrchestratorDispatchError");
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "cancels already-queued PR monitor wakes (including watchEnded final notices) after the thread becomes Guagua manager",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-queued-wake-" });
          const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
          yield* fs.makeDirectory(path.join(dotWorkspace, "state"), { recursive: true });

          const dotProject = ProjectId.make("proj-dot-queued");
          const threadId = ThreadId.make("thread-queued-wake");
          yield* seedProject({
            projectId: dotProject,
            title: "Z3 Dot",
            workspaceRoot: dotWorkspace,
          });
          yield* createThread({
            threadId,
            projectId: dotProject,
            title: "Active PR thread",
          });

          // Start a watch, then dispatch a user message to hold an active run, then queue a watchEnded monitor wake.
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make("watch-start-queued"),
            threadId,
            host: "github.com",
            repository: "acme/repo",
            number: 88,
            watching: true,
            link: { url: "https://github.com/acme/repo/pull/88", source: "agent" },
          });
          const startedAt = (yield* orchestrator.getThreadShell(threadId))!.pullRequests![0]!.watch!
            .startedAt;

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("msg-active-1"),
            threadId,
            messageId: MessageId.make("user-msg-active-1"),
            text: "Working on something",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });
          const activeRunId = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!.id;

          // Queue a final watchEnded monitor wake while the thread is still eligible.
          yield* orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: CommandId.make("watch-sync-ended-wake"),
            threadId,
            host: "github.com",
            repository: "acme/repo",
            number: 88,
            startedAt,
            watch: null,
            wake: {
              messageId: MessageId.make("msg-queued-pr-ended"),
              text: "PR #88 merged",
              notification: {
                source: { kind: "monitor" },
                outcome: "completed",
                summary: "PR #88 merged",
              },
            },
          });

          const beforeSwitch = yield* orchestrator.getThreadProjection(threadId);
          const queuedRun = beforeSwitch.runs.find((run) => run.status === "queued");
          assert.isDefined(queuedRun);

          // Now pin and switch state/main_thread.json so this thread becomes the Guagua manager.
          yield* fs.writeFileString(
            path.join(dotWorkspace, "state", "main_thread.json"),
            JSON.stringify({ thread_id: threadId }),
          );
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-as-main-manager"),
            threadId,
          });

          // End the active run via interrupt; queue progression must cancel the stale PR monitor wake.
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("interrupt-active-1"),
            threadId,
            runId: activeRunId,
            reason: "done",
          });
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("resume-queue-after-role-change"),
            threadId,
          });

          const afterResume = yield* orchestrator.getThreadProjection(threadId);
          const refreshedQueued = afterResume.runs.find((run) => run.id === queuedRun!.id);
          assert.equal(refreshedQueued?.status, "cancelled");
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "unifies PR watch refusal for local subagents and cross-machine delegated threads while allowing normal forks and explicit unwatch",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const appProject = ProjectId.make("proj-app-subagent");
          yield* seedProject({
            projectId: appProject,
            title: "App",
            workspaceRoot: "/tmp/app-subagent-test",
          });

          const rootId = ThreadId.make("thread-root");
          const forkId = ThreadId.make("thread-fork");
          const localSubId = ThreadId.make("thread-local-sub");
          const remoteSubId = ThreadId.make("thread-remote-sub");

          yield* createThread({ threadId: rootId, projectId: appProject, title: "Root" });
          yield* createThread({
            threadId: forkId,
            projectId: appProject,
            title: "Fork",
            lineage: { rootThreadId: rootId, parentThreadId: rootId, relationshipToParent: "fork" },
          });
          yield* createThread({
            threadId: localSubId,
            projectId: appProject,
            title: "Local subagent",
            lineage: {
              rootThreadId: rootId,
              parentThreadId: rootId,
              relationshipToParent: "subagent",
            },
          });
          yield* createThread({
            threadId: remoteSubId,
            projectId: appProject,
            title: "Remote delegated subagent",
            delegatedFrom: {
              environmentId: EnvironmentId.make("env-laptop"),
              threadId: ThreadId.make("laptop-parent"),
              title: "Laptop Parent",
            },
          });

          // Normal fork can watch PRs.
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make("watch-fork"),
            threadId: forkId,
            host: "github.com",
            repository: "acme/app",
            number: 10,
            watching: true,
            link: { url: "https://github.com/acme/app/pull/10", source: "agent" },
          });
          assert.isDefined((yield* orchestrator.getThreadShell(forkId))?.pullRequests?.[0]?.watch);

          // Both local subagent and remote delegated subagent receive the unified subagent refusal.
          for (const childId of [localSubId, remoteSubId]) {
            const error = yield* orchestrator
              .dispatch({
                type: "thread.pull-request.watch",
                commandId: CommandId.make(`watch-blocked-${childId}`),
                threadId: childId,
                host: "github.com",
                repository: "acme/app",
                number: 11,
                watching: true,
                link: { url: "https://github.com/acme/app/pull/11", source: "agent" },
              })
              .pipe(Effect.flip);
            assert.equal(error._tag, "OrchestratorDispatchError");
            assert.include(
              String(error.cause),
              "is a subagent; its parent thread watches pull requests.",
            );

            // Explicit unwatch remains allowed.
            yield* orchestrator.dispatch({
              type: "thread.pull-request.watch",
              commandId: CommandId.make(`unwatch-allowed-${childId}`),
              threadId: childId,
              host: "github.com",
              repository: "acme/app",
              number: 11,
              watching: false,
            });
          }
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "switches PR eligibility cleanly after manager role migration in state/main_thread.json",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-role-switch-" });
          const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
          yield* fs.makeDirectory(path.join(dotWorkspace, "state"), { recursive: true });
          const mainFile = path.join(dotWorkspace, "state", "main_thread.json");

          const dotProject = ProjectId.make("proj-dot-role-switch");
          const threadA = ThreadId.make("thread-manager-a");
          const threadB = ThreadId.make("thread-manager-b");
          yield* seedProject({
            projectId: dotProject,
            title: "Z3 Dot",
            workspaceRoot: dotWorkspace,
          });
          yield* createThread({ threadId: threadA, projectId: dotProject, title: "Control A" });
          yield* createThread({ threadId: threadB, projectId: dotProject, title: "Control B" });

          // Initially A is the manager via main_thread.json (with neutral title), B is ordinary.
          yield* fs.writeFileString(mainFile, JSON.stringify({ thread_id: threadA }));
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-a"),
            threadId: threadA,
          });
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-b"),
            threadId: threadB,
          });

          const blockedA = yield* orchestrator
            .dispatch({
              type: "thread.pull-request.watch",
              commandId: CommandId.make("watch-a-initial"),
              threadId: threadA,
              host: "github.com",
              repository: "acme/app",
              number: 20,
              watching: true,
              link: { url: "https://github.com/acme/app/pull/20", source: "agent" },
            })
            .pipe(Effect.flip);
          assert.equal(blockedA._tag, "OrchestratorDispatchError");
          assert.include(String(blockedA.cause), "Guagua manager thread");

          // B can start a PR watch while A is manager.
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make("watch-b-initial"),
            threadId: threadB,
            host: "github.com",
            repository: "acme/app",
            number: 21,
            watching: true,
            link: { url: "https://github.com/acme/app/pull/21", source: "agent" },
          });
          const bStartedAt = (yield* orchestrator.getThreadShell(threadB))!.pullRequests![0]!.watch!
            .startedAt;

          // Role migration: switch state/main_thread.json to B.
          yield* fs.writeFileString(mainFile, JSON.stringify({ thread_id: threadB }));

          // Now A is no longer the manager and can watch PRs.
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make("watch-a-after-switch"),
            threadId: threadA,
            host: "github.com",
            repository: "acme/app",
            number: 22,
            watching: true,
            link: { url: "https://github.com/acme/app/pull/22", source: "agent" },
          });
          assert.isDefined((yield* orchestrator.getThreadShell(threadA))?.pullRequests?.[0]?.watch);

          // B is now the manager: waking B via watch sync is refused, while ending its watch (`watch: null`) succeeds.
          const refusedWakeB = yield* orchestrator
            .dispatch({
              type: "thread.pull-request-watch.sync",
              commandId: CommandId.make("wake-b-after-switch"),
              threadId: threadB,
              host: "github.com",
              repository: "acme/app",
              number: 21,
              startedAt: bStartedAt,
              watch: null,
              wake: {
                messageId: MessageId.make("msg-wake-b-refused"),
                text: "PR #21 updated",
                notification: {
                  source: { kind: "monitor" },
                  outcome: "updated",
                  summary: "PR #21 updated",
                },
              },
            })
            .pipe(Effect.flip);
          assert.equal(refreshedErrorTag(refusedWakeB), "OrchestratorDispatchError");

          yield* orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: CommandId.make("end-b-after-switch"),
            threadId: threadB,
            host: "github.com",
            repository: "acme/app",
            number: 21,
            startedAt: bStartedAt,
            watch: null,
          });
          assert.isUndefined(
            (yield* orchestrator.getThreadShell(threadB))?.pullRequests?.[0]?.watch,
          );
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "ignores stale main_thread.json pointing to a thread moved to another project so title fallback stays active",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-stale-main-id-" });
          const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
          const otherWorkspace = path.join(tempRoot, "other-repo");
          yield* fs.makeDirectory(path.join(dotWorkspace, "state"), { recursive: true });
          yield* fs.makeDirectory(otherWorkspace, { recursive: true });

          const dotProject = ProjectId.make("proj-dot-stale-main");
          const otherProject = ProjectId.make("proj-other-moved");
          const movedThread = ThreadId.make("thread-moved-out");
          const fallbackManager = ThreadId.make("thread-title-fallback-manager");
          yield* seedProject({
            projectId: dotProject,
            title: "Z3 Dot",
            workspaceRoot: dotWorkspace,
          });
          yield* seedProject({
            projectId: otherProject,
            title: "Other Repo",
            workspaceRoot: otherWorkspace,
          });
          yield* createThread({
            threadId: movedThread,
            projectId: otherProject,
            title: "Old Main Moved Out",
          });
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-moved-out"),
            threadId: movedThread,
          });
          yield* fs.writeFileString(
            path.join(dotWorkspace, "state", "main_thread.json"),
            JSON.stringify({ thread_id: movedThread }),
          );

          // A pinned "呱呱" thread in Z3 Dot must still be treated as manager via title fallback.
          yield* createThread({
            threadId: fallbackManager,
            projectId: dotProject,
            title: "呱呱 · 主线",
          });
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-fallback-manager"),
            threadId: fallbackManager,
          });

          const blocked = yield* orchestrator
            .dispatch({
              type: "thread.pull-request.watch",
              commandId: CommandId.make("watch-blocked-fallback-manager"),
              threadId: fallbackManager,
              host: "github.com",
              repository: "acme/app",
              number: 51,
              watching: true,
              link: { url: "https://github.com/acme/app/pull/51", source: "agent" },
            })
            .pipe(Effect.flip);
          assert.equal(blocked._tag, "OrchestratorDispatchError");
          assert.include(String(blocked.cause), "Guagua manager thread");
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "rejects linking a PR in the same metadata.update command that renames a pinned thread into Guagua manager",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-rename-and-link-" });
          const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
          yield* fs.makeDirectory(dotWorkspace, { recursive: true });

          const dotProject = ProjectId.make("proj-dot-rename-and-link");
          const threadId = ThreadId.make("thread-rename-and-link");
          yield* seedProject({
            projectId: dotProject,
            title: "Z3 Dot",
            workspaceRoot: dotWorkspace,
          });
          yield* createThread({
            threadId,
            projectId: dotProject,
            title: "Ordinary pinned thread",
          });
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-before-rename-link"),
            threadId,
          });

          const rejected = yield* orchestrator
            .dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make("rename-to-guagua-and-link"),
              threadId,
              title: "呱呱 · 主线",
              linkedPullRequest: {
                projectId: dotProject,
                repository: "acme/app",
                number: 52,
                url: "https://github.com/acme/app/pull/52",
              },
            })
            .pipe(Effect.flip);
          assert.equal(rejected._tag, "OrchestratorDispatchError");
          assert.include(String(rejected.cause), "Guagua manager thread");
          assert.isEmpty((yield* orchestrator.getThreadShell(threadId))?.pullRequests ?? []);
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "allows explicit unwatch on Guagua manager even when the command also carries a link payload",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-pr-unwatch-with-link-",
          });
          const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
          yield* fs.makeDirectory(dotWorkspace, { recursive: true });

          const dotProject = ProjectId.make("proj-dot-unwatch-with-link");
          const threadId = ThreadId.make("thread-unwatch-with-link");
          yield* seedProject({
            projectId: dotProject,
            title: "Z3 Dot",
            workspaceRoot: dotWorkspace,
          });
          yield* createThread({
            threadId,
            projectId: dotProject,
            title: "Ordinary PR thread",
          });

          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make("watch-before-manager-unwatch"),
            threadId,
            host: "github.com",
            repository: "acme/app",
            number: 53,
            watching: true,
            link: { url: "https://github.com/acme/app/pull/53", source: "agent" },
          });
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-unwatch-manager"),
            threadId,
          });
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("rename-unwatch-manager"),
            threadId,
            title: "呱呱 · 主线",
          });

          // Explicit unwatch carrying link must still succeed rather than being rejected as a link attempt.
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make("explicit-unwatch-with-link"),
            threadId,
            host: "github.com",
            repository: "acme/app",
            number: 53,
            watching: false,
            link: { url: "https://github.com/acme/app/pull/53", source: "agent" },
          });
          assert.isUndefined(
            (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch,
          );
        }),
      ).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "fails closed when project metadata lookup errors instead of letting Guagua manager watch a PR",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const sql = yield* SqlClient.SqlClient;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-pr-project-read-fail-",
          });
          const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
          yield* fs.makeDirectory(dotWorkspace, { recursive: true });

          const dotProject = ProjectId.make("proj-dot-fail-closed");
          const threadId = ThreadId.make("thread-fail-closed-manager");
          yield* seedProject({
            projectId: dotProject,
            title: "Z3 Dot",
            workspaceRoot: dotWorkspace,
          });
          yield* createThread({
            threadId,
            projectId: dotProject,
            title: "呱呱 · 主线",
          });
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("pin-fail-closed-manager"),
            threadId,
          });

          // Simulate transient project store read failure; watch must fail closed (never allow watching).
          yield* sql`ALTER TABLE projection_projects RENAME TO projection_projects_hidden`;
          const failed = yield* orchestrator
            .dispatch({
              type: "thread.pull-request.watch",
              commandId: CommandId.make("watch-during-project-outage"),
              threadId,
              host: "github.com",
              repository: "acme/app",
              number: 54,
              watching: true,
              link: { url: "https://github.com/acme/app/pull/54", source: "agent" },
            })
            .pipe(Effect.flip);
          yield* sql`ALTER TABLE projection_projects_hidden RENAME TO projection_projects`;

          assert.equal(failed._tag, "OrchestratorProjectionError");
          assert.isEmpty((yield* orchestrator.getThreadShell(threadId))?.pullRequests ?? []);
        }),
      ).pipe(Effect.provide(layerTest)),
  );
});

function refreshedErrorTag(error: { readonly _tag: string }): string {
  return error._tag;
}
