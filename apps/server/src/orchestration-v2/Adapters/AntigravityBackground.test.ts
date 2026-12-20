import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { makeAcpAdapter } from "@t3tools/provider-acp/server/adapter";
import { makeAntigravityAcpRuntime } from "../../provider/acp/AntigravityAcpSupport.ts";
import { normalizeAntigravitySessionUpdate } from "../../provider/acp/AntigravityProtocol.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ProviderEventIngestor from "../ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "../ThreadCommandExecutor.ts";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import {
  type AntigravityAdapterOptions,
  type AntigravityAdapterRuntimeInput,
  makeAntigravityAcpAdapterFlavor,
  makeAntigravityAdapter,
} from "./AntigravityAdapter.ts";

const layerSession = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer(),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

/**
 * A session whose prompt reports one running command and returns end_turn, as agy 1.5.11 does
 * for `run_command` once `WaitMsBeforeAsync` passes. The test sends every later frame.
 */
const openSessionWithRunningCommand = Effect.fn("openSessionWithRunningCommand")(function* (
  commandInput: Record<string, unknown>,
  /** The prompt launches one agy 1.5 subagent instead; its records live below this profile. */
  detachedChildProfile?: string,
  /** agy 1.5.11 answers a steered prompt once the next one arrives, which runs to `releaseSteer`. */
  steering?: { readonly agentVersion: string; readonly holdsFirstPrompt: boolean },
  options?: {
    readonly profileDirectory?: string;
    readonly initialToolCalls?: ReadonlyArray<EffectAcpSchema.SessionUpdate>;
    readonly skipInitialReply?: boolean;
    readonly skipInitialUsage?: boolean;
    readonly runtimeMode?: "full-access" | "approval-required";
    readonly hasPendingReply?: () => Effect.Effect<boolean>;
    readonly onSteerPrompt?: (input: {
      readonly attempt: number;
      readonly prompt: ReadonlyArray<EffectAcpSchema.ContentBlock>;
      readonly send: (
        update: EffectAcpSchema.SessionUpdate,
      ) => Effect.Effect<void, EffectAcpErrors.AcpError>;
    }) => Effect.Effect<EffectAcpSchema.PromptResponse | undefined, EffectAcpErrors.AcpError>;
    readonly steerDispatchGate?: {
      readonly reached: Deferred.Deferred<void>;
      readonly release: Deferred.Deferred<void>;
    };
    /** Finalization pauses here between marking the turn finalized and clearing it. */
    readonly finalizeGate?: {
      readonly reached: Deferred.Deferred<void>;
      readonly release: Deferred.Deferred<void>;
    };
    /** Trailing transcript reads pause here while holding transcriptDrainPermit. */
    readonly trailingTranscriptGate?: {
      readonly armed: Ref.Ref<boolean>;
      readonly reached: Deferred.Deferred<void>;
      readonly release: Deferred.Deferred<void>;
      readonly reconcileChecked: Deferred.Deferred<void>;
    };
  },
) {
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const crypto = yield* SecureRandom.SecureRandom;
  const mockAgentPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
  );
  type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
  let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
  let requestPermission: Parameters<RuntimeService["handleRequestPermission"]>[0] | undefined;
  const send = (update: EffectAcpSchema.SessionUpdate) =>
    sessionUpdate === undefined
      ? Effect.die("the adapter must handle session updates")
      : sessionUpdate(normalizeAntigravitySessionUpdate({ sessionId: "mock-session-1", update }));
  const command = {
    toolCallId: "call_fetch",
    kind: "execute",
    title: "node fetch_throughput.mjs",
    rawInput: { CommandLine: "node fetch_throughput.mjs", ...commandInput },
  } as const;
  let cancels = 0;
  const prompts: Array<{
    readonly prompt: ReadonlyArray<EffectAcpSchema.ContentBlock>;
    readonly released: Deferred.Deferred<void> | undefined;
  }> = [];
  const steered = yield* Deferred.make<void>();
  const releaseSteer = yield* Deferred.make<void>();
  let terminate: AntigravityAdapterRuntimeInput["onTermination"];
  const usage = { sessionUpdate: "usage_update", used: 9000, size: 1048576 } as const;
  const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
  const scheduledFinalizes = yield* Queue.unbounded<Duration.Input>();
  const liveBackgroundTaskPolls = yield* Queue.unbounded<void>();
  const promptSettledWithBackgroundWork = yield* Queue.unbounded<void>();
  const promptCallbacks = yield* Queue.unbounded<void>();
  const inactivityChecks = yield* Queue.unbounded<"done" | "rearm" | "retired">();
  const instanceId = ProviderInstanceId.make("antigravity-wake-test");
  const threadId = ThreadId.make("thread-antigravity-wake");
  const selfInvocation = yield* resolveSelfInvocation();
  const profileDirectory = options?.profileDirectory ?? detachedChildProfile;
  const adapterOptions: AntigravityAdapterOptions = {
    instanceId,
    selfInvocation,
    continuationRequests: { offer: (request) => Effect.sync(() => void offers.push(request)) },
    makeRuntime: (input) => {
      terminate = input.onTermination;
      return makeAntigravityAcpRuntime({
        ...input,
        childProcessSpawner,
        spawn: {
          command: process.execPath,
          args: [mockAgentPath],
          cwd: input.cwd,
          env: {
            T3_ACP_ANTIGRAVITY: "1",
            ...(steering === undefined ? {} : { T3_ACP_AGENT_VERSION: steering.agentVersion }),
          },
        },
      }).pipe(
        Effect.provideService(SecureRandom.SecureRandom, crypto),
        Effect.map((runtime): RuntimeService => ({
          ...runtime,
          cancel: Effect.sync(() => {
            cancels += 1;
          }),
          handleSessionUpdate: (handler) =>
            Effect.sync(() => {
              sessionUpdate = handler;
            }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
          handleRequestPermission: (handler) =>
            Effect.sync(() => {
              requestPermission = handler;
            }).pipe(Effect.andThen(runtime.handleRequestPermission(handler))),
          prompt: (payload, promptOptions) =>
            Effect.gen(function* () {
              prompts.push({ prompt: payload.prompt, released: promptOptions?.released });
              if (prompts.length > 1 && options?.steerDispatchGate !== undefined) {
                yield* Deferred.succeed(options.steerDispatchGate.reached, undefined);
                yield* Deferred.await(options.steerDispatchGate.release);
              }
              if (promptOptions?.dispatched !== undefined) {
                yield* Deferred.succeed(promptOptions.dispatched, undefined);
              }
              if (prompts.length > 1) {
                yield* Deferred.succeed(steered, undefined);
                if (options?.onSteerPrompt !== undefined) {
                  const handled = yield* options.onSteerPrompt({
                    attempt: prompts.length - 1,
                    prompt: payload.prompt,
                    send,
                  });
                  if (handled !== undefined) return handled;
                }
                yield* Deferred.await(releaseSteer);
                return { stopReason: "end_turn" as const };
              }
              if (options?.initialToolCalls !== undefined) {
                for (const toolUpdate of options.initialToolCalls) {
                  yield* send(toolUpdate);
                }
              } else {
                yield* send(
                  detachedChildProfile === undefined
                    ? { sessionUpdate: "tool_call", ...command, status: "in_progress" }
                    : {
                        sessionUpdate: "tool_call",
                        toolCallId: "call_research",
                        kind: "other",
                        title: "Run invoke_subagent",
                        status: "completed",
                        rawInput: { TypeName: "research", Role: "Researcher", Prompt: "Read it" },
                      },
                );
              }
              if (options?.skipInitialReply !== true) {
                yield* send({
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "I'll render once the fetch finishes." },
                });
              }
              if (options?.skipInitialUsage !== true) yield* send(usage);
              if (steering?.holdsFirstPrompt === true) yield* Deferred.await(steered);
              return { stopReason: "end_turn" as const };
            }),
        })),
      );
    },
    withProcess: (_stop, task) => task,
    defaultModel: Effect.undefined,
    ...(profileDirectory === undefined ? {} : { profileDirectory }),
  };
  const finalizeGate = options?.finalizeGate;
  const trailingTranscriptGate = options?.trailingTranscriptGate;
  const baseFlavor =
    options === undefined
      ? undefined
      : makeAntigravityAcpAdapterFlavor({
          ...adapterOptions,
          random: crypto,
          fileSystem: yield* FileSystem.FileSystem,
          path,
          host: yield* ProviderHost.ProviderHost,
        });
  const adapter =
    baseFlavor === undefined
      ? yield* makeAntigravityAdapter(adapterOptions)
      : yield* makeAcpAdapter({
          instanceId,
          flavor: {
            ...baseFlavor,
            ...(options?.hasPendingReply === undefined
              ? {}
              : { hasPendingReply: () => options.hasPendingReply!() }),
            ...(finalizeGate === undefined
              ? {}
              : {
                  executedModel: () =>
                    Deferred.succeed(finalizeGate.reached, undefined).pipe(
                      Effect.andThen(Deferred.await(finalizeGate.release)),
                      Effect.as(undefined),
                    ),
                }),
            ...(trailingTranscriptGate === undefined
              ? {}
              : {
                  ...(baseFlavor.readSubagentTranscript === undefined
                    ? {}
                    : {
                        readSubagentTranscript: (readInput) =>
                          Effect.gen(function* () {
                            if (
                              readInput.finalize &&
                              (yield* Ref.get(trailingTranscriptGate.armed))
                            ) {
                              yield* Ref.set(trailingTranscriptGate.armed, false);
                              yield* Deferred.succeed(trailingTranscriptGate.reached, undefined);
                              yield* Deferred.await(trailingTranscriptGate.release);
                            }
                            return yield* baseFlavor.readSubagentTranscript!(readInput);
                          }),
                      }),
                  ...(baseFlavor.subagentsOutlivingPrompt === undefined
                    ? {}
                    : {
                        subagentsOutlivingPrompt: (queryInput) =>
                          baseFlavor.subagentsOutlivingPrompt!(queryInput).pipe(
                            Effect.tap((working) =>
                              Effect.gen(function* () {
                                if (
                                  working.atWork.length > 0 &&
                                  (yield* Deferred.isDone(trailingTranscriptGate.reached))
                                ) {
                                  yield* Deferred.succeed(
                                    trailingTranscriptGate.reconcileChecked,
                                    undefined,
                                  );
                                }
                              }),
                            ),
                          ),
                      }),
                }),
          },
          selfInvocation,
          ...(adapterOptions.continuationRequests === undefined
            ? {}
            : { continuationRequests: adapterOptions.continuationRequests }),
          testHooks: {
            afterPromptCallback: () => Queue.offer(promptCallbacks, undefined),
            onDeferredFinalizeScheduled: (debounce) => Queue.offer(scheduledFinalizes, debounce),
            onLiveBackgroundTaskPollSettled: () => Queue.offer(liveBackgroundTaskPolls, undefined),
            afterPromptSettledWithBackgroundWork: () =>
              Queue.offer(promptSettledWithBackgroundWork, undefined),
            onPromptInactivityCheck: (outcome) => Queue.offer(inactivityChecks, outcome),
          },
        });
  const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: options?.runtimeMode ?? "full-access",
    interactionMode: "default",
    cwd: process.cwd(),
  });
  const modelSelection = { instanceId, model: "gemini-test-low" } as const;
  const session = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-antigravity-wake"),
    modelSelection,
    runtimePolicy,
  });
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
  yield* session.events.pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped,
  );
  const until = (done: (event: ProviderAdapter.ProviderAdapterEvent) => boolean) =>
    Effect.gen(function* () {
      const seen: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      while (true) {
        const event = yield* Queue.take(events);
        seen.push(event);
        if (done(event)) return seen;
      }
    });
  const providerThread = yield* session.ensureThread({
    threadId,
    modelSelection,
    runtimePolicy,
  });
  const now = yield* DateTime.now;
  const startTurn = (ordinal: number, continuation: boolean) =>
    session.startTurn({
      appThread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("project-antigravity-wake"),
        title: "Antigravity wake",
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      threadId,
      runId: RunId.make(`run-antigravity-wake-${ordinal}`),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`attempt-antigravity-wake-${ordinal}`),
      rootNodeId: NodeId.make(`node-antigravity-wake-${ordinal}`),
      providerThread,
      message: {
        ...(continuation
          ? { createdBy: "agent" as const, creationSource: "provider" as const }
          : { createdBy: "user" as const, creationSource: "web" as const }),
        messageId: MessageId.make(`message-antigravity-wake-${ordinal}`),
        text: "chart the throughput",
        attachments: [],
      },
      modelSelection,
      runtimePolicy,
    });

  return {
    session,
    providerThread,
    threadId,
    command,
    usage,
    offers,
    scheduledFinalizes,
    liveBackgroundTaskPolls,
    promptSettledWithBackgroundWork,
    promptCallbacks,
    inactivityChecks,
    send,
    events,
    startTurn,
    until,
    throughTerminal: until((event) => event.type === "turn.terminal"),
    // The reply before end_turn closes when the prompt settles, held open or not.
    throughPromptSettled: until(
      (event) =>
        event.type === "turn_item.updated" &&
        event.turnItem.type === "assistant_message" &&
        event.turnItem.status === "completed",
    ),
    requestPermission: (...args: Parameters<NonNullable<typeof requestPermission>>) =>
      requestPermission === undefined
        ? Effect.die("the adapter must handle permission requests")
        : requestPermission(...args),
    cancels: () => cancels,
    prompts,
    releaseSteer: Deferred.succeed(releaseSteer, undefined),
    runtimeDies: Effect.suspend(
      () =>
        terminate?.(
          new EffectAcpErrors.AcpTransportError({ detail: "agent exited", cause: "exit" }),
        ) ?? Effect.die("the adapter must watch its runtime"),
    ),
  };
});

describe("deferred mid-turn prompt steers", () => {
  const steerEvents = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>) =>
    events.flatMap((event) =>
      event.type === "steer.updated"
        ? [[event.messageId, event.status, event.atPromptStart ?? false] as const]
        : [],
    );

  const makeSteerMessage = (id: string, text: string) => ({
    messageId: MessageId.make(id),
    text,
    attachments: [],
    createdBy: "user" as const,
    creationSource: "web" as const,
  });

  const layerIngest = (() => {
    const database = SqlitePersistence.layerMemory;
    const stores = Layer.merge(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
    ).pipe(Layer.provide(database));
    const eventSink = EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database)));
    const git = GitVcsDriver.layer.pipe(
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "agy-steer-ingest-" })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    const instances = ProviderInstanceRegistry.layerEmpty;
    return Layer.mergeAll(
      database,
      stores,
      eventSink,
      ThreadCommandExecutor.layer,
      git,
      instances,
      ProviderEventIngestor.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            instances,
            stores,
            eventSink,
            IdAllocator.layer,
            ThreadCommandExecutor.layer,
          ).pipe(Layer.provideMerge(git)),
        ),
      ),
    ).pipe(Layer.provideMerge(layerSession));
  })();

  it.effect(
    "keeps steers before their answers when a background subagent emits tool calls and auto-approved permissions while the root agent is idle",
    () =>
      Effect.gen(function* () {
        const opened = yield* openSessionWithRunningCommand(
          {},
          undefined,
          { agentVersion: "1.5.11", holdsFirstPrompt: true },
          { initialToolCalls: [], skipInitialReply: true, skipInitialUsage: true },
        );
        const { session, providerThread, usage, send, requestPermission, startTurn, until } =
          opened;
        const threadId = ThreadId.make("thread-antigravity-wake");
        const runId = RunId.make("run-antigravity-wake-1");
        const childSessionId = "27a588a9-13bf-4ffd-8c47-81c40241da27";
        const firstSteerId = MessageId.make("message-antigravity-subagent-steer-1");
        const secondSteerId = MessageId.make("message-antigravity-subagent-steer-2");

        const sendSubagentTool = (callSuffix: string) =>
          Effect.gen(function* () {
            const toolCallId = `${childSessionId}:call_${callSuffix}`;
            yield* send({
              sessionUpdate: "tool_call",
              toolCallId,
              kind: "read",
              title: `Read file_${callSuffix}.ts`,
              status: "in_progress",
            });
            yield* send({
              sessionUpdate: "tool_call_update",
              toolCallId,
              status: "completed",
            });
          });

        yield* startTurn(1, false);
        const initialAnswer = "Subagent is running; here is the first summary.";
        yield* send({
          sessionUpdate: "agent_message_chunk",
          messageId: "step-397",
          content: { type: "text", text: initialAnswer },
        });
        yield* send(usage);
        // Background subagent keeps issuing tool calls and an auto-approved permission while the root is idle.
        yield* sendSubagentTool("before_steer_1");
        yield* requestPermission(
          {
            sessionId: "mock-session-1",
            toolCall: {
              toolCallId: `${childSessionId}:call_perm_before_steer_1`,
              kind: "read",
              title: "Read AndroidManifest.xml",
            },
            options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }],
          },
          { requestId: "req-subagent-perm-1", method: "session/request_permission" },
        );
        const beforeSteer1 = yield* until(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.text === initialAnswer,
        );
        const providerTurnId = beforeSteer1.flatMap((event) =>
          event.type === "provider_turn.updated" ? [event.providerTurn.id] : [],
        )[0]!;

        yield* session.steerTurn({
          threadId,
          runId,
          providerThread,
          providerTurnId,
          message: makeSteerMessage(firstSteerId, "Which existing features conflict with the PRD?"),
        });
        const firstSteerThought = "Checking conflicts against onboarding and greeting editor.";
        const firstSteerAnswer = "Two core features conflict with the dynamic opening experiment.";
        yield* send({
          sessionUpdate: "agent_thought_chunk",
          messageId: "step-399",
          content: { type: "text", text: firstSteerThought },
        });
        yield* sendSubagentTool("during_steer_1");
        yield* send({
          sessionUpdate: "agent_message_chunk",
          messageId: "step-399",
          content: { type: "text", text: firstSteerAnswer },
        });
        yield* send(usage);
        // Right after steer 1's answer finishes, the subagent emits another tool call.
        yield* sendSubagentTool("after_steer_1");
        const afterSteer1 = yield* until(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.text === firstSteerAnswer,
        );

        yield* session.steerTurn({
          threadId,
          runId,
          providerThread,
          providerTurnId,
          message: makeSteerMessage(secondSteerId, "Double check the order of replies."),
        });
        const secondSteerThought = "Inspecting reply ordering in the projection store.";
        const secondSteerAnswer = "Confirmed: each steer stays ahead of its answer.";
        yield* send({
          sessionUpdate: "agent_thought_chunk",
          messageId: "step-401",
          content: { type: "text", text: secondSteerThought },
        });
        yield* send(usage);
        yield* send({
          sessionUpdate: "tool_call",
          toolCallId: "call_root_check",
          kind: "execute",
          title: "Run git status",
          status: "in_progress",
          rawInput: { CommandLine: "git status" },
        });
        yield* send({
          sessionUpdate: "tool_call_update",
          toolCallId: "call_root_check",
          status: "completed",
          rawOutput: { output: "clean", exit_code: 0 },
        });
        yield* send({
          sessionUpdate: "agent_message_chunk",
          messageId: "step-403",
          content: { type: "text", text: secondSteerAnswer },
        });
        yield* send(usage);
        yield* opened.releaseSteer;
        const afterSteer2 = yield* until((event) => event.type === "turn.terminal");

        // Neither steer was falsely deferred or moved after its own answer.
        assert.deepEqual(steerEvents([...beforeSteer1, ...afterSteer1, ...afterSteer2]), []);

        // Replay through ProviderEventIngestor + ProjectionStore to verify persisted positions.
        // Child tool rows belong to their own transcript, never the root timeline.
        assert.isFalse(
          [...beforeSteer1, ...afterSteer1, ...afterSteer2].some(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId?.startsWith(childSessionId) === true,
          ),
        );
        const now = yield* DateTime.now;
        const eventSink = yield* EventSink.EventSinkV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const providerSessionId = ProviderSessionId.make("provider-session-antigravity-wake");
        const instanceId = ProviderInstanceId.make("antigravity-wake-test");
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: {
                createdBy: "user",
                creationSource: "web",
                id: threadId,
                projectId: ProjectId.make("project-antigravity-wake"),
                title: "Antigravity wake",
                providerInstanceId: instanceId,
                modelSelection: { instanceId, model: "gemini-test-low" },
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                branchPullRequest: null,
                activeOrderKey: null,
                activeProviderThreadId: providerThread.id,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
                deletedAt: null,
              },
            },
          ],
        });
        const ingest = (event: ProviderAdapter.ProviderAdapterEvent) =>
          ingestor.ingestNormalized({
            providerSessionId,
            providerInstanceId: instanceId,
            threadId,
            event,
          });
        const makePersistedSteerItem = (
          messageId: MessageId,
          text: string,
        ): OrchestrationV2TurnItem => ({
          id: idAllocator.derive.userTurnItem({ messageId }),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: providerThread.id,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          messageId,
          inputIntent: "steer",
          text,
          attachments: [],
        });

        for (const event of beforeSteer1) yield* ingest(event);
        yield* ingest({
          type: "turn_item.updated",
          driver: ProviderDriverKind.make("antigravity"),
          turnItem: makePersistedSteerItem(
            firstSteerId,
            "Which existing features conflict with the PRD?",
          ),
        });
        for (const event of afterSteer1) yield* ingest(event);
        yield* ingest({
          type: "turn_item.updated",
          driver: ProviderDriverKind.make("antigravity"),
          turnItem: makePersistedSteerItem(secondSteerId, "Double check the order of replies."),
        });
        for (const event of afterSteer2) yield* ingest(event);

        const snapshot = yield* projectionStore.getThreadSnapshot(threadId);
        const items = [...snapshot.projection.turnItems].sort(
          (left, right) => left.ordinal - right.ordinal,
        );
        const initialItem = items.find(
          (item) => item.type === "assistant_message" && item.text === initialAnswer,
        );
        const steer1Item = items.find(
          (item) => item.type === "user_message" && item.messageId === firstSteerId,
        );
        const steer1ThoughtItem = items.find(
          (item) => item.type === "reasoning" && item.text === firstSteerThought,
        );
        const steer1AnswerItem = items.find(
          (item) => item.type === "assistant_message" && item.text === firstSteerAnswer,
        );
        const steer2Item = items.find(
          (item) => item.type === "user_message" && item.messageId === secondSteerId,
        );
        const steer2ThoughtItem = items.find(
          (item) => item.type === "reasoning" && item.text === secondSteerThought,
        );
        const steer2AnswerItem = items.find(
          (item) => item.type === "assistant_message" && item.text === secondSteerAnswer,
        );

        assert.isDefined(initialItem);
        assert.isDefined(steer1Item);
        assert.isDefined(steer1ThoughtItem);
        assert.isDefined(steer1AnswerItem);
        assert.isDefined(steer2Item);
        assert.isDefined(steer2ThoughtItem);
        assert.isDefined(steer2AnswerItem);

        assert.equal(
          initialItem?.type === "assistant_message" && initialItem.phase,
          "final_answer",
        );
        assert.equal(
          steer1AnswerItem?.type === "assistant_message" && steer1AnswerItem.phase,
          "final_answer",
        );
        assert.equal(
          steer2AnswerItem?.type === "assistant_message" && steer2AnswerItem.phase,
          "final_answer",
        );
        assert.isBelow(initialItem!.ordinal, steer1Item!.ordinal);
        assert.isBelow(steer1Item!.ordinal, steer1ThoughtItem!.ordinal);
        assert.isBelow(steer1ThoughtItem!.ordinal, steer1AnswerItem!.ordinal);
        assert.isBelow(steer1AnswerItem!.ordinal, steer2Item!.ordinal);
        assert.isBelow(steer2Item!.ordinal, steer2ThoughtItem!.ordinal);
        assert.isBelow(steer2ThoughtItem!.ordinal, steer2AnswerItem!.ordinal);
      }).pipe(Effect.provide(layerIngest)),
  );
});
describe("Antigravity background recovery", () => {
  const writePlannerStep = (
    databasePath: string,
    index: number,
    options?: { readonly status?: number; readonly withToolCall?: boolean },
  ) => {
    const varint = (value: number) => {
      const bytes: number[] = [];
      let remaining = value;
      do {
        let byte = remaining & 0x7f;
        remaining >>>= 7;
        if (remaining > 0) byte |= 0x80;
        bytes.push(byte);
      } while (remaining > 0);
      return Buffer.from(bytes);
    };
    const protoField = (field: number, body: Uint8Array) =>
      Buffer.concat([varint((field << 3) | 2), varint(body.length), body]);
    const body =
      options?.withToolCall === true
        ? Buffer.concat([
            protoField(1, Buffer.from("Running tool.")),
            protoField(7, protoField(1, Buffer.from("call_1"))),
          ])
        : protoField(1, Buffer.from("Recovered reply."));
    const database = new NodeSqlite.DatabaseSync(databasePath);
    try {
      database.exec(
        "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, step_payload BLOB)",
      );
      database
        .prepare("INSERT INTO steps VALUES (?, ?, ?, ?, ?)")
        .run(index, 15, options?.status ?? 3, 0, protoField(20, body));
    } finally {
      database.close();
    }
  };

  it.effect(
    "fails a stale hung command and recycles the runtime instead of detaching it when reply ends past postSettleCommandHold",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agy-stale-cmd-" });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");

        const { session, command, usage, send, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand(
            { WaitMsBeforeAsync: 10000 },
            undefined,
            { agentVersion: "1.5.29", holdsFirstPrompt: true },
            { profileDirectory: profile, skipInitialUsage: true },
          );

        yield* startTurn(1, false);
        const started = yield* until(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === command.toolCallId,
        );
        assert.isDefined(started.at(-1));

        // Unrelated steps keep the turn active for 35 minutes while `command` stays completely silent.
        for (const step of [1, 2, 3]) {
          yield* TestClock.adjust("10 minutes");
          yield* send({
            sessionUpdate: "tool_call",
            toolCallId: `call_other_${step}`,
            kind: "execute",
            title: `echo step ${step}`,
            status: "completed",
            rawInput: { CommandLine: `echo step ${step}` },
          });
        }
        yield* TestClock.adjust("5 minutes");
        yield* send({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "All follow-up checks finished." },
        });
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");

        const settled = yield* throughTerminal;
        const terminal = settled.at(-1);
        assert.equal(terminal?.type === "turn.terminal" && terminal.status, "completed");
        const commandAtEnd = settled.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === command.toolCallId,
        );
        assert.equal(
          commandAtEnd?.type === "turn_item.updated" && commandAtEnd.turnItem.status,
          "failed",
          "a command silent longer than postSettleCommandHold must be terminalized instead of detached",
        );
        const threadAtEnd = settled.findLast((event) => event.type === "provider_thread.updated");
        assert.deepEqual(
          threadAtEnd?.type === "provider_thread.updated"
            ? (threadAtEnd.providerThread.pendingBackgroundTasks ?? [])
            : undefined,
          [],
        );
        assert.isFalse(
          yield* session.hasPendingBackgroundWork!,
          "recycling the wedged runtime must clear pending background work",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "expires a detached awaited background command after postSettleCommandHold silence and recycles the runtime",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-detach-expire-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");

        const { session, command, usage, send, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand(
            { WaitMsBeforeAsync: 10000 },
            undefined,
            { agentVersion: "1.5.29", holdsFirstPrompt: true },
            { profileDirectory: profile, skipInitialUsage: true },
          );

        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        const turn1Events = yield* throughTerminal;
        const turn1Thread = turn1Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn1Thread?.type === "provider_thread.updated"
            ? turn1Thread.providerThread.pendingBackgroundTasks
            : undefined,
          [
            {
              taskId: command.toolCallId,
              kind: "command",
              description: command.title,
              awaited: true,
            },
          ],
        );
        assert.isTrue(yield* session.hasPendingBackgroundWork!);

        // Progress output at +10 minutes resets the command's quiet timer so it stays alive at +35 minutes.
        yield* TestClock.adjust("10 minutes");
        yield* send({
          sessionUpdate: "tool_call_update",
          ...command,
          status: "in_progress",
          rawOutput: { output: "progress 50%" },
        });
        yield* until(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === command.toolCallId &&
            event.turnItem.status === "running",
        );
        yield* TestClock.adjust("25 minutes");
        assert.isTrue(
          yield* session.hasPendingBackgroundWork!,
          "progress output must extend the detached command hold timeout",
        );

        // Once 30 minutes pass with no further progress, the detached command expires and clears waiting state.
        yield* TestClock.adjust("5 minutes");
        const expiredEvents = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        const expiredCommand = expiredEvents.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === command.toolCallId,
        );
        assert.equal(
          expiredCommand?.type === "turn_item.updated" && expiredCommand.turnItem.status,
          "failed",
        );
        assert.isFalse(
          yield* session.hasPendingBackgroundWork!,
          "expiring the sole detached command must recycle the wedged runtime",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  // Guard: do not detach a running command when the native log still records pending tool calls.
  it.effect("keeps an open prompt running when PLANNER_RESPONSE still has pending tool calls", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agy-toolcall-" });
      const conversations = path.join(profile, "antigravity-acp", "conversations");
      yield* fileSystem.makeDirectory(conversations, { recursive: true });
      const databasePath = path.join(conversations, "mock-session-1.db");

      const { events, send, usage, startTurn, until } = yield* openSessionWithRunningCommand(
        { WaitMsBeforeAsync: 10000 },
        undefined,
        { agentVersion: "1.5.29", holdsFirstPrompt: true },
        { profileDirectory: profile, skipInitialUsage: true },
      );
      yield* startTurn(1, false);
      yield* until(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
      );
      writePlannerStep(databasePath, 0, {
        status: 3,
        withToolCall: true,
      });
      yield* send(usage);
      yield* TestClock.adjust("2 minutes");
      const later = yield* Queue.clear(events);
      assert.isFalse(later.some((event) => event.type === "turn.terminal"));
    }).pipe(Effect.provide(layerSession)),
  );

  // regression: #47620 Stop on an unsettled prompt must recycle the desynchronized agy process.
  it.effect(
    "keeps providerThread.pendingBackgroundTasks lit when agy finishes a turn with a live root background command and clears once it finishes, stops, or terminates",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-root-bg-cmd-",
        });
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        const writeTranscript = (steps: ReadonlyArray<Record<string, unknown>>) =>
          fileSystem
            .makeDirectory(path.dirname(transcriptPath), { recursive: true })
            .pipe(
              Effect.andThen(
                fileSystem.writeFileString(
                  transcriptPath,
                  `${steps.map((step) => JSON.stringify(step)).join("\n")}\n`,
                ),
              ),
            );

        const gradleTaskId = "mock-session-1/task-747";
        const { session, liveBackgroundTaskPolls, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand({}, undefined, undefined, {
            profileDirectory: profile,
            initialToolCalls: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "call_gradle_ack",
                kind: "other",
                title: "Run command",
                status: "completed",
                rawInput: { CommandLine: "android-gradle :app:testDebugUnitTest" },
              },
            ],
          });

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const runningSteps = [
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: startedStepAt,
            status: "DONE",
            tool_calls: [
              {
                name: "run_command",
                args: { CommandLine: "android-gradle :app:testDebugUnitTest" },
              },
            ],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: startedStepAt,
            content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${gradleTaskId}\nTask Description: android-gradle :app:testDebugUnitTest`,
          },
        ];
        yield* writeTranscript(runningSteps);

        yield* startTurn(1, false);
        const turn1Events = yield* throughTerminal;
        const turn1Terminal = turn1Events.at(-1);
        assert.equal(turn1Terminal?.type === "turn.terminal" && turn1Terminal.status, "completed");
        const turn1Thread = turn1Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn1Thread?.type === "provider_thread.updated"
            ? turn1Thread.providerThread.pendingBackgroundTasks
            : undefined,
          [
            {
              taskId: gradleTaskId,
              kind: "command",
              description: "android-gradle :app:testDebugUnitTest",
              awaited: true,
            },
          ],
        );
        assert.isTrue(
          yield* session.hasPendingBackgroundWork!,
          "live background command must keep the session protected while waiting",
        );

        // A trailing high-priority finish SYSTEM_MESSAGE implies a pending continuation reply:
        // the 5s poll must hold pendingBackgroundTasks rather than clearing early before wake.
        yield* writeTranscript([
          ...runningSteps,
          {
            step_index: 3,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `[Message] timestamp=${startedStepAt} sender=${gradleTaskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${gradleTaskId}" finished with result:\nCommand exited with code 0.`,
          },
        ]);
        yield* TestClock.adjust("5 seconds");
        yield* Queue.take(liveBackgroundTaskPolls);
        assert.isTrue(
          yield* session.hasPendingBackgroundWork!,
          "pending wake reply must hold background work until continuation takes over or grace elapses",
        );

        // Once the wake has been answered (or after a non-waking finish), the watcher clears cleanly.
        yield* writeTranscript([
          ...runningSteps,
          {
            step_index: 3,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `[Message] timestamp=${startedStepAt} sender=${gradleTaskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${gradleTaskId}" finished with result:\nCommand exited with code 0.`,
          },
          {
            step_index: 4,
            type: "PLANNER_RESPONSE",
            created_at: startedStepAt,
            status: "DONE",
            content: "Build succeeded.",
          },
        ]);
        yield* TestClock.adjust("5 seconds");
        const clearedEvents = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isDefined(clearedEvents.at(-1));
        assert.isFalse(
          yield* session.hasPendingBackgroundWork!,
          "clearing the finished background command must not leave zombie background work",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "clears live root background command pendingBackgroundTasks on explicit Stop or ACP termination without leaving zombie lights",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-root-bg-stop-",
        });
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        const writeTranscript = (steps: ReadonlyArray<Record<string, unknown>>) =>
          fileSystem
            .makeDirectory(path.dirname(transcriptPath), { recursive: true })
            .pipe(
              Effect.andThen(
                fileSystem.writeFileString(
                  transcriptPath,
                  `${steps.map((step) => JSON.stringify(step)).join("\n")}\n`,
                ),
              ),
            );

        const taskId = "mock-session-1/task-901";
        const { session, providerThread, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand({}, undefined, undefined, {
            profileDirectory: profile,
            initialToolCalls: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "call_gradle_stop",
                kind: "other",
                title: "Run command",
                status: "completed",
                rawInput: { CommandLine: "android-gradle :app:assembleDebug" },
              },
            ],
          });

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        yield* writeTranscript([
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: startedStepAt,
            status: "DONE",
            tool_calls: [
              { name: "run_command", args: { CommandLine: "android-gradle :app:assembleDebug" } },
            ],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: startedStepAt,
            content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${taskId}\nTask Description: android-gradle :app:assembleDebug`,
          },
        ]);

        yield* startTurn(1, false);
        const settledEvents = yield* throughTerminal;
        const settledThread = settledEvents.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.lengthOf(
          settledThread?.type === "provider_thread.updated"
            ? (settledThread.providerThread.pendingBackgroundTasks ?? [])
            : [],
          1,
        );
        assert.isTrue(yield* session.hasPendingBackgroundWork!);

        // User clicks Stop while no turn is active: pendingBackgroundTasks must be cleared immediately.
        yield* session.interruptTurn({
          providerThread,
          providerTurnId: ProviderTurnId.make("provider-turn-stopped-bg"),
          requestRuntimeRestart: true,
        });
        const clearedEvents = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isDefined(clearedEvents.at(-1));
        assert.isFalse(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "clears live root background command pendingBackgroundTasks when ACP transport terminates unexpectedly and deduplicates detached commands",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-root-bg-crash-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const { session, command, usage, send, startTurn, until, throughTerminal, runtimeDies } =
          yield* openSessionWithRunningCommand(
            { WaitMsBeforeAsync: 10000 },
            undefined,
            { agentVersion: "1.5.29", holdsFirstPrompt: true },
            { profileDirectory: profile, skipInitialUsage: true },
          );

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const duplicateTaskId = "mock-session-1/task-501";
        const extraTaskId = "mock-session-1/task-502";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [
                { name: "run_command", args: { CommandLine: command.title } },
                { name: "schedule", args: { DurationSeconds: 120 } },
              ],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${duplicateTaskId}\nTask Description: ${command.title}`,
            },
            {
              step_index: 3,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${extraTaskId}\nTask Description: Timer: 120s`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        const turn1Events = yield* throughTerminal;
        const turn1Thread = turn1Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn1Thread?.type === "provider_thread.updated"
            ? turn1Thread.providerThread.pendingBackgroundTasks
            : undefined,
          [
            {
              taskId: command.toolCallId,
              kind: "command",
              description: command.title,
              awaited: true,
            },
            {
              taskId: extraTaskId,
              kind: "background_task",
              description: "Timer: 120s",
              awaited: true,
            },
          ],
          "detached ACP command and native transcript command with the same command must deduplicate while preserving distinct tasks",
        );
        assert.isTrue(yield* session.hasPendingBackgroundWork!);

        // Unexpected ACP process exit must clear every pending background task immediately.
        yield* runtimeDies;
        const clearedEvents = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isDefined(clearedEvents.at(-1));
        assert.isFalse(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "does not resurrect a deduplicated native command when the detached ACP command expires and recycles the wedged runtime",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-dedup-expiry-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const { session, command, usage, send, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand(
            { WaitMsBeforeAsync: 10000 },
            undefined,
            { agentVersion: "1.5.29", holdsFirstPrompt: true },
            { profileDirectory: profile, skipInitialUsage: true },
          );

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const nativeTaskId = "mock-session-1/task-601";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: command.title } }],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${nativeTaskId}\nTask Description: ${command.title}`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        const turn1Events = yield* throughTerminal;
        const turn1Thread = turn1Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn1Thread?.type === "provider_thread.updated"
            ? turn1Thread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [command.toolCallId],
        );

        // Advance to the exact 30-minute detached command hold deadline while transcript still shows RUNNING.
        yield* TestClock.adjust("1790 seconds");
        const clearedEvents = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isDefined(clearedEvents.at(-1));
        assert.isFalse(
          yield* session.hasPendingBackgroundWork!,
          "expiring the detached ACP command must retire its native twin and recycle the wedged prompt",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect("recycles a wedged silent prompt after a native-only background command expires", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-agy-native-wedged-",
      });
      const conversations = path.join(profile, "antigravity-acp", "conversations");
      yield* fileSystem.makeDirectory(conversations, { recursive: true });
      const databasePath = path.join(conversations, "mock-session-1.db");
      const transcriptPath = path.join(
        profile,
        "antigravity-acp",
        "brain",
        "mock-session-1",
        ".system_generated",
        "logs",
        "transcript.jsonl",
      );

      const { session, liveBackgroundTaskPolls, usage, send, startTurn, until, throughTerminal } =
        yield* openSessionWithRunningCommand(
          {},
          undefined,
          { agentVersion: "1.5.29", holdsFirstPrompt: true },
          {
            profileDirectory: profile,
            skipInitialUsage: true,
            initialToolCalls: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "call_native_only",
                kind: "other",
                title: "Run command",
                status: "completed",
                rawInput: { CommandLine: "android-gradle :app:compileDebugKotlin" },
              },
            ],
          },
        );

      const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
      const nativeTaskId = "mock-session-1/task-701";
      yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
      yield* fileSystem.writeFileString(
        transcriptPath,
        `${[
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: startedStepAt,
            status: "DONE",
            tool_calls: [
              {
                name: "run_command",
                args: { CommandLine: "android-gradle :app:compileDebugKotlin" },
              },
            ],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: startedStepAt,
            content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${nativeTaskId}\nTask Description: android-gradle :app:compileDebugKotlin`,
          },
        ]
          .map((step) => JSON.stringify(step))
          .join("\n")}\n`,
      );

      yield* startTurn(1, false);
      yield* until(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
      );
      writePlannerStep(databasePath, 0, { status: 3 });
      yield* send(usage);
      yield* TestClock.adjust("10 seconds");
      const turn1Events = yield* throughTerminal;
      const turn1Thread = turn1Events.findLast((event) => event.type === "provider_thread.updated");
      assert.deepEqual(
        turn1Thread?.type === "provider_thread.updated"
          ? turn1Thread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
          : undefined,
        [nativeTaskId],
      );
      assert.isTrue(yield* session.hasPendingBackgroundWork!);

      // Advance past the 30-minute hold limit, then run one clean 5s poll (not overshooting
      // the 5s read timeout in TestClock) so the watcher confirms 0 active tasks and recycles.
      yield* TestClock.adjust("31 minutes");
      const clearedEvents = yield* until(
        (event) =>
          event.type === "provider_thread.updated" &&
          (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
      );
      assert.isDefined(clearedEvents.at(-1));
      yield* Queue.clear(liveBackgroundTaskPolls);
      yield* TestClock.adjust("5 seconds");
      yield* Queue.take(liveBackgroundTaskPolls);
      assert.isFalse(
        yield* session.hasPendingBackgroundWork!,
        "wedged prompt held only by a native background task must recycle once the task expires",
      );
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "respects t3_background_wait(waiting=false) even when the native transcript still lists the command running",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-unawaited-native-",
        });
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const {
          session,
          providerThread,
          command,
          startTurn,
          throughPromptSettled,
          throughTerminal,
        } = yield* openSessionWithRunningCommand(
          { WaitMsBeforeAsync: 10000 },
          undefined,
          undefined,
          { profileDirectory: profile },
        );

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const nativeTaskId = "mock-session-1/task-2";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: command.title } }],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${nativeTaskId}\nTask Description: ${command.title}`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* throughPromptSettled;
        const released = yield* session.awaitBackgroundTasks!({
          providerThread,
          taskIds: [nativeTaskId],
          awaited: false,
        });
        assert.deepEqual(released.matched, [nativeTaskId]);

        yield* TestClock.adjust("5 seconds");
        const settledEvents = yield* throughTerminal;
        const settledThread = settledEvents.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          settledThread?.type === "provider_thread.updated"
            ? (settledThread.providerThread.pendingBackgroundTasks ?? [])
            : undefined,
          [],
          "explicit waiting=false must not be re-lit by native transcript scanning on finalize",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "retains active native background command across transient inbox read failures and does not resurrect it after expiry in later turns",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-transient-expiry-",
        });
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        const partialInboxPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "messages",
          "partial.json",
        );

        const {
          session,
          liveBackgroundTaskPolls,
          releaseSteer,
          startTurn,
          until,
          throughTerminal,
        } = yield* openSessionWithRunningCommand({}, undefined, undefined, {
          profileDirectory: profile,
          initialToolCalls: [
            {
              sessionUpdate: "tool_call",
              toolCallId: "call_gradle_transient",
              kind: "other",
              title: "Run command",
              status: "completed",
              rawInput: { CommandLine: "android-gradle :app:test" },
            },
          ],
        });

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const nativeTaskId = "mock-session-1/task-808";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [
                { name: "run_command", args: { CommandLine: "android-gradle :app:test" } },
              ],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${nativeTaskId}\nTask Description: android-gradle :app:test`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* throughTerminal;
        assert.isTrue(yield* session.hasPendingBackgroundWork!);

        // Corrupt inbox file simulates a partial write during the 5s watcher poll: light must stay on.
        yield* fileSystem.makeDirectory(path.dirname(partialInboxPath), { recursive: true });
        yield* fileSystem.writeFileString(partialInboxPath, '{"id":"partial"');
        yield* TestClock.adjust("5 seconds");
        yield* Queue.take(liveBackgroundTaskPolls);
        assert.isTrue(
          yield* session.hasPendingBackgroundWork!,
          "transient inbox parse failure must not extinguish active background task",
        );
        yield* fileSystem.remove(partialInboxPath);

        // Once 30 minutes elapse, the native task expires and clears.
        yield* TestClock.adjust("31 minutes");
        const clearedEvents = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isDefined(clearedEvents.at(-1));
        assert.isFalse(yield* session.hasPendingBackgroundWork!);

        // A subsequent turn completing in the same runtime must NOT resurrect the expired task.
        yield* releaseSteer;
        yield* startTurn(2, false);
        const turn2Events = yield* throughTerminal;
        const turn2Thread = turn2Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn2Thread?.type === "provider_thread.updated"
            ? (turn2Thread.providerThread.pendingBackgroundTasks ?? [])
            : undefined,
          [],
          "an expired native task must stay tombstoned for the rest of the runtime",
        );
        assert.isFalse(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "clears pendingBackgroundTasks after wake grace if a finished native task's pending reply never starts a continuation",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-wake-grace-",
        });
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        const inboxPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "messages",
          "wake-done.json",
        );

        const { session, liveBackgroundTaskPolls, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand({}, undefined, undefined, {
            profileDirectory: profile,
            initialToolCalls: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "call_gradle_wake_grace",
                kind: "other",
                title: "Run command",
                status: "completed",
                rawInput: { CommandLine: "android-gradle :app:lintDebug" },
              },
            ],
          });

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const finishedAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 5 }));
        const taskId = "mock-session-1/task-912";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [
                { name: "run_command", args: { CommandLine: "android-gradle :app:lintDebug" } },
              ],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${taskId}\nTask Description: android-gradle :app:lintDebug`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* throughTerminal;
        assert.isTrue(yield* session.hasPendingBackgroundWork!);

        // High-priority unread finish message lands in inbox: task finished, wake pending.
        yield* fileSystem.makeDirectory(path.dirname(inboxPath), { recursive: true });
        yield* fileSystem.writeFileString(
          inboxPath,
          JSON.stringify({
            id: "wake-done",
            sender: taskId,
            priority: "MESSAGE_PRIORITY_HIGH",
            timestamp: finishedAt,
            content: `Task id "${taskId}" finished with result:\nCommand exited with code 0.`,
          }),
        );
        // 5s later: wake grace holds pendingBackgroundTasks so continuation can claim it cleanly.
        yield* TestClock.adjust("5 seconds");
        yield* Queue.take(liveBackgroundTaskPolls);
        assert.isTrue(yield* session.hasPendingBackgroundWork!);

        // After the 2-minute wake grace elapses with no continuation, clear so no zombie light remains.
        yield* TestClock.adjust("2 minutes");
        yield* Queue.take(liveBackgroundTaskPolls);
        yield* TestClock.adjust("5 seconds");
        const clearedEvents = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isDefined(clearedEvents.at(-1));
        assert.isFalse(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "does not falsely deduplicate distinct commands whose descriptions are prefixes of each other",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-distinct-cmd-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const { command, usage, send, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand(
            { CommandLine: "android-gradle test", WaitMsBeforeAsync: 10000 },
            undefined,
            { agentVersion: "1.5.29", holdsFirstPrompt: true },
            {
              profileDirectory: profile,
              skipInitialUsage: true,
            },
          );

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const distinctTaskId = "mock-session-1/task-909";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [
                { name: "run_command", args: { CommandLine: "android-gradle testDebugUnitTest" } },
              ],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${distinctTaskId}\nTask Description: android-gradle testDebugUnitTest`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        const turn1Events = yield* throughTerminal;
        const turn1Thread = turn1Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn1Thread?.type === "provider_thread.updated"
            ? turn1Thread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [command.toolCallId, distinctTaskId],
          "distinct commands with substring-overlapping names must both remain tracked",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "tombstones the matching native command when schedulePostSettleHoldExpiry settles a silent post-prompt command",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-postsettle-expiry-",
        });
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const { session, command, startTurn, throughPromptSettled, throughTerminal } =
          yield* openSessionWithRunningCommand({ WaitMsBeforeAsync: 10000 }, undefined, undefined, {
            profileDirectory: profile,
          });

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const nativeTaskId = "mock-session-1/task-920";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: command.title } }],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${nativeTaskId}\nTask Description: ${command.title}`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* throughPromptSettled;
        yield* TestClock.adjust("31 minutes");
        const settledEvents = yield* throughTerminal;
        const settledThread = settledEvents.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          settledThread?.type === "provider_thread.updated"
            ? (settledThread.providerThread.pendingBackgroundTasks ?? [])
            : undefined,
          [],
          "post-settle hold expiry must tombstone its native twin instead of relighting for 30 more minutes",
        );
        assert.isFalse(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "expires only the mapped native twin when two concurrent commands share the same description",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-same-desc-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const { session, command, usage, send, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand(
            { CommandLine: "android-gradle test", WaitMsBeforeAsync: 10000 },
            undefined,
            { agentVersion: "1.5.29", holdsFirstPrompt: true },
            { profileDirectory: profile, skipInitialUsage: true },
          );

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const firstNativeId = "mock-session-1/task-930";
        const secondNativeId = "mock-session-1/task-931";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: "android-gradle test" } }],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${firstNativeId}\nTask Description: android-gradle test`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        const turn1Events = yield* throughTerminal;
        const turn1Thread = turn1Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn1Thread?.type === "provider_thread.updated"
            ? turn1Thread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [command.toolCallId],
        );

        // A second independent command with the identical description starts 15 minutes later.
        yield* TestClock.adjust("15 minutes");
        const secondStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: "android-gradle test" } }],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${firstNativeId}\nTask Description: android-gradle test`,
            },
            {
              step_index: 3,
              type: "PLANNER_RESPONSE",
              created_at: secondStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: "android-gradle test" } }],
            },
            {
              step_index: 4,
              type: "GENERIC",
              status: "RUNNING",
              created_at: secondStepAt,
              content: `Created At: ${secondStepAt}\nTool is running as a background task with task id: ${secondNativeId}\nTask Description: android-gradle test`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        // Advance to the exact 30-minute hold deadline (avoid overshooting past the 5s read timeout
        // in TestClock while real FS reads are in flight): first command expires, second stays lit.
        yield* TestClock.adjust("890 seconds");
        const updatedEvents = yield* until((event) => event.type === "provider_thread.updated");
        const updatedThread = updatedEvents.at(-1);
        assert.deepEqual(
          updatedThread?.type === "provider_thread.updated"
            ? updatedThread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [secondNativeId],
        );
        assert.isTrue(
          yield* session.hasPendingBackgroundWork!,
          "second same-description command must stay active when the first expires",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "keeps a released native task unawaited across repeated watcher polls while a sibling task stays active",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-dual-unawait-",
        });
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const {
          session,
          providerThread,
          liveBackgroundTaskPolls,
          startTurn,
          until,
          throughTerminal,
        } = yield* openSessionWithRunningCommand({}, undefined, undefined, {
          profileDirectory: profile,
          initialToolCalls: [
            {
              sessionUpdate: "tool_call",
              toolCallId: "call_dual_bg",
              kind: "other",
              title: "Run command",
              status: "completed",
              rawInput: { CommandLine: "android-gradle :app:assembleDebug" },
            },
          ],
        });

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const taskA = "mock-session-1/task-940";
        const taskB = "mock-session-1/task-941";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [
                { name: "run_command", args: { CommandLine: "android-gradle :app:assembleDebug" } },
                { name: "run_command", args: { CommandLine: "android-gradle :app:lintDebug" } },
              ],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${taskA}\nTask Description: android-gradle :app:assembleDebug`,
            },
            {
              step_index: 3,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${taskB}\nTask Description: android-gradle :app:lintDebug`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* throughTerminal;

        // Release taskA while taskB continues running.
        const released = yield* session.awaitBackgroundTasks!({
          providerThread,
          taskIds: [taskA],
          awaited: false,
        });
        assert.deepEqual(released.matched, [taskA]);
        const afterRelease = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.pendingBackgroundTasks?.length === 1 &&
            event.providerThread.pendingBackgroundTasks[0]?.taskId === taskB,
        );
        assert.isDefined(afterRelease.at(-1));

        // Run three consecutive 5s watcher polls: taskA must NEVER reappear while taskB runs.
        for (let tick = 0; tick < 3; tick += 1) {
          yield* TestClock.adjust("5 seconds");
          yield* Queue.take(liveBackgroundTaskPolls);
        }
        // Drain any emitted thread updates and confirm taskA did not resurrect.
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [
                { name: "run_command", args: { CommandLine: "android-gradle :app:assembleDebug" } },
                { name: "run_command", args: { CommandLine: "android-gradle :app:lintDebug" } },
              ],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${taskA}\nTask Description: android-gradle :app:assembleDebug`,
            },
            {
              step_index: 3,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${taskB}\nTask Description: android-gradle :app:lintDebug`,
            },
            {
              step_index: 4,
              type: "SYSTEM_MESSAGE",
              status: "DONE",
              content: `[Message] timestamp=${startedStepAt} sender=${taskB} priority=MESSAGE_PRIORITY_LOW content=Task id "${taskB}" finished with result:\nDone.`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );
        yield* TestClock.adjust("5 seconds");
        const cleared = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isFalse(
          cleared.some(
            (event) =>
              event.type === "provider_thread.updated" &&
              (event.providerThread.pendingBackgroundTasks ?? []).some((t) => t.taskId === taskA),
          ),
          "released taskA must never resurrect during watcher polls alongside sibling taskB",
        );
        assert.isTrue(
          yield* session.hasPendingBackgroundWork!,
          "running unawaited taskA must still protect the process from idle release while UI light is off",
        );

        // Once unawaited taskA itself finishes, the watcher clears process protection too.
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [
                { name: "run_command", args: { CommandLine: "android-gradle :app:assembleDebug" } },
                { name: "run_command", args: { CommandLine: "android-gradle :app:lintDebug" } },
              ],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${taskA}\nTask Description: android-gradle :app:assembleDebug`,
            },
            {
              step_index: 3,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${taskB}\nTask Description: android-gradle :app:lintDebug`,
            },
            {
              step_index: 4,
              type: "SYSTEM_MESSAGE",
              status: "DONE",
              content: `[Message] timestamp=${startedStepAt} sender=${taskB} priority=MESSAGE_PRIORITY_LOW content=Task id "${taskB}" finished with result:\nDone.`,
            },
            {
              step_index: 5,
              type: "SYSTEM_MESSAGE",
              status: "DONE",
              content: `[Message] timestamp=${startedStepAt} sender=${taskA} priority=MESSAGE_PRIORITY_LOW content=Task id "${taskA}" finished with result:\nDone.`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );
        yield* Queue.clear(liveBackgroundTaskPolls);
        yield* TestClock.adjust("5 seconds");
        yield* Queue.take(liveBackgroundTaskPolls);
        assert.isFalse(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "recycles a wedged silent prompt after a follow-up turn settles with no remaining native tasks",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-continuation-recycle-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const {
          session,
          liveBackgroundTaskPolls,
          usage,
          send,
          releaseSteer,
          startTurn,
          until,
          throughTerminal,
        } = yield* openSessionWithRunningCommand(
          {},
          undefined,
          { agentVersion: "1.5.29", holdsFirstPrompt: true },
          {
            profileDirectory: profile,
            skipInitialUsage: true,
            initialToolCalls: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "call_native_cont",
                kind: "other",
                title: "Run command",
                status: "completed",
                rawInput: { CommandLine: "android-gradle :app:check" },
              },
            ],
          },
        );

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const nativeTaskId = "mock-session-1/task-950";
        const runningSteps = [
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: startedStepAt,
            status: "DONE",
            tool_calls: [
              { name: "run_command", args: { CommandLine: "android-gradle :app:check" } },
            ],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: startedStepAt,
            content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${nativeTaskId}\nTask Description: android-gradle :app:check`,
          },
        ];
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${runningSteps.map((step) => JSON.stringify(step)).join("\n")}\n`,
        );

        // Turn 1 retires as detached with the silent prompt still held in pendingWirePrompts.
        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        yield* throughTerminal;
        assert.isTrue(yield* session.hasPendingBackgroundWork!);

        // Native task finishes, and a continuation/follow-up turn runs and settles cleanly.
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            ...runningSteps,
            {
              step_index: 3,
              type: "SYSTEM_MESSAGE",
              status: "DONE",
              content: `[Message] timestamp=${startedStepAt} sender=${nativeTaskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${nativeTaskId}" finished with result:\nCommand exited with code 0.`,
            },
            {
              step_index: 4,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              content: "Checks passed.",
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );
        yield* releaseSteer;
        yield* startTurn(2, true);
        yield* throughTerminal;

        // Next 5s poll recycles the old wedged Turn 1 prompt even though Turn 2 left 0 live native tasks.
        yield* TestClock.adjust("5 seconds");
        yield* Queue.take(liveBackgroundTaskPolls);
        assert.isFalse(
          yield* session.hasPendingBackgroundWork!,
          "wedged prompt from Turn 1 must recycle after follow-up turn finishes with no remaining tasks",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "does not re-bind an already-mapped detached command to a later same-description native command after the original twin finishes",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-stable-binding-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const { session, command, usage, send, releaseSteer, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand(
            { CommandLine: "android-gradle test", WaitMsBeforeAsync: 10000 },
            undefined,
            { agentVersion: "1.5.29", holdsFirstPrompt: true },
            { profileDirectory: profile, skipInitialUsage: true },
          );

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const firstNativeId = "mock-session-1/task-960";
        const secondNativeId = "mock-session-1/task-961";
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: "android-gradle test" } }],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${firstNativeId}\nTask Description: android-gradle test`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        // Turn 1 binds `call_fetch` 1-to-1 to `firstNativeId`.
        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        yield* throughTerminal;

        // `firstNativeId` finishes while `call_fetch` never receives its ACP completion, and an
        // independent same-description command `secondNativeId` starts in Turn 2.
        yield* TestClock.adjust("10 minutes");
        const secondStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: startedStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: "android-gradle test" } }],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: startedStepAt,
              content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${firstNativeId}\nTask Description: android-gradle test`,
            },
            {
              step_index: 3,
              type: "SYSTEM_MESSAGE",
              status: "DONE",
              content: `[Message] timestamp=${secondStepAt} sender=${firstNativeId} priority=MESSAGE_PRIORITY_LOW content=Task id "${firstNativeId}" finished with result:\nDone.`,
            },
            {
              step_index: 4,
              type: "PLANNER_RESPONSE",
              created_at: secondStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: "android-gradle test" } }],
            },
            {
              step_index: 5,
              type: "GENERIC",
              status: "RUNNING",
              created_at: secondStepAt,
              content: `Created At: ${secondStepAt}\nTool is running as a background task with task id: ${secondNativeId}\nTask Description: android-gradle test`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        // Turn 2 completes: `call_fetch` must NOT steal `secondNativeId`; both remain distinct.
        yield* releaseSteer;
        yield* startTurn(2, false);
        const turn2Events = yield* throughTerminal;
        const turn2Thread = turn2Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn2Thread?.type === "provider_thread.updated"
            ? turn2Thread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [command.toolCallId, secondNativeId],
          "already-bound detached command must not re-bind to a newer same-description native command",
        );

        // When `call_fetch` expires at 30 minutes, `secondNativeId` MUST stay alive and tracked.
        yield* TestClock.adjust("1190 seconds");
        const updatedEvents = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.pendingBackgroundTasks?.length === 1,
        );
        const updatedThread = updatedEvents.at(-1);
        assert.deepEqual(
          updatedThread?.type === "provider_thread.updated"
            ? updatedThread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [secondNativeId],
        );
        assert.isTrue(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "does not recycle a wedged runtime while an explicitly unawaited native command is still running, and recycles once it finishes",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-unawaited-no-kill-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const {
          session,
          providerThread,
          liveBackgroundTaskPolls,
          usage,
          send,
          startTurn,
          until,
          throughTerminal,
        } = yield* openSessionWithRunningCommand(
          {},
          undefined,
          { agentVersion: "1.5.29", holdsFirstPrompt: true },
          {
            profileDirectory: profile,
            skipInitialUsage: true,
            initialToolCalls: [
              {
                sessionUpdate: "tool_call",
                toolCallId: "call_unawaited_native",
                kind: "other",
                title: "Run command",
                status: "completed",
                rawInput: { CommandLine: "android-gradle :app:assembleRelease" },
              },
            ],
          },
        );

        const startedStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const nativeTaskId = "mock-session-1/task-970";
        const runningSteps = [
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: startedStepAt,
            status: "DONE",
            tool_calls: [
              { name: "run_command", args: { CommandLine: "android-gradle :app:assembleRelease" } },
            ],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: startedStepAt,
            content: `Created At: ${startedStepAt}\nTool is running as a background task with task id: ${nativeTaskId}\nTask Description: android-gradle :app:assembleRelease`,
          },
        ];
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${runningSteps.map((step) => JSON.stringify(step)).join("\n")}\n`,
        );

        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        yield* throughTerminal;

        // Release waiting on the native task: UI light clears immediately, but runtime must stay alive!
        const released = yield* session.awaitBackgroundTasks!({
          providerThread,
          taskIds: [nativeTaskId],
          awaited: false,
        });
        assert.deepEqual(released.matched, [nativeTaskId]);
        const cleared = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks?.length ?? 0) === 0,
        );
        assert.isDefined(cleared.at(-1));

        // Across watcher polls while the unawaited command is still running, runtime is NOT recycled.
        yield* TestClock.adjust("5 seconds");
        yield* Queue.take(liveBackgroundTaskPolls);
        assert.isTrue(
          yield* session.hasPendingBackgroundWork!,
          "wedged prompt stays open (runtime not killed) while the unawaited native command still runs",
        );

        // Once the unawaited command finishes, the next poll recycles the wedged prompt cleanly.
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            ...runningSteps,
            {
              step_index: 3,
              type: "SYSTEM_MESSAGE",
              status: "DONE",
              content: `[Message] timestamp=${startedStepAt} sender=${nativeTaskId} priority=MESSAGE_PRIORITY_LOW content=Task id "${nativeTaskId}" finished with result:\nDone.`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );
        yield* TestClock.adjust("5 seconds");
        yield* Queue.take(liveBackgroundTaskPolls);
        assert.isFalse(
          yield* session.hasPendingBackgroundWork!,
          "once the unawaited native command exits, the wedged prompt must recycle cleanly",
        );
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "does not let a deferred unmapped expiry tombstone a newer same-description native command",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-deferred-expiry-bound-",
        });
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const { session, command, releaseSteer, startTurn, throughPromptSettled, throughTerminal } =
          yield* openSessionWithRunningCommand({ WaitMsBeforeAsync: 10000 }, undefined, undefined, {
            profileDirectory: profile,
          });

        // Make transcript temporarily corrupted at the moment post-settle hold expires, so the
        // expired command is queued into `pendingUnmappedExpiredCommands`.
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(transcriptPath, '{"step_index":1,"type":"PLANNER');

        yield* startTurn(1, false);
        yield* throughPromptSettled;
        yield* TestClock.adjust("30 minutes");
        yield* throughTerminal;

        // Later, a brand-new turn launches a fresh command with the identical description.
        const freshStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 10 }));
        const freshNativeTaskId = "mock-session-1/task-995";
        yield* fileSystem.writeFileString(
          transcriptPath,
          `${[
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              created_at: freshStepAt,
              status: "DONE",
              tool_calls: [{ name: "run_command", args: { CommandLine: command.title } }],
            },
            {
              step_index: 2,
              type: "GENERIC",
              status: "RUNNING",
              created_at: freshStepAt,
              content: `Created At: ${freshStepAt}\nTool is running as a background task with task id: ${freshNativeTaskId}\nTask Description: ${command.title}`,
            },
          ]
            .map((step) => JSON.stringify(step))
            .join("\n")}\n`,
        );

        yield* releaseSteer;
        yield* startTurn(2, false);
        const turn2Events = yield* throughTerminal;
        const turn2Thread = turn2Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn2Thread?.type === "provider_thread.updated"
            ? turn2Thread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [freshNativeTaskId],
          "deferred expiry from Turn 1 must not tombstone a brand-new same-description command in Turn 2",
        );
        assert.isTrue(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "does not form new description pairings from a fallback snapshot when re-awaiting an older detached command during an unreadable log",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-fallback-no-pair-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );

        const {
          session,
          providerThread,
          command,
          usage,
          send,
          releaseSteer,
          startTurn,
          until,
          throughTerminal,
        } = yield* openSessionWithRunningCommand(
          { CommandLine: "android-gradle test", WaitMsBeforeAsync: 10000 },
          undefined,
          { agentVersion: "1.5.29", holdsFirstPrompt: true },
          { profileDirectory: profile, skipInitialUsage: true },
        );

        // Turn 1 detaches `call_fetch` with no native log yet (unmapped), then releases waiting.
        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("10 seconds");
        yield* throughTerminal;
        yield* session.awaitBackgroundTasks!({
          providerThread,
          taskIds: [command.toolCallId],
          awaited: false,
        });

        // 10 minutes later, Turn 2 launches a fresh native command with the same description.
        yield* TestClock.adjust("10 minutes");
        const freshStepAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 1 }));
        const freshNativeId = "mock-session-1/task-999";
        const freshTranscript = `${[
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: freshStepAt,
            status: "DONE",
            tool_calls: [{ name: "run_command", args: { CommandLine: "android-gradle test" } }],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: freshStepAt,
            content: `Created At: ${freshStepAt}\nTool is running as a background task with task id: ${freshNativeId}\nTask Description: android-gradle test`,
          },
        ]
          .map((step) => JSON.stringify(step))
          .join("\n")}\n`;
        yield* fileSystem.makeDirectory(path.dirname(transcriptPath), { recursive: true });
        yield* fileSystem.writeFileString(transcriptPath, freshTranscript);

        yield* releaseSteer;
        yield* startTurn(2, false);
        const turn2Events = yield* throughTerminal;
        const turn2Thread = turn2Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          turn2Thread?.type === "provider_thread.updated"
            ? turn2Thread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [freshNativeId],
        );

        // Corrupt transcript temporarily, then re-await the old detached command: must NOT pair
        // with `freshNativeId` from the timestamp-stripped fallback snapshot.
        yield* fileSystem.writeFileString(transcriptPath, '{"step_index":1,"type":"PLANNER');
        const reawaited = yield* session.awaitBackgroundTasks!({
          providerThread,
          taskIds: [command.toolCallId],
          awaited: true,
        });
        assert.deepEqual(reawaited.matched, [command.toolCallId]);
        const afterReawait = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.pendingBackgroundTasks?.length === 2,
        );
        const reawaitThread = afterReawait.at(-1);
        assert.deepEqual(
          reawaitThread?.type === "provider_thread.updated"
            ? reawaitThread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [command.toolCallId, freshNativeId],
        );

        // Restore clean transcript and let `call_fetch` expire at 30 minutes: `freshNativeId` stays lit.
        yield* fileSystem.writeFileString(transcriptPath, freshTranscript);
        yield* TestClock.adjust("1190 seconds");
        const afterExpiry = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.pendingBackgroundTasks?.length === 1,
        );
        const expiryThread = afterExpiry.at(-1);
        assert.deepEqual(
          expiryThread?.type === "provider_thread.updated"
            ? expiryThread.providerThread.pendingBackgroundTasks?.map((t) => t.taskId)
            : undefined,
          [freshNativeId],
          "expiring the re-awaited older command must leave the newer native command untouched",
        );
        assert.isTrue(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );
});
