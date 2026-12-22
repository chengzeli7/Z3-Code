import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  GUAGUA_CUSTOM_NAME_MAX_LENGTH,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { buildAssistantDisplayNameInstruction } from "@t3tools/provider-core/server/runtimeInstructions";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import {
  DEFAULT_GUAGUA_MANAGER_TITLE,
  resolveGuaguaManagerThreadTitle,
  resolveTurnAssistantDisplayName,
  syncGuaguaManagerThreadTitle,
} from "./guaguaAssistantDisplayName.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";

const decodeServerSettings = Schema.decodeSync(ServerSettings);

const Z3_DOT_PROJECT = {
  id: ProjectId.make("proj-z3-dot"),
  title: "Z3 Dot",
  workspaceRoot: "/Users/test/.z3-code-dot",
};

const APP_PROJECT = {
  id: ProjectId.make("proj-app"),
  title: "z3-code",
  workspaceRoot: "/Users/test/StudioProjects/z3-code",
};

const MANAGER_THREAD_ID = ThreadId.make("mcp:launch:guagua-main");
const MANAGER_IDENTITY = {
  projectId: Z3_DOT_PROJECT.id,
  threadId: MANAGER_THREAD_ID,
};

function makeThread(
  overrides: Partial<Parameters<typeof resolveTurnAssistantDisplayName>[0]["appThread"]> = {},
): Parameters<typeof resolveTurnAssistantDisplayName>[0]["appThread"] {
  return {
    id: MANAGER_THREAD_ID,
    projectId: Z3_DOT_PROJECT.id,
    title: "波比",
    pinnedAt: DateTime.makeUnsafe("2026-12-10T00:00:00.000Z"),
    archivedAt: null,
    lineage: {
      rootThreadId: MANAGER_THREAD_ID,
      parentThreadId: null,
      relationshipToParent: null,
    },
    createdBy: "user",
    creationSource: "web",
    ...overrides,
  };
}

describe("guaguaAssistantDisplayName", () => {
  it("normalizes guaguaCustomName in ServerSettings decode and applyServerSettingsPatch", () => {
    const decoded = decodeServerSettings({
      guaguaCustomName: "  贾维斯\r\n管家\u0000  ",
    });
    assert.equal(decoded.guaguaCustomName, "贾维斯 管家");

    const truncated = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      guaguaCustomName: "🚀".repeat(30),
    });
    assert.equal(truncated.guaguaCustomName, "🚀".repeat(GUAGUA_CUSTOM_NAME_MAX_LENGTH));

    const cleared = applyServerSettingsPatch(truncated, { guaguaCustomName: "   \t\n  " });
    assert.isNull(cleared.guaguaCustomName);
    assert.isTrue(cleared.guaguaCustomNameConfigured);
    assert.equal(
      resolveGuaguaManagerThreadTitle(cleared.guaguaCustomName),
      DEFAULT_GUAGUA_MANAGER_TITLE,
    );
    assert.equal(resolveGuaguaManagerThreadTitle("  波比  "), "波比");
    assert.equal(resolveGuaguaManagerThreadTitle(null, "Guagua"), "Guagua");

    // Atomic migration guard: applies only while unconfigured; never resurrects an explicit clear.
    const migrated = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      migrateGuaguaCustomName: "  贾维斯  ",
    });
    assert.equal(migrated.guaguaCustomName, "贾维斯");
    assert.isTrue(migrated.guaguaCustomNameConfigured);

    const ignoredResurrection = applyServerSettingsPatch(cleared, {
      migrateGuaguaCustomName: "贾维斯",
    });
    assert.isNull(ignoredResurrection.guaguaCustomName);
    assert.isTrue(ignoredResurrection.guaguaCustomNameConfigured);
  });

  it("resolves manager display name even after the real thread.title no longer contains 呱呱", () => {
    const managerThread = makeThread({ title: "波比" });

    // No custom name and nothing previously injected -> no runtime noise.
    const untouched = resolveTurnAssistantDisplayName({
      customName: null,
      appThread: managerThread,
      threadProject: Z3_DOT_PROJECT,
      managerIdentity: MANAGER_IDENTITY,
    });
    assert.isUndefined(untouched.context);
    assert.isNull(untouched.nextInjectedName);

    // Setting a custom name injects manager persona immediately.
    const renamed = resolveTurnAssistantDisplayName({
      customName: "  波比  ",
      previouslyInjectedName: "贾维斯",
      appThread: managerThread,
      threadProject: Z3_DOT_PROJECT,
      managerIdentity: MANAGER_IDENTITY,
    });
    assert.deepEqual(renamed.context, { name: "波比", role: "manager" });
    assert.equal(renamed.nextInjectedName, "波比");

    // Clearing back to empty emits a one-shot reset back to the default name, then stays quiet.
    const clearedZh = resolveTurnAssistantDisplayName({
      customName: null,
      previouslyInjectedName: "波比",
      appThread: makeThread({ title: "呱呱" }),
      threadProject: Z3_DOT_PROJECT,
      managerIdentity: MANAGER_IDENTITY,
    });
    assert.deepEqual(clearedZh.context, { name: "呱呱", role: "manager" });
    assert.isNull(clearedZh.nextInjectedName);

    const clearedEn = resolveTurnAssistantDisplayName({
      customName: null,
      previouslyInjectedName: "波比",
      appThread: makeThread({ title: "Guagua" }),
      threadProject: Z3_DOT_PROJECT,
      managerIdentity: MANAGER_IDENTITY,
    });
    assert.deepEqual(clearedEn.context, { name: "Guagua", role: "manager" });
    assert.isNull(clearedEn.nextInjectedName);
  });

  it("injects delegated role for child threads dispatched by the manager, and ignores ordinary threads", () => {
    const ordinary = resolveTurnAssistantDisplayName({
      customName: "波比",
      appThread: makeThread({
        id: ThreadId.make("thread-normal"),
        projectId: APP_PROJECT.id,
        title: "Ordinary feature work",
        pinnedAt: null,
      }),
      threadProject: APP_PROJECT,
      managerIdentity: MANAGER_IDENTITY,
    });
    assert.isUndefined(ordinary.context);

    // 1. Subagent child via lineage.parentThreadId
    const subagentChild = resolveTurnAssistantDisplayName({
      customName: "波比",
      appThread: makeThread({
        id: ThreadId.make("thread-subagent"),
        projectId: APP_PROJECT.id,
        title: "Subagent worker",
        pinnedAt: null,
        lineage: {
          rootThreadId: MANAGER_THREAD_ID,
          parentThreadId: MANAGER_THREAD_ID,
          relationshipToParent: "subagent",
        },
      }),
      threadProject: APP_PROJECT,
      managerIdentity: MANAGER_IDENTITY,
    });
    assert.deepEqual(subagentChild.context, { name: "波比", role: "delegated" });

    // 2. Top-level child thread launched via t3_thread_launch (senderThreadId === manager)
    const launchedChild = resolveTurnAssistantDisplayName({
      customName: "波比",
      appThread: makeThread({
        id: ThreadId.make("thread-launched"),
        projectId: APP_PROJECT.id,
        title: "Launched worker",
        pinnedAt: null,
        lineage: {
          rootThreadId: ThreadId.make("thread-launched"),
          parentThreadId: null,
          relationshipToParent: null,
        },
      }),
      threadProject: APP_PROJECT,
      managerIdentity: MANAGER_IDENTITY,
      senderThreadId: MANAGER_THREAD_ID,
    });
    assert.deepEqual(launchedChild.context, { name: "波比", role: "delegated" });

    // 3. Cross-machine delegated child via delegatedFrom.threadId
    const remoteDelegatedChild = resolveTurnAssistantDisplayName({
      customName: "波比",
      appThread: makeThread({
        id: ThreadId.make("thread-remote"),
        projectId: APP_PROJECT.id,
        title: "Remote worker",
        pinnedAt: null,
        delegatedFrom: {
          environmentId: EnvironmentId.make("remote-mac"),
          threadId: MANAGER_THREAD_ID,
          title: "波比",
        },
      }),
      threadProject: APP_PROJECT,
      managerIdentity: MANAGER_IDENTITY,
    });
    assert.deepEqual(remoteDelegatedChild.context, { name: "波比", role: "delegated" });
  });

  it.effect.each(["default name", "rename and reset"] as const)(
    "resolves the manager context without changing stored user messages (%s)",
    (scenario) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-guagua-name-sync-" });
        const dotRoot = path.join(tempRoot, ".z3-code-dot");
        yield* fs.makeDirectory(path.join(dotRoot, "state"), { recursive: true });
        yield* fs.writeFileString(
          path.join(dotRoot, "state", "main_thread.json"),
          JSON.stringify({ thread_id: MANAGER_THREAD_ID }),
        );

        yield* fs.writeFileString(
          path.join(dotRoot, "AGENTS.md"),
          "# Company manager\r\n<!-- z3:company-manager-brief-replies -->\r\n",
        );

        const modelSelection = {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        } satisfies ModelSelection;
        const driver = ProviderDriverKind.make("codex");
        const capturedTurns = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterTurnInput>();

        const orchestrationAdapter = {
          instanceId: modelSelection.instanceId,
          driver,
          getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: (openInput) =>
            Effect.gen(function* () {
              const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterEvent>();
              const now = DateTime.makeUnsafe("2026-12-10T00:00:00.000Z");
              return {
                instanceId: modelSelection.instanceId,
                driver,
                providerSessionId: openInput.providerSessionId,
                providerSession: {
                  id: openInput.providerSessionId,
                  driver,
                  providerInstanceId: modelSelection.instanceId,
                  status: "ready",
                  cwd: dotRoot,
                  model: modelSelection.model,
                  capabilities: CodexProviderCapabilities,
                  createdAt: now,
                  updatedAt: now,
                  lastError: null,
                },
                events: Stream.fromPubSub(events),
                ensureThread: ({ threadId }) =>
                  Effect.succeed({
                    id: ProviderThreadId.make(`provider-thread:${threadId}`),
                    driver,
                    providerInstanceId: modelSelection.instanceId,
                    providerSessionId: openInput.providerSessionId,
                    appThreadId: threadId,
                    ownerNodeId: null,
                    nativeThreadRef: {
                      driver,
                      nativeId: `native:${threadId}`,
                      strength: "strong",
                    },
                    nativeConversationHeadRef: null,
                    status: "idle",
                    firstRunOrdinal: null,
                    lastRunOrdinal: null,
                    handoffIds: [],
                    forkedFrom: null,
                    createdAt: now,
                    updatedAt: now,
                  }),
                resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
                startTurn: (turnInput) => {
                  const providerTurnId = ProviderTurnId.make(
                    `provider-turn:${turnInput.attemptId}`,
                  );
                  return Queue.offer(capturedTurns, turnInput).pipe(
                    Effect.andThen(
                      PubSub.publish(events, {
                        type: "provider_turn.updated",
                        driver,
                        providerTurn: {
                          id: providerTurnId,
                          providerThreadId: turnInput.providerThread.id,
                          nodeId: turnInput.rootNodeId,
                          runAttemptId: turnInput.attemptId,
                          nativeTurnRef: null,
                          ordinal: turnInput.providerTurnOrdinal,
                          status: "running",
                          startedAt: now,
                          completedAt: null,
                        },
                      }),
                    ),
                    Effect.andThen(
                      PubSub.publish(events, {
                        type: "turn.terminal",
                        driver,
                        providerThreadId: turnInput.providerThread.id,
                        providerTurnId,
                        runOrdinal: turnInput.runOrdinal as never,
                        status: "completed",
                        failure: null,
                        threadDisposition: "reusable",
                      }),
                    ),
                    Effect.asVoid,
                  );
                },
                steerTurn: () => Effect.void,
                interruptTurn: () => Effect.void,
                respondToRuntimeRequest: () => Effect.void,
                readThreadSnapshot: ({ providerThread }) =>
                  Effect.succeed({ providerThread, messages: [], runtimeRequests: [] }),
                rollbackThread: ({ providerThread }) =>
                  Effect.succeed({ providerThread, messages: [], runtimeRequests: [] }),
                forkThread: ({ sourceProviderThread }) => Effect.succeed(sourceProviderThread),
              } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
            }),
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
        const layerServerConfig = ServerConfig.layerTest(tempRoot, {
          prefix: "t3-guagua-name-sync-cfg-",
        });
        const layerVcs = VcsDriverRegistry.layer.pipe(
          Layer.provide(VcsProcess.layer),
          Layer.provide(layerServerConfig),
          Layer.provide(layerPlatformTest),
        );
        const projectRecord = {
          id: Z3_DOT_PROJECT.id,
          title: Z3_DOT_PROJECT.title,
          workspaceRoot: scenario === "default name" ? `${dotRoot}/` : dotRoot,
          defaultModelSelection: modelSelection,
          scripts: [],
          createdAt: "2026-12-10T00:00:00.000Z",
          updatedAt: "2026-12-10T00:00:00.000Z",
        };
        const settingsLayer = ServerSettingsService.layerTest();
        const layerTest = Layer.mergeAll(RuntimeLayer.layer, ProjectStore.layer).pipe(
          Layer.provide(McpSessionRegistryTestkit.layer),
          Layer.provide(McpProviderSessions.layer),
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(CheckpointStore.layer.pipe(Layer.provide(layerVcs))),
          Layer.provide(layerServerConfig),
          Layer.provideMerge(settingsLayer),
          Layer.provide(
            Layer.merge(
              ModelManifest.layerTest,
              Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
                getInstance: (instanceId) =>
                  Effect.succeed(
                    instanceId === providerInstance.instanceId ? providerInstance : undefined,
                  ),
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
              getById: (id: ProjectId) =>
                Effect.succeed(
                  id === Z3_DOT_PROJECT.id ? Option.some(projectRecord as never) : Option.none(),
                ),
              listShells: () => Effect.succeed([projectRecord as never]),
            } as unknown as ProjectService.ProjectService["Service"]),
          ),
          Layer.provide(
            Layer.succeed(
              HostProcess.Environment,
              scenario === "default name" ? {} : { Z3_GUAGUA_DOT: "1" },
            ),
          ),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, tempRoot)),
          Layer.provideMerge(layerPlatformTest),
        );

        yield* Effect.gen(function* () {
          const projects = yield* ProjectStore.ProjectStoreV2;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const settings = yield* ServerSettingsService.ServerSettingsService;

          yield* projects.apply({
            sequence: 0,
            eventId: EventId.make("seed:z3-dot"),
            aggregateKind: "project",
            aggregateId: Z3_DOT_PROJECT.id,
            occurredAt: "2026-12-10T00:00:00.000Z",
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            payload: {
              projectId: Z3_DOT_PROJECT.id,
              title: Z3_DOT_PROJECT.title,
              workspaceRoot: dotRoot,
              defaultModelSelection: modelSelection,
              scripts: [],
              createdAt: "2026-12-10T00:00:00.000Z",
              updatedAt: "2026-12-10T00:00:00.000Z",
            },
          });

          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:create-manager"),
            threadId: MANAGER_THREAD_ID,
            projectId: Z3_DOT_PROJECT.id,
            title: "呱呱",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "thread.pin",
            commandId: CommandId.make("cmd:pin-manager"),
            threadId: MANAGER_THREAD_ID,
          });

          if (scenario === "default name") {
            const settingsWithDefault = yield* settings.updateSettings({ guaguaCustomName: null });
            assert.isNull(settingsWithDefault.guaguaCustomName);
            for (const kind of ["ordinary", "child", "manager"] as const) {
              const threadId =
                kind === "manager" ? MANAGER_THREAD_ID : ThreadId.make(`thread-${kind}`);
              const source =
                kind === "child"
                  ? ({ createdBy: "agent", creationSource: "mcp" } as const)
                  : ({ createdBy: "user", creationSource: "web" } as const);
              if (kind !== "manager") {
                yield* orchestrator.dispatch({
                  type: "thread.create",
                  commandId: CommandId.make(`cmd:create-${kind}`),
                  threadId,
                  projectId: Z3_DOT_PROJECT.id,
                  title: "Guagua",
                  modelSelection,
                  runtimeMode: "approval-required",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  ...source,
                });
              }
              if (kind === "ordinary") {
                yield* orchestrator.dispatch({
                  type: "thread.pin",
                  commandId: CommandId.make("cmd:pin-ordinary"),
                  threadId,
                });
              }
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`cmd:default-${kind}`),
                threadId,
                messageId: MessageId.make(`msg-default-${kind}`),
                text: "Status?",
                attachments: [],
                modelSelection,
                ...(kind === "child" ? { senderThreadId: MANAGER_THREAD_ID } : {}),
                dispatchMode: { type: "start_immediately" },
                ...source,
              });
              yield* worker.drain();
              const turn = yield* Queue.take(capturedTurns);
              assert.equal(turn.threadId, threadId);
              assert.deepEqual(
                turn.assistantDisplayName,
                kind === "manager"
                  ? { name: "", role: "manager", conciseReplies: true }
                  : undefined,
              );
              assert.equal(buildAssistantDisplayNameInstruction(turn.assistantDisplayName), "");
            }
            return;
          }

          // 1. Rename assistant to "波比" in ServerSettings and sync manager thread.title.
          const updated = yield* settings.updateSettings({ guaguaCustomName: "  波比  " });
          assert.equal(updated.guaguaCustomName, "波比");
          const syncedRename = yield* syncGuaguaManagerThreadTitle({
            customName: updated.guaguaCustomName,
            commandId: CommandId.make("cmd:sync-bobi"),
            resolveManagerIdentity: () => Effect.succeed({ threadId: MANAGER_THREAD_ID }),
            getThreadShell: (tid) => orchestrator.getThreadShell(tid),
            dispatchTitleUpdate: (cmd) => orchestrator.dispatch(cmd),
          });
          assert.isTrue(syncedRename);
          const renamedShell = yield* orchestrator.getThreadShell(MANAGER_THREAD_ID);
          assert.equal(renamedShell?.title, "波比");

          // 2. Send a user turn -> adapter gets hidden assistantDisplayName, stored user message stays clean.
          const firstRunCompleted = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.threadId === MANAGER_THREAD_ID &&
                event.payload.ordinal === 1 &&
                event.payload.status === "completed",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:turn-1"),
            threadId: MANAGER_THREAD_ID,
            messageId: MessageId.make("msg-1"),
            text: "你好，请报一下你的名字",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          const firstTurn = yield* Queue.take(capturedTurns);
          assert.deepEqual(firstTurn.assistantDisplayName, {
            name: "波比",
            role: "manager",
            backgroundCoordinator: true,
            conciseReplies: true,
          });
          assert.equal(firstTurn.message.text, "你好，请报一下你的名字");
          const projection = yield* orchestrator.getThreadProjection(MANAGER_THREAD_ID);
          const userMsg = projection.messages.find((m) => m.id === MessageId.make("msg-1"));
          assert.equal(userMsg?.text, "你好，请报一下你的名字");

          // 3. Wait for turn 1 completion, clear custom name -> real thread.title restores to "呱呱" and next turn resets persona.
          yield* Fiber.join(firstRunCompleted);
          yield* fs.remove(path.join(dotRoot, "AGENTS.md"));
          const cleared = yield* settings.updateSettings({ guaguaCustomName: null });
          assert.isNull(cleared.guaguaCustomName);
          const syncedReset = yield* syncGuaguaManagerThreadTitle({
            customName: cleared.guaguaCustomName,
            commandId: CommandId.make("cmd:sync-reset"),
            resolveManagerIdentity: () => Effect.succeed({ threadId: MANAGER_THREAD_ID }),
            getThreadShell: (tid) => orchestrator.getThreadShell(tid),
            dispatchTitleUpdate: (cmd) => orchestrator.dispatch(cmd),
          });
          assert.isTrue(syncedReset);
          const resetShell = yield* orchestrator.getThreadShell(MANAGER_THREAD_ID);
          assert.equal(resetShell?.title, "呱呱");

          const secondRunCompleted = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.threadId === MANAGER_THREAD_ID &&
                event.payload.ordinal === 2 &&
                event.payload.status === "completed",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* Effect.yieldNow;
          yield* worker.drain();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:turn-2"),
            threadId: MANAGER_THREAD_ID,
            messageId: MessageId.make("msg-2"),
            text: "现在你叫什么？",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          const secondTurn = yield* Queue.take(capturedTurns);
          assert.deepEqual(secondTurn.assistantDisplayName, {
            name: "呱呱",
            role: "manager",
            backgroundCoordinator: true,
          });
          assert.equal(secondTurn.message.text, "现在你叫什么？");
          yield* Fiber.join(secondRunCompleted);
          yield* worker.drain();

          // Once the one-shot name reset is consumed, the marker still enables concise replies.
          yield* fs.writeFileString(
            path.join(dotRoot, "AGENTS.md"),
            "<!-- z3:company-manager-brief-replies -->",
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:after-reset"),
            threadId: MANAGER_THREAD_ID,
            messageId: MessageId.make("msg-after-reset"),
            text: "Status?",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          assert.deepEqual((yield* Queue.take(capturedTurns)).assistantDisplayName, {
            name: "",
            role: "manager",
            backgroundCoordinator: true,
            conciseReplies: true,
          });

          // 4. Top-level MCP-launched thread keeps manager attribution on subsequent user follow-ups.
          const launchedChildId = ThreadId.make("mcp:launch:child-followup");
          yield* settings.updateSettings({ guaguaCustomName: "波比" });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:create-child"),
            threadId: launchedChildId,
            projectId: Z3_DOT_PROJECT.id,
            title: "Manager launched task",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "agent",
            creationSource: "mcp",
          });
          const childRun1Completed = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.threadId === launchedChildId &&
                event.payload.ordinal === 1 &&
                event.payload.status === "completed",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* Effect.yieldNow;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:child-turn-1"),
            threadId: launchedChildId,
            messageId: MessageId.make("child-msg-1"),
            text: "执行子任务",
            attachments: [],
            modelSelection,
            senderThreadId: MANAGER_THREAD_ID,
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "mcp",
          });
          yield* worker.drain();
          const childTurn1 = yield* Queue.take(capturedTurns);
          assert.deepEqual(childTurn1.assistantDisplayName, {
            name: "波比",
            role: "delegated",
          });
          yield* Fiber.join(childRun1Completed);

          // User renames to "小铁" and follows up directly in the child thread without senderThreadId.
          yield* settings.updateSettings({ guaguaCustomName: "小铁" });
          yield* worker.drain();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:child-turn-2"),
            threadId: launchedChildId,
            messageId: MessageId.make("child-msg-2"),
            text: "继续补充一下汇报",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          const childTurn2 = yield* Queue.take(capturedTurns);
          assert.deepEqual(childTurn2.assistantDisplayName, {
            name: "小铁",
            role: "delegated",
          });
          assert.equal(childTurn2.message.text, "继续补充一下汇报");
        }).pipe(Effect.provide(layerTest));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
