import { CommandId, type OrchestrationV2DomainEvent, type RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ExternalWriteLedger } from "./ExternalWriteLedger.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { RuntimeRecoveryStore, makeTaskRecoveryKey } from "./RuntimeRecoveryStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const recoveryStore = yield* RuntimeRecoveryStore;
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));

  const checkUsageLimitDispatchGuard = Effect.fn(
    "UsageLimitRecoveryWorker.checkUsageLimitDispatchGuard",
  )(function* (thread: ProjectionStore.ProjectionLimitRecoveryCandidate, sourceRunId: RunId) {
    const records = yield* projections.getThreadRecords(
      thread.id,
      ["runs", "messages", "turnItems"],
      { turnItemTypes: ["command_execution", "dynamic_tool"] },
    );
    const runsById = new Map(records.runs.map((candidate) => [candidate.id, candidate]));
    const sourceRun = runsById.get(sourceRunId);
    const sourceMessage =
      sourceRun === undefined
        ? undefined
        : records.messages.find((message) => message.id === sourceRun.userMessageId);
    if (sourceMessage?.scheduledTaskId !== undefined) {
      return {
        allowed: false as const,
        reason: "scheduled_task_wait_next_cycle",
      };
    }

    const chainRunIds = new Set<RunId>([sourceRunId]);
    let recoveryRootRunId = sourceRunId;
    let ancestorId = sourceRun?.restartContinuationOfRunId;
    while (ancestorId !== undefined && !chainRunIds.has(ancestorId)) {
      chainRunIds.add(ancestorId);
      recoveryRootRunId = ancestorId;
      ancestorId = runsById.get(ancestorId)?.restartContinuationOfRunId;
    }

    const taskRecoveryKey = makeTaskRecoveryKey(thread.id, recoveryRootRunId);
    const persistedBudget = yield* recoveryStore.getBudget(taskRecoveryKey);
    const externalWriteLedger = new ExternalWriteLedger(persistedBudget.externalWrites);
    let completedToolItems = 0;
    for (const item of records.turnItems) {
      if (item.runId === null || !chainRunIds.has(item.runId)) continue;
      if (item.type === "command_execution" || item.type === "dynamic_tool") {
        externalWriteLedger.observeTurnItem(item, DateTime.formatIso(item.updatedAt));
        if (item.status === "completed") completedToolItems += 1;
      }
    }
    const externalWrites = externalWriteLedger.snapshot();
    if (externalWriteLedger.hasInProgressWrites()) {
      yield* recoveryStore.persistExternalWrites(taskRecoveryKey, externalWrites);
      return {
        allowed: false as const,
        reason: "external_write_unknown_outcome_requires_confirmation",
      };
    }
    const progressFingerprint = [
      `tools=${completedToolItems}`,
      `writes_done=${externalWriteLedger.completedCount()}`,
      `writes_open=0`,
    ].join("|");
    const reservation = yield* recoveryStore.tryReserveExternalRecovery({
      taskKey: taskRecoveryKey,
      kind: "usage_limit_recovery",
      progressFingerprint,
      externalWrites,
      countsAsAutoContinuation: true,
    });
    if (!reservation.allowed) {
      return {
        allowed: false as const,
        reason: reservation.reason ?? "task_recovery_budget_exhausted",
      };
    }
    return { allowed: true as const, reason: null };
  });

  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    for (const thread of candidates) {
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else if (
          command.type === "message.dispatch" &&
          command.usageLimitContinuationOfRunId !== undefined
        ) {
          const guard = yield* checkUsageLimitDispatchGuard(
            thread,
            command.usageLimitContinuationOfRunId,
          );
          if (!guard.allowed) {
            yield* Effect.logWarning(
              "orchestration-v2.limit-recovery.blocked-by-runtime-recovery-guard",
              {
                threadId: thread.id,
                sourceRunId: command.usageLimitContinuationOfRunId,
                reason: guard.reason,
              },
            );
            if (thread.limitRecovery != null) {
              yield* orchestrator.autoArmLimitRecovery({
                commandId: CommandId.make(
                  `limit-disarm:${thread.id}:${command.usageLimitContinuationOfRunId}`,
                ),
                threadId: thread.id,
                limitRecovery: {
                  runId: thread.limitRecovery.runId,
                  resetAt: thread.limitRecovery.resetAt,
                  ...(thread.limitRecovery.requestId === undefined
                    ? {}
                    : { requestId: thread.limitRecovery.requestId }),
                  autoResume: false,
                  snooze: false,
                },
              });
            }
            return;
          }
          yield* threads.dispatch(command);
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
