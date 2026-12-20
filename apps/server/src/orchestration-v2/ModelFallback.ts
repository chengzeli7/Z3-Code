import * as Option from "effect/Option";
import {
  CommandId,
  type AutomaticModelFallback,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
} from "@t3tools/contracts";
import { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import {
  fallbackModels,
  quotaBucketKey,
  resolveNewThreadModelSelection,
} from "@t3tools/shared/usageLimits";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { CheckpointServiceV2 } from "./CheckpointService.ts";
import { ContextHandoffServiceV2 } from "./ContextHandoffService.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { ExternalWriteLedger } from "./ExternalWriteLedger.ts";
import { fallbackReason, RuntimeModelCooldowns, type FallbackReason } from "./ModelCooldowns.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";
import {
  RuntimeRecoveryStore,
  makeTaskRecoveryKey,
  recoveryLineage,
} from "./RuntimeRecoveryStore.ts";
import { TurnItemPositionStoreV2 } from "./TurnItemPositionStore.ts";

export interface FallbackRequest {
  readonly failure: OrchestrationV2ProviderFailure;
  readonly hadProgress: boolean;
  readonly unsafe: boolean;
  readonly phase: "starting" | "running";
  readonly preflight?: FallbackReason;
}

export type FallbackOutcome = {
  readonly switched: boolean;
  readonly failure: OrchestrationV2ProviderFailure;
};

export const makeFallbackNotice = Effect.gen(function* () {
  const ids = yield* IdAllocatorV2;
  const positions = yield* TurnItemPositionStoreV2;
  return Effect.fn("ModelFallback.notice")(function* (
    run: OrchestrationV2Run,
    metadata: AutomaticModelFallback,
    now: DateTime.Utc,
  ) {
    const { id: runId, threadId, rootNodeId: nodeId, providerThreadId, providerInstanceId } = run;
    const { from, to, reason, attemptId } = metadata;
    const noticeId = ids.derive.runSignalTurnItem({
      runId,
      signal: `automatic-fallback:${attemptId}`,
    });
    return {
      id: yield* ids.allocate.event({ threadId }),
      type: "turn-item.updated",
      threadId,
      runId,
      providerInstanceId,
      occurredAt: now,
      ...(nodeId ? { nodeId } : {}),
      payload: {
        id: noticeId,
        threadId,
        runId,
        nodeId,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* positions.allocate({
          threadId,
          turnItemId: noticeId,
          runId,
          runOrdinal: run.ordinal,
        }),
        type: "system_notice",
        level: "info",
        status: "completed",
        title: "Model fallback",
        message: `Automatically switched from ${from.model} to ${to.model} (${reason}).`,
        automaticFallback: metadata,
        startedAt: now,
        updatedAt: now,
        completedAt: now,
      },
    } satisfies OrchestrationV2DomainEvent;
  });
});

export const makeModelFallback = Effect.gen(function* () {
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  const modelCooldowns = yield* RuntimeModelCooldowns;
  const adapters = yield* ProviderAdapterRegistryV2;
  const projections = yield* ProjectionStoreV2;
  const settingsService = yield* ServerSettingsService;
  const recovery = yield* RuntimeRecoveryStore;
  const ids = yield* IdAllocatorV2;
  const checkpoints = yield* CheckpointServiceV2;
  const handoffs = yield* ContextHandoffServiceV2;
  const sink = yield* EventSinkV2;
  const notice = yield* makeFallbackNotice;

  const switchAttempt = Effect.fn("ModelFallback.switchAttempt")(function* (
    run: OrchestrationV2Run,
    attempt: OrchestrationV2RunAttempt,
    source: OrchestrationV2ProviderThread,
    request: FallbackRequest,
  ) {
    const { threadId, id: runId, modelSelection: from } = run;
    const unchanged: FallbackOutcome = { switched: false, failure: request.failure };
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const reason =
      request.preflight ??
      fallbackReason(
        {
          driver: source.driver,
          failure: request.failure,
          threadDisposition: "broken",
          isScheduledRun: false,
          hadProgress: request.hadProgress,
          nowMs,
        },
        true,
      );
    if (!reason) return unchanged;
    const providers = Option.isSome(registry) ? yield* registry.value.getProviders : [];
    const provider = providers.find((entry) => entry.instanceId === from.instanceId);
    const resetAt =
      request.failure.resetAt && Date.parse(request.failure.resetAt) > nowMs
        ? request.failure.resetAt
        : null;
    // Without a catalog entry there is no verified quota bucket. A synthetic key
    // could suppress unrelated runs, including the parent of a failed delegation.
    if (!request.preflight && provider !== undefined)
      modelCooldowns.record(quotaBucketKey(provider, from.model), reason, resetAt, nowMs);
    const stopped: FallbackOutcome = {
      switched: false,
      failure:
        request.failure.class === "usage_limit"
          ? { ...request.failure, class: "provider_error", resetAt: null }
          : request.failure,
    };
    if (request.unsafe) return stopped;
    const projection = yield* projections.getTurnStartContext(threadId, runId);
    const { thread } = projection;
    const current = projection.runs.find((candidate) => candidate.id === runId);
    const root = projection.nodes.find((node) => node.id === current?.rootNodeId);
    const original = projection.messages.find((msg) => msg.id === run.userMessageId);
    const scope = projection.checkpointScopes.find((item) => item.id === root?.checkpointScopeId);
    if (
      !root ||
      !scope ||
      !original ||
      original.scheduledTaskId ||
      current?.activeAttemptId !== attempt.id ||
      current.status !== request.phase ||
      thread.deletedAt ||
      thread.handoff?.state === "departing" ||
      thread.handoff?.state === "departed" ||
      source.pendingBackgroundTasks?.length ||
      projection.providerThreads.some(
        (p) => p.id === source.id && p.pendingBackgroundTasks?.length,
      ) ||
      (yield* projections.hasRunInterruptRequest(threadId, runId))
    )
      return stopped;
    const { runtimeRequests, subagents } = yield* projections.getThreadRecords(threadId, [
      "runtimeRequests",
      "subagents",
    ]);
    if (
      runtimeRequests.some((r) => r.status === "pending") ||
      subagents.some(
        (s) =>
          s.runId === runId &&
          (s.status === "running" || s.status === "pending" || s.status === "waiting"),
      )
    )
      return stopped;
    const { recoveryRootRunId } = recoveryLineage(projection.runs, runId);
    const taskKey = makeTaskRecoveryKey(threadId, recoveryRootRunId);
    const budget = yield* recovery.getBudget(taskKey);
    if (new ExternalWriteLedger(budget.externalWrites).hasInProgressWrites()) return stopped;
    const settings = yield* settingsService.getSettings;
    const futureReset = [reason === "quota" ? resetAt : null, budget.fallbackResetAt]
      .filter((t): t is string => !!t && Date.parse(t) > nowMs)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    const exhausted: FallbackOutcome = futureReset
      ? {
          switched: false,
          failure: { ...request.failure, class: "usage_limit", resetAt: futureReset },
        }
      : stopped;
    if (
      (!request.preflight && !settings.fallbackMidTurn) ||
      thread.allowFallback === false ||
      run.allowFallback === false ||
      (run.modelSelectionExplicit && !settings.fallbackOnExplicitSelection) ||
      !fallbackModels(settings).length
    )
      return exhausted;
    const capable = new Set(yield* adapters.list());
    const { selection: to, fallback } = resolveNewThreadModelSelection({
      defaultSelection: from,
      providers,
      settings,
      projectId: thread.projectId,
      now: nowMs,
      excludeModelSelections: [from, ...(budget.failedModels ?? [])],
      cooldowns: modelCooldowns.snapshot(nowMs),
      capable: (entry) =>
        capable.has(entry.instanceId) &&
        (!entry.supportedRuntimeModes?.length ||
          entry.supportedRuntimeModes.includes(thread.runtimeMode)),
    });
    if (!to || !fallback) return exhausted;
    const target = providers.find((entry) => entry.instanceId === to.instanceId);
    if (!target) return stopped;
    const attemptOrdinal = attempt.attemptOrdinal + 1;
    const id = ids.derive.runAttempt({ runId, attemptOrdinal });
    const nodeId = ids.derive.rootNodeAttempt({ runId, attemptOrdinal });
    const providerInstanceId = to.instanceId;
    const providerThreadId = ids.derive.providerThread({
      driver: target.driver,
      nativeThreadId: `pending:${runId}:attempt:${attemptOrdinal}`,
    });
    const providerSessionId = yield* ids.allocate.providerSession({ threadId, providerInstanceId });
    const checkpoint = yield* checkpoints.prepareRootRunScope({
      threadId,
      runId,
      rootNodeId: nodeId,
      providerThreadId,
      cwd: scope.cwd,
      createdAt: now,
    });
    const hasProgress =
      request.hadProgress ||
      !!attempt.automaticFallback?.hadProgress ||
      budget.externalWrites.length > 0;
    const boundary = Math.max(1, contextBoundaryOrdinal(projection));
    const end = hasProgress ? run.ordinal : run.ordinal - 1;
    const historyRuns = projection.runs.filter(
      (r) => r.ordinal >= boundary && r.ordinal <= end && r.status !== "rolled_back",
    );
    const handoff = historyRuns.length
      ? yield* handoffs.prepareProviderHandoff({
          threadId,
          targetRunId: runId,
          transferId: null,
          fromProviderThreadIds: [source.id],
          toProviderThreadId: providerThreadId,
          fromProviderInstanceId: from.instanceId,
          toProviderInstanceId: providerInstanceId,
          coveredRunOrdinals: { from: boundary, to: end },
          strategy: "full_thread_summary",
          runs: historyRuns,
          items: (yield* projections.getThreadRecords(threadId, ["turnItems"], {
            turnItemRunIds: historyRuns.map((r) => r.id),
          })).turnItems.filter((item) => !(item.runId === runId && item.type === "user_message")),
          createdAt: now,
        })
      : null;
    const metadata: AutomaticModelFallback = {
      from,
      to,
      reason,
      resetAt,
      attemptId: id,
      hadProgress: hasProgress,
    };
    const providerThread: OrchestrationV2ProviderThread = {
      id: providerThreadId,
      driver: target.driver,
      providerInstanceId,
      providerSessionId,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "not_loaded",
      firstRunOrdinal: run.ordinal,
      lastRunOrdinal: run.ordinal,
      handoffIds: handoff ? [handoff.id] : [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    };
    const eventId = ids.allocate.event({ threadId });
    const base = { threadId, runId, nodeId, providerInstanceId, occurredAt: now };
    const prior = { ...base, nodeId: root.id, providerInstanceId: from.instanceId };
    const events: OrchestrationV2DomainEvent[] = [
      {
        ...prior,
        id: yield* eventId,
        type: "run-attempt.updated",
        payload: { ...attempt, status: "superseded", completedAt: now },
      },
      {
        ...prior,
        id: yield* eventId,
        type: "node.updated",
        payload: { ...root, status: "interrupted", completedAt: now },
      },
    ];
    for (const turn of projection.providerTurns.filter(
      (t) => t.runAttemptId === attempt.id && !t.completedAt,
    )) {
      events.push({
        ...prior,
        id: yield* eventId,
        type: "provider-turn.updated",
        payload: { ...turn, status: "failed", completedAt: now },
      });
    }
    if (handoff)
      events.push({
        ...base,
        id: yield* eventId,
        type: "context-handoff.updated",
        payload: handoff,
      });

    events.push(
      {
        ...base,
        id: yield* eventId,
        type:
          from.instanceId === providerInstanceId
            ? "thread.model-selection-updated"
            : "thread.provider-switched",
        payload: {
          ...thread,
          modelSelection: to,
          providerInstanceId,
          activeProviderThreadId: providerThreadId,
          updatedAt: now,
        },
      },
      {
        ...base,
        id: yield* eventId,
        type: "provider-thread.updated",
        driver: target.driver,
        payload: providerThread,
      },
      {
        ...base,
        id: yield* eventId,
        type: "run.updated",
        payload: {
          ...current,
          modelSelection: to,
          providerInstanceId,
          providerThreadId,
          activeAttemptId: id,
          rootNodeId: nodeId,
          status: "starting",
          contextHandoffId: handoff?.id ?? null,
        },
      },
      {
        ...base,
        id: yield* eventId,
        type: "run-attempt.created",
        payload: {
          id,
          runId,
          attemptOrdinal,
          rootNodeId: nodeId,
          providerInstanceId,
          providerThreadId,
          providerTurnId: null,
          reason: "provider_recovery",
          status: "pending",
          startedAt: null,
          completedAt: null,
          automaticFallback: metadata,
        },
      },
      {
        ...base,
        id: yield* eventId,
        type: "node.updated",
        payload: {
          ...root,
          id: nodeId,
          rootNodeId: nodeId,
          providerThreadId,
          providerTurnId: null,
          checkpointScopeId: checkpoint.id,
          status: "pending",
          startedAt: null,
          completedAt: null,
        },
      },
      { ...base, id: yield* eventId, type: "checkpoint-scope.created", payload: checkpoint },
      yield* notice(
        { ...current, rootNodeId: nodeId, providerThreadId, providerInstanceId },
        metadata,
        now,
      ),
    );
    const reserve = recovery
      .tryReserveExternalRecovery({
        taskKey,
        kind: "model_fallback",
        progressFingerprint: `fallback:${from.instanceId}:${from.model}`,
        failedModel: { instanceId: from.instanceId, model: from.model },
        ...(futureReset ? { fallbackResetAt: futureReset } : {}),
        externalWrites: budget.externalWrites,
        countsAsAutoContinuation: false,
      })
      .pipe(Effect.map((result) => result.allowed));
    const commandId = CommandId.make(`command:model-fallback:${id}`);
    const result = yield* sink.writeIfRunCurrent({
      threadId,
      runId,
      activeAttemptId: attempt.id,
      expectedStatus: request.phase,
      modelFallback: { providerThreadId: source.id, runOrdinal: run.ordinal, reserve },
      unlessInterruptRequested: {
        requestId: ids.derive.runSignalTurnItem({ runId, signal: "interrupt-request" }),
        resultId: ids.derive.runSignalTurnItem({ runId, signal: "interrupt-result" }),
      },
      events,
      effects: [
        {
          id: `effect:${commandId}:start`,
          threadId,
          commandId,
          request: { type: "provider-turn.start", runId },
        },
      ],
    });
    return result.committed ? { switched: true, failure: request.failure } : stopped;
  });

  return (
    run: OrchestrationV2Run,
    attempt: OrchestrationV2RunAttempt,
    source: OrchestrationV2ProviderThread,
    request: FallbackRequest,
  ) =>
    switchAttempt(run, attempt, source, request).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not switch provider attempt", { runId: run.id, cause }).pipe(
          Effect.as({ switched: false, failure: request.failure }),
        ),
      ),
    );
});
