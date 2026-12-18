import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
  RuntimeRequestId,
  ScheduledTaskId,
  type ServerProvider,
} from "@t3tools/contracts";

import { quotaBucketKey } from "@t3tools/shared/usageLimits";
import { modelCooldowns } from "./ModelCooldowns.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";

import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { RuntimeRecoveryStore, makeTaskRecoveryKey } from "./RuntimeRecoveryStore.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const driver = ProviderDriverKind.make("claudeAgent");

it.effect.each([
  "open",
  "load",
  "abandoned",
  "restored",
  "first",
  "partial",
  "background",
  "running-background",
  "external-write",
  "pending",
  "scheduled",
  "cancelled",
  "chain",
  "preflight",
  "delegated",
  "pinned",
  "disabled",
  "exhausted",
  "transient",
  "explicit",
  "no-reset",
  "auth",
  "validation",
  "short",
  "short-no-reset",
] as const)("routes a %s failure without adding a message", (phase) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("model-fallback-" + phase);
    const threadId = ThreadId.make("thread:" + phase);
    const source = { instanceId: ProviderInstanceId.make("source-" + phase), model: "primary" };
    const target = {
      instanceId: ProviderInstanceId.make("target-" + phase),
      model: "backup",
      options: [{ id: "effort", value: "high" }],
    };
    const middle = { instanceId: ProviderInstanceId.make("middle-" + phase), model: "middle" };
    const providers: ServerProvider[] = [source, middle, target].map(({ instanceId, model }) => ({
      instanceId,
      driver,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
    }));
    const turns: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
    let interruptDuringOpen: Effect.Effect<void> = Effect.void;
    let checkParent: Effect.Effect<void> = Effect.void;
    const adapter = ({
      instanceId,
      model,
    }: typeof source): ProviderAdapter.ProviderAdapterV2["Service"] => ({
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (session) =>
        Effect.gen(function* () {
          const primary = instanceId === source.instanceId;
          if (primary && phase === "abandoned") yield* interruptDuringOpen;
          if (primary && phase === "open")
            return yield* new ProviderAdapter.ProviderAdapterOpenSessionError({
              driver,
              providerSessionId: session.providerSessionId,
              cause: { status: 402, message: "Payment required" },
            });
          const now = yield* DateTime.now;
          const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
          return {
            instanceId,
            driver,
            providerSessionId: session.providerSessionId,
            providerSession: {
              id: session.providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd,
              model,
              capabilities: ClaudeProviderCapabilitiesV2,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: Stream.fromQueue(events),
            hasPendingBackgroundWorkForThread: () =>
              Effect.succeed(phase === "background" || phase === "running-background"),
            ensureThread: ({ threadId }) =>
              primary && phase === "load"
                ? Effect.fail(
                    new ProviderAdapter.ProviderAdapterEnsureThreadError({
                      driver,
                      threadId,
                      cause: { status: 402, message: "Insufficient balance" },
                    }),
                  )
                : Effect.succeed({
                    id: ProviderThreadId.make("native-" + instanceId),
                    driver,
                    providerInstanceId: instanceId,
                    providerSessionId: session.providerSessionId,
                    appThreadId: threadId,
                    ownerNodeId: null,
                    nativeThreadRef: {
                      driver,
                      nativeId: "native-" + instanceId,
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
            startTurn: (turn) =>
              Effect.gen(function* () {
                turns.push(turn);
                if (phase === "delegated" && instanceId === target.instanceId) yield* checkParent;
                if (phase === "chain" && instanceId === middle.instanceId)
                  return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                    driver,
                    threadId,
                    providerThreadId: turn.providerThread.id,
                    runId: turn.runId,
                    cause: { status: 402, message: "Insufficient balance" },
                  });

                const providerThreadId = turn.providerThread.id;
                const providerTurnId = ProviderTurnId.make("turn-" + turn.attemptId);
                if (
                  primary &&
                  phase !== "running-background" &&
                  phase !== "pending" &&
                  phase !== "cancelled" &&
                  phase !== "partial" &&
                  phase !== "exhausted" &&
                  phase !== "no-reset"
                )
                  return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                    driver,
                    threadId,
                    providerThreadId,
                    runId: turn.runId,
                    cause:
                      phase === "transient"
                        ? { status: 503, message: "Service unavailable" }
                        : phase === "auth"
                          ? { status: 401, message: "Unauthorized" }
                          : phase === "validation"
                            ? { status: 400, message: "Bad request" }
                            : phase === "short" || phase === "short-no-reset"
                              ? {
                                  status: 429,
                                  message: "Rate limit",
                                  resetAt:
                                    phase === "short"
                                      ? DateTime.formatIso(
                                          DateTime.add(yield* DateTime.now, { seconds: 1 }),
                                        )
                                      : null,
                                }
                              : { status: 402, message: "Insufficient balance" },
                  });
                yield* Queue.offer(events, {
                  type: "provider_turn.updated",
                  driver,
                  providerTurn: {
                    id: providerTurnId,
                    providerThreadId: turn.providerThread.id,
                    nodeId: turn.rootNodeId,
                    runAttemptId: turn.attemptId,
                    nativeTurnRef: null,
                    ordinal: turn.providerTurnOrdinal,
                    status: "running",
                    startedAt: now,
                    completedAt: null,
                  },
                });

                if (primary && phase === "partial")
                  yield* Queue.offer(events, {
                    type: "message.updated",
                    driver,
                    message: {
                      id: MessageId.make("partial-text"),
                      threadId,
                      runId: turn.runId,
                      nodeId: turn.rootNodeId,
                      role: "assistant",
                      text: "Edited the first file",
                      attachments: [],
                      streaming: false,
                      createdAt: now,
                      updatedAt: now,
                      createdBy: "agent",
                      creationSource: "web",
                    },
                  });
                if (primary && phase === "partial")
                  yield* Queue.offer(events, {
                    type: "turn_item.updated",
                    driver,
                    turnItem: {
                      id: TurnItemId.make("partial-answer"),
                      threadId,
                      runId: turn.runId,
                      nodeId: turn.rootNodeId,
                      providerThreadId,
                      providerTurnId,
                      nativeItemRef: null,
                      parentItemId: null,
                      ordinal: 2,
                      status: "completed",
                      title: "Progress",
                      startedAt: now,
                      completedAt: now,
                      updatedAt: now,
                      type: "assistant_message",
                      messageId: MessageId.make("partial-text"),
                      text: "Edited the first file",
                      streaming: false,
                    },
                  });
                if (phase === "delegated" && instanceId === middle.instanceId) return;
                const base = {
                  type: "turn.terminal" as const,
                  driver,
                  providerThreadId,
                  providerTurnId,
                  runOrdinal: turn.runOrdinal,
                  threadDisposition: "reusable" as const,
                };
                if (primary && phase === "pending") {
                  yield* Queue.offer(events, {
                    type: "runtime_request.updated",
                    driver,
                    threadId,
                    runtimeRequest: {
                      id: RuntimeRequestId.make("approval"),
                      nodeId: turn.rootNodeId,
                      providerTurnId,
                      nativeRequestRef: null,
                      kind: "permission",
                      status: "pending",
                      responseCapability: {
                        type: "live",
                        providerSessionId: session.providerSessionId,
                      },
                      createdAt: now,
                      resolvedAt: null,
                    },
                  });
                }
                if (primary && phase === "cancelled") {
                  yield* Queue.offer(events, { ...base, status: "cancelled", failure: null });
                  return;
                }
                yield* Queue.offer(
                  events,
                  primary
                    ? {
                        ...base,
                        failureItemOrdinal: 2,
                        status: "failed",
                        failure: {
                          class: "usage_limit",
                          code: "QUOTA_EXHAUSTED",
                          message: "Quota exhausted",
                          retryable: false,
                          resetAt: phase === "no-reset" ? null : "2099-01-01T00:00:00.000Z",
                        },
                      }
                    : { ...base, status: "completed", failure: null },
                );
              }),
            steerTurn: () => Effect.die("unused"),
            interruptTurn: () => Effect.void,
            respondToRuntimeRequest: () => Effect.die("unused"),
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          };
        }),
    });
    const layer = ProviderReplayHarness.layerWithRegistry(
      { name: "fallback-" + phase },
      ProviderAdapterRegistry.layerFromAdapters([
        adapter(source),
        adapter(middle),
        adapter(target),
      ]),
      {
        providers,
        runEffectWorker: false,
        settings: {
          providerInstances: Object.fromEntries(
            providers.map((p) => [p.instanceId, { driver, enabled: true, config: {} }]),
          ),
          fallbackModelSelections:
            phase === "exhausted" || phase === "no-reset"
              ? []
              : phase === "chain"
                ? [middle, source, target]
                : [target],
          fallbackOnExplicitSelection: phase === "restored",
          fallbackMidTurn: phase !== "disabled",
        },
      },
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const messageId = MessageId.make("original");
      const attachments = [
        {
          type: "image" as const,
          id: "test-image",
          name: "photo.png",
          mimeType: "image/png",
          sizeBytes: 24,
        },
      ];
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:fallback"),
        title: "Fallback",
        modelSelection: phase === "preflight" ? target : phase === "delegated" ? middle : source,
        ...(phase === "preflight"
          ? {
              initialFallback: {
                from: source,
                to: target,
                reason: "quota" as const,
                resetAt: null,
              },
            }
          : {}),
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
        ...(phase === "pinned" ? { allowFallback: false } : {}),
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send"),
        threadId,
        messageId,
        text: "Continue the task",
        attachments,
        modelSelectionExplicit: phase === "explicit" || phase === "restored",
        ...(phase === "restored" ? { allowFallback: false } : {}),
        ...(phase === "scheduled" ? { scheduledTaskId: ScheduledTaskId.make("schedule") } : {}),
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const initial = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      if (phase === "abandoned") {
        const key = quotaBucketKey(providers[0]!, source.model);
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        modelCooldowns.record(key, "billing", null, now - 300000);
        interruptDuringOpen = Effect.gen(function* () {
          assert.isFalse(modelCooldowns.claim(key, now).allowed);
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("interrupt-probe"),
            threadId,
            runId: initial.id,
          });
        }).pipe(Effect.orDie);
        yield* worker.drain();
        assert.isEmpty(turns);
        const next = modelCooldowns.claim(key, now);
        if (!next.allowed) return assert.fail("the interrupted start retained its probe");
        assert.isTrue(next.probe);
        next.finish(true, now);
        return;
      }
      if (phase === "delegated") {
        yield* worker.drain();
        const parent = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("delegate"),
          parentThreadId: threadId,
          parentRunId: parent.id,
          parentNodeId: parent.rootNodeId!,
          task: "Review changes",
          modelSelection: source,
          runtimeMode: "full-access",
          interactionMode: "default",
          completionWake: "always",
          createdBy: "agent",
          creationSource: "mcp",
        });
        const childId = (yield* orchestrator.getThreadProjection(threadId)).subagents[0]!
          .childThreadId!;
        let statusAtTakeover: string | undefined;
        checkParent = orchestrator.getThreadProjection(threadId).pipe(
          Effect.orDie,
          Effect.map((p) => {
            statusAtTakeover = p.subagents[0]?.status;
          }),
        );
        for (let i = 0; i < 6; i++) {
          yield* worker.drain();
          yield* TestClock.adjust("10 seconds");
        }
        const child = yield* orchestrator.getThreadProjection(childId);
        assert.equal(statusAtTakeover, "running");
        assert.equal(child.runs.length, 1);
        assert.deepEqual(
          child.attempts.map((a) => a.status),
          ["superseded", "completed"],
        );
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).subagents[0]?.status,
          "completed",
        );
        return;
      }
      if (phase === "external-write") {
        yield* (yield* RuntimeRecoveryStore).persistExternalWrites(
          makeTaskRecoveryKey(threadId, initial.id),
          [
            {
              itemId: "external",
              kind: "git_remote_write",
              summary: "push",
              state: "in_progress",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        );
      }
      for (let step = 0; step < 6; step++) {
        if (phase === "transient" || phase === "short" || phase === "short-no-reset")
          yield* TestClock.withLive(worker.drain());
        else yield* worker.drain();
        yield* TestClock.adjust("10 seconds");
      }
      const snapshot = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(snapshot.runs, 1);
      assert.equal(snapshot.runs[0]?.userMessageId, messageId);
      assert.lengthOf(
        snapshot.messages.filter((m) => m.role === "user"),
        1,
      );
      if (
        phase === "background" ||
        phase === "external-write" ||
        phase === "pending" ||
        phase === "scheduled" ||
        phase === "cancelled" ||
        phase === "running-background" ||
        phase === "pinned" ||
        phase === "disabled" ||
        phase === "exhausted" ||
        phase === "explicit" ||
        phase === "restored" ||
        phase === "auth" ||
        phase === "validation" ||
        phase === "short" ||
        phase === "short-no-reset" ||
        phase === "no-reset"
      ) {
        assert.lengthOf(snapshot.attempts, 1);
        assert.equal(snapshot.runs[0]?.status, phase === "cancelled" ? "cancelled" : "failed");
        assert.deepEqual(snapshot.thread.modelSelection, source);
        if (phase === "short" || phase === "short-no-reset") {
          assert.isAbove(turns.length, 1);
          const error = snapshot.turnItems.find((item) => item.type === "error");
          assert.equal(error?.failure.class, "provider_error");
          assert.isNull(error?.failure.resetAt);
        }
        if (phase === "restored" || phase === "explicit") {
          assert.deepEqual(
            turns.map((turn) => turn.modelSelection.model),
            ["primary"],
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("follow-up"),
            threadId,
            messageId: MessageId.make("follow-up"),
            text: "Continue",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          for (let i = 0; i < 4; i++) {
            yield* worker.drain();
            yield* TestClock.adjust("10 seconds");
          }
          const followUp = (yield* orchestrator.getThreadProjection(threadId)).runs[1];
          assert.equal(followUp?.status, "completed");
          assert.equal(followUp?.modelSelection.model, "backup");
        }
        if (phase === "no-reset")
          assert.isFalse(
            snapshot.turnItems.some(
              (item) => item.type === "error" && item.failure.class === "usage_limit",
            ),
          );
        if (phase === "exhausted")
          assert.isTrue(
            snapshot.turnItems.some(
              (item) =>
                item.type === "error" &&
                item.failure.class === "usage_limit" &&
                !!item.failure.resetAt,
            ),
          );
        return;
      }
      if (phase === "chain" || phase === "preflight") {
        assert.deepEqual(
          turns.map((t) => t.modelSelection.model),
          phase === "chain" ? ["primary", "middle", "backup"] : ["backup"],
        );
        assert.equal(snapshot.runs[0]?.status, "completed");
        assert.deepEqual(snapshot.thread.modelSelection, target);
        assert.lengthOf(
          snapshot.turnItems.filter(
            (item) => item.type === "system_notice" && item.automaticFallback,
          ),
          phase === "chain" ? 2 : 1,
        );
        return;
      }
      if (phase === "load")
        assert.deepEqual(
          turns.map((turn) => turn.modelSelection.model),
          ["backup"],
        );
      if (phase === "transient") assert.isAbove(turns.length, 2);
      assert.deepEqual(
        snapshot.attempts.map((a) => a.status),
        ["superseded", "completed"],
      );
      assert.equal(snapshot.runs[0]?.status, "completed");
      assert.deepEqual(snapshot.thread.modelSelection, target);
      assert.deepEqual(turns.at(-1)?.message.attachments, attachments);
      assert.equal(turns.at(-1)?.runId, snapshot.runs[0]?.id);
      assert.lengthOf(
        snapshot.turnItems.filter(
          (item) => item.type === "system_notice" && item.automaticFallback,
        ),
        1,
      );
      if (phase === "partial") {
        assert.lengthOf(snapshot.contextHandoffs, 1);
        assert.include(turns.at(-1)!.message.text, "Edited the first file");
        assert.include(turns.at(-1)!.message.text, "inspect the current workspace");
      } else assert.equal(turns.at(-1)?.message.text, "Continue the task");
    }).pipe(Effect.provide(layer));
  }),
);
