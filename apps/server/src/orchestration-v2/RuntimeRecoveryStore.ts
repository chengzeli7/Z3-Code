// oxlint-disable effecttsgo/node-builtin-import -- synchronous atomic persistence keeps recovery budget writes crash-safe without yielding the run ingestion fiber.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { ModelSelection, type OrchestrationV2Run } from "@t3tools/contracts";
import type {
  OrchestrationV2ProviderFailure,
  ProviderDriverKind,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { type ExternalWriteLedgerEntry, sanitizeTextForRecovery } from "./ExternalWriteLedger.ts";
import {
  type RuntimeRecoveryCategory,
  type RuntimeRecoveryClassification,
  type RuntimeRecoveryStrategy,
  computeRecoveryDelayMs,
} from "./RuntimeRecoveryClassifier.ts";

export const MAX_TASK_RECOVERY_REQUESTS = 5;
export const MAX_TASK_AUTO_CONTINUATIONS = 2;
export const MAX_TRANSIENT_RETRIES_PER_TURN = 3;
export const MAX_STATE_JITTER_LIGHT_RETRIES = 1;
export const MAX_STATE_JITTER_CONTROLLED_RESUMES = 1;
export const MAX_CONTEXT_OVERFLOW_RECOVERIES = 1;
export const MAX_CONSECUTIVE_ZERO_PROGRESS = 2;

const MAX_RETAINED_TASKS = 500;
const MAX_RETAINED_EVIDENCE_FILES = 100;
const TASK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface TaskRecoveryBudgetState {
  readonly taskKey: string;
  readonly failedModels?: readonly ModelSelection[];
  readonly fallbackResetAt?: string;
  readonly totalRecoveryRequests: number;
  readonly autoContinuations: number;
  readonly transientRetries: number;
  readonly stateJitterLightRetries: number;
  readonly stateJitterControlledResumes: number;
  readonly contextOverflowRecoveries: number;
  readonly staleSessionRecoveries: number;
  readonly consecutiveZeroProgress: number;
  readonly lastProgressFingerprint: string | null;
  readonly lastInProgressWriteKeys: ReadonlyArray<string>;
  readonly circuitTrippedReason: string | null;
  readonly externalWrites: ReadonlyArray<ExternalWriteLedgerEntry>;
  readonly updatedAt: string;
}

export interface RecoveryPlanInput {
  readonly taskKey: string;
  readonly classification: RuntimeRecoveryClassification;
  readonly progressFingerprint: string;
  readonly hadProgress: boolean;
  readonly externalWrites: ReadonlyArray<ExternalWriteLedgerEntry>;
  readonly supportsNativeCompaction: boolean;
  readonly threadDisposition: "reusable" | "broken";
  readonly random?: number | undefined;
}

export type RecoveryPlanDecision =
  | {
      readonly decision: "recover";
      readonly category: RuntimeRecoveryCategory;
      readonly strategy: Exclude<RuntimeRecoveryStrategy, "none">;
      readonly delayMs: number;
      readonly attemptNumber: number;
      readonly maxAttempts: number;
      readonly countsAsAutoContinuation: boolean;
      readonly requiresVerifyFirst: boolean;
      readonly captureEvidence: boolean;
      readonly nextState: TaskRecoveryBudgetState;
    }
  | {
      readonly decision: "stop";
      readonly category: RuntimeRecoveryCategory;
      readonly reason: string;
      readonly manualConfirmationRequired: boolean;
      readonly captureEvidence: boolean;
      readonly nextState: TaskRecoveryBudgetState;
    };

export interface ExternalRecoveryReservationInput {
  readonly taskKey: string;
  readonly kind:
    | "model_fallback"
    | "stale_session"
    | "adapter_retry"
    | "restart_continuation"
    | "usage_limit_recovery";
  readonly failedModel?: ModelSelection;
  readonly fallbackResetAt?: string;
  readonly progressFingerprint: string;
  readonly externalWrites: ReadonlyArray<ExternalWriteLedgerEntry>;
  readonly countsAsAutoContinuation: boolean;
}

export interface ExternalRecoveryReservationResult {
  readonly allowed: boolean;
  readonly reason: string | null;
  readonly nextState: TaskRecoveryBudgetState;
}

export interface FailureEvidenceRecord {
  readonly recordedAt: string;
  readonly taskKey: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly category: RuntimeRecoveryCategory;
  readonly reason: string;
  readonly failure: {
    readonly class: OrchestrationV2ProviderFailure["class"];
    readonly code: string | null;
    readonly message: string;
    readonly retryable: boolean | null;
  };
  readonly progressFingerprint: string;
  readonly tailContextSummary: ReadonlyArray<string>;
  readonly externalWrites: ReadonlyArray<ExternalWriteLedgerEntry>;
  readonly budget: Pick<
    TaskRecoveryBudgetState,
    | "totalRecoveryRequests"
    | "autoContinuations"
    | "transientRetries"
    | "stateJitterLightRetries"
    | "stateJitterControlledResumes"
    | "contextOverflowRecoveries"
    | "consecutiveZeroProgress"
    | "circuitTrippedReason"
  >;
}

const ExternalWriteLedgerEntrySchema = Schema.Struct({
  itemId: Schema.String,
  kind: Schema.Literals([
    "feishu_write",
    "linear_write",
    "git_remote_write",
    "external_http_write",
    "agent_outbound_write",
  ]),
  summary: Schema.String,
  state: Schema.Literals(["pending", "in_progress", "completed"]),
  updatedAt: Schema.String,
});

const TaskRecoveryBudgetStateSchema = Schema.Struct({
  failedModels: Schema.optionalKey(Schema.Array(ModelSelection)),
  fallbackResetAt: Schema.optionalKey(Schema.String),
  taskKey: Schema.String,
  totalRecoveryRequests: Schema.Number,
  autoContinuations: Schema.Number,
  transientRetries: Schema.Number,
  stateJitterLightRetries: Schema.Number,
  stateJitterControlledResumes: Schema.Number,
  contextOverflowRecoveries: Schema.Number,
  staleSessionRecoveries: Schema.Number,
  consecutiveZeroProgress: Schema.Number,
  lastProgressFingerprint: Schema.NullOr(Schema.String),
  lastInProgressWriteKeys: Schema.Array(Schema.String),
  circuitTrippedReason: Schema.NullOr(Schema.String),
  externalWrites: Schema.Array(ExternalWriteLedgerEntrySchema),
  updatedAt: Schema.String,
});

const PersistedBudgetFileSchema = Schema.Struct({
  version: Schema.Literal(1),
  tasks: Schema.Record(Schema.String, TaskRecoveryBudgetStateSchema),
});

const decodePersistedBudgetFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(PersistedBudgetFileSchema),
);

export function recoveryLineage(runs: readonly OrchestrationV2Run[], source: RunId) {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const chainRunIds = new Set<RunId>();
  let recoveryRootRunId = source;
  while (!chainRunIds.has(recoveryRootRunId)) {
    chainRunIds.add(recoveryRootRunId);
    const current = byId.get(recoveryRootRunId);
    const parent = current?.restartContinuationOfRunId ?? current?.usageLimitContinuationOfRunId;
    if (!parent || chainRunIds.has(parent)) break;
    recoveryRootRunId = parent;
  }
  return { chainRunIds, recoveryRootRunId };
}

export function makeTaskRecoveryKey(threadId: ThreadId, rootRunId: RunId): string {
  return `${threadId}:${rootRunId}`;
}

export function emptyTaskRecoveryBudget(taskKey: string, nowIso: string): TaskRecoveryBudgetState {
  return {
    taskKey,
    totalRecoveryRequests: 0,
    autoContinuations: 0,
    transientRetries: 0,
    stateJitterLightRetries: 0,
    stateJitterControlledResumes: 0,
    contextOverflowRecoveries: 0,
    staleSessionRecoveries: 0,
    consecutiveZeroProgress: 0,
    lastProgressFingerprint: null,
    lastInProgressWriteKeys: [],
    circuitTrippedReason: null,
    externalWrites: [],
    updatedAt: nowIso,
  };
}

function mergeExternalWrites(
  existing: ReadonlyArray<ExternalWriteLedgerEntry>,
  incoming: ReadonlyArray<ExternalWriteLedgerEntry>,
): ReadonlyArray<ExternalWriteLedgerEntry> {
  const byId = new Map<string, ExternalWriteLedgerEntry>();
  for (const entry of existing) {
    byId.set(entry.itemId, entry);
  }
  for (const entry of incoming) {
    const prev = byId.get(entry.itemId);
    if (prev?.state === "completed") continue;
    byId.set(entry.itemId, {
      ...entry,
      summary: sanitizeTextForRecovery(entry.summary, 180),
    });
  }
  return [...byId.values()];
}

/**
 * Pure decision function evaluating persistent budget caps, zero-progress hard breaker,
 * and external-write safety guard before committing a recovery attempt.
 */
export function evaluateTaskRecoveryPlan(
  current: TaskRecoveryBudgetState,
  input: RecoveryPlanInput,
  nowIso: string,
): RecoveryPlanDecision {
  const mergedWrites = mergeExternalWrites(current.externalWrites, input.externalWrites);
  const inProgressKeys = mergedWrites
    .filter((entry) => entry.state === "in_progress")
    .map((entry) => entry.itemId)
    .toSorted();
  const hasInProgressWrites = inProgressKeys.length > 0;
  const captureEvidence =
    input.classification.category === "suspected_state_jitter" ||
    input.classification.category === "context_overflow";

  const baseUpdated: TaskRecoveryBudgetState = {
    ...current,
    externalWrites: mergedWrites,
    updatedAt: nowIso,
  };

  if (input.classification.category === "hard_reject") {
    return {
      decision: "stop",
      category: "hard_reject",
      reason: input.classification.reason,
      manualConfirmationRequired: false,
      captureEvidence: false,
      nextState: baseUpdated,
    };
  }

  if (current.circuitTrippedReason !== null) {
    return {
      decision: "stop",
      category: input.classification.category,
      reason: current.circuitTrippedReason,
      manualConfirmationRequired: hasInProgressWrites,
      captureEvidence,
      nextState: baseUpdated,
    };
  }

  // Zero-progress hard circuit breaker: if a previous recovery already ran and the new failure
  // shows the exact same progress fingerprint, increment consecutiveZeroProgress.
  const madeProgressSinceLastRecovery =
    current.lastProgressFingerprint === null ||
    current.lastProgressFingerprint !== input.progressFingerprint;
  const nextConsecutiveZeroProgress =
    current.totalRecoveryRequests === 0
      ? 0
      : madeProgressSinceLastRecovery
        ? 0
        : current.consecutiveZeroProgress + 1;

  if (nextConsecutiveZeroProgress >= MAX_CONSECUTIVE_ZERO_PROGRESS) {
    return {
      decision: "stop",
      category: input.classification.category,
      reason: "zero_progress_circuit_open",
      manualConfirmationRequired: hasInProgressWrites,
      captureEvidence: true,
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
        circuitTrippedReason: "zero_progress_circuit_open",
      },
    };
  }

  // Hard server-side safety guard: when ANY non-idempotent external write was cut short in
  // `in_progress` (remote outcome unknown), NEVER blindly auto-replay the turn because the
  // server cannot intercept shell/external tool re-execution inside provider subprocesses.
  // Immediately pause and require manual user confirmation.
  if (hasInProgressWrites) {
    return {
      decision: "stop",
      category: input.classification.category,
      reason: "external_write_unknown_outcome_requires_confirmation",
      manualConfirmationRequired: true,
      captureEvidence: true,
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
        lastInProgressWriteKeys: inProgressKeys,
        circuitTrippedReason: "external_write_unknown_outcome_requires_confirmation",
      },
    };
  }

  // Persistent task-wide recovery budget ceiling (survives server restart).
  if (current.totalRecoveryRequests >= MAX_TASK_RECOVERY_REQUESTS) {
    return {
      decision: "stop",
      category: input.classification.category,
      reason: "task_recovery_budget_exhausted",
      manualConfirmationRequired: false,
      captureEvidence,
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
        circuitTrippedReason: "task_recovery_budget_exhausted",
      },
    };
  }

  // Determine category-specific strategy and cap.
  if (input.classification.category === "transient_transport_or_rate_limit") {
    if (current.transientRetries >= MAX_TRANSIENT_RETRIES_PER_TURN) {
      return {
        decision: "stop",
        category: input.classification.category,
        reason: "transient_retry_cap_reached",
        manualConfirmationRequired: false,
        captureEvidence: false,
        nextState: {
          ...baseUpdated,
          consecutiveZeroProgress: nextConsecutiveZeroProgress,
          lastProgressFingerprint: input.progressFingerprint,
        },
      };
    }
    const strategy: Exclude<RuntimeRecoveryStrategy, "none"> =
      input.threadDisposition === "broken" ? "clean_session_resume" : "retry_in_place";
    const countsAsAutoContinuation = strategy === "clean_session_resume";
    if (countsAsAutoContinuation && current.autoContinuations >= MAX_TASK_AUTO_CONTINUATIONS) {
      return {
        decision: "stop",
        category: input.classification.category,
        reason: "auto_continuation_cap_reached",
        manualConfirmationRequired: false,
        captureEvidence: false,
        nextState: {
          ...baseUpdated,
          consecutiveZeroProgress: nextConsecutiveZeroProgress,
          lastProgressFingerprint: input.progressFingerprint,
        },
      };
    }
    const attemptNumber = current.transientRetries + 1;
    const delayMs = computeRecoveryDelayMs({
      category: input.classification.category,
      attemptIndex: current.transientRetries,
      retryAfterMs: input.classification.retryAfterMs,
      random: input.random,
    });
    return {
      decision: "recover",
      category: input.classification.category,
      strategy,
      delayMs,
      attemptNumber,
      maxAttempts: MAX_TRANSIENT_RETRIES_PER_TURN,
      countsAsAutoContinuation,
      requiresVerifyFirst: false,
      captureEvidence: false,
      nextState: {
        ...baseUpdated,
        totalRecoveryRequests: current.totalRecoveryRequests + 1,
        autoContinuations: current.autoContinuations + (countsAsAutoContinuation ? 1 : 0),
        transientRetries: current.transientRetries + 1,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
        lastInProgressWriteKeys: [],
      },
    };
  }

  if (input.classification.category === "suspected_state_jitter") {
    // Stage 1: internal light retry (cap 1) when session isn't known broken.
    if (
      !input.classification.requiresCleanSession &&
      input.threadDisposition !== "broken" &&
      current.stateJitterLightRetries < MAX_STATE_JITTER_LIGHT_RETRIES
    ) {
      const delayMs = computeRecoveryDelayMs({
        category: input.classification.category,
        attemptIndex: 0,
        retryAfterMs: null,
        random: input.random,
      });
      return {
        decision: "recover",
        category: input.classification.category,
        strategy: "retry_in_place",
        delayMs,
        attemptNumber: 1,
        maxAttempts: MAX_STATE_JITTER_LIGHT_RETRIES + MAX_STATE_JITTER_CONTROLLED_RESUMES,
        countsAsAutoContinuation: false,
        requiresVerifyFirst: false,
        captureEvidence: true,
        nextState: {
          ...baseUpdated,
          totalRecoveryRequests: current.totalRecoveryRequests + 1,
          stateJitterLightRetries: current.stateJitterLightRetries + 1,
          consecutiveZeroProgress: nextConsecutiveZeroProgress,
          lastProgressFingerprint: input.progressFingerprint,
          lastInProgressWriteKeys: [],
        },
      };
    }

    // Stage 2: controlled clean-session resume (cap 1) + shared auto-continuation cap (<= 2).
    if (current.stateJitterControlledResumes >= MAX_STATE_JITTER_CONTROLLED_RESUMES) {
      return {
        decision: "stop",
        category: input.classification.category,
        reason: "state_jitter_recovery_cap_reached",
        manualConfirmationRequired: false,
        captureEvidence: true,
        nextState: {
          ...baseUpdated,
          consecutiveZeroProgress: nextConsecutiveZeroProgress,
          lastProgressFingerprint: input.progressFingerprint,
        },
      };
    }
    if (current.autoContinuations >= MAX_TASK_AUTO_CONTINUATIONS) {
      return {
        decision: "stop",
        category: input.classification.category,
        reason: "auto_continuation_cap_reached",
        manualConfirmationRequired: false,
        captureEvidence: true,
        nextState: {
          ...baseUpdated,
          consecutiveZeroProgress: nextConsecutiveZeroProgress,
          lastProgressFingerprint: input.progressFingerprint,
        },
      };
    }
    const delayMs = computeRecoveryDelayMs({
      category: input.classification.category,
      attemptIndex: 1,
      retryAfterMs: null,
      random: input.random,
    });
    return {
      decision: "recover",
      category: input.classification.category,
      strategy: "clean_session_resume",
      delayMs,
      attemptNumber: current.stateJitterLightRetries + 1,
      maxAttempts: MAX_STATE_JITTER_LIGHT_RETRIES + MAX_STATE_JITTER_CONTROLLED_RESUMES,
      countsAsAutoContinuation: true,
      requiresVerifyFirst: false,
      captureEvidence: true,
      nextState: {
        ...baseUpdated,
        totalRecoveryRequests: current.totalRecoveryRequests + 1,
        autoContinuations: current.autoContinuations + 1,
        stateJitterControlledResumes: current.stateJitterControlledResumes + 1,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
        lastInProgressWriteKeys: [],
      },
    };
  }

  // Category: context_overflow (cap 1, counts as auto-continuation <= 2).
  if (current.contextOverflowRecoveries >= MAX_CONTEXT_OVERFLOW_RECOVERIES) {
    return {
      decision: "stop",
      category: input.classification.category,
      reason: "context_overflow_recovery_cap_reached",
      manualConfirmationRequired: false,
      captureEvidence: true,
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
      },
    };
  }
  if (current.autoContinuations >= MAX_TASK_AUTO_CONTINUATIONS) {
    return {
      decision: "stop",
      category: input.classification.category,
      reason: "auto_continuation_cap_reached",
      manualConfirmationRequired: false,
      captureEvidence: true,
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
      },
    };
  }
  const strategy: Exclude<RuntimeRecoveryStrategy, "none"> =
    input.supportsNativeCompaction && !input.classification.skipInPlaceCompaction
      ? "compact_and_resume"
      : "clean_session_resume";
  const delayMs = computeRecoveryDelayMs({
    category: input.classification.category,
    attemptIndex: 0,
    retryAfterMs: null,
    random: input.random,
  });
  return {
    decision: "recover",
    category: input.classification.category,
    strategy,
    delayMs,
    attemptNumber: 1,
    maxAttempts: MAX_CONTEXT_OVERFLOW_RECOVERIES,
    countsAsAutoContinuation: true,
    requiresVerifyFirst: false,
    captureEvidence: true,
    nextState: {
      ...baseUpdated,
      totalRecoveryRequests: current.totalRecoveryRequests + 1,
      autoContinuations: current.autoContinuations + 1,
      contextOverflowRecoveries: current.contextOverflowRecoveries + 1,
      consecutiveZeroProgress: nextConsecutiveZeroProgress,
      lastProgressFingerprint: input.progressFingerprint,
      lastInProgressWriteKeys: [],
    },
  };
}

/**
 * Pure shared-budget gate for adapter-level retries (ACP outcome resume, Codex capacity retry)
 * and stale-session 404 recoveries so no recovery path can bypass task-wide caps,
 * zero-progress circuit breaking, or the external-write safety guard.
 */
export function evaluateExternalRecoveryReservation(
  current: TaskRecoveryBudgetState,
  input: ExternalRecoveryReservationInput,
  nowIso: string,
): ExternalRecoveryReservationResult {
  const mergedWrites = mergeExternalWrites(current.externalWrites, input.externalWrites);
  const inProgressKeys = mergedWrites
    .filter((entry) => entry.state === "in_progress")
    .map((entry) => entry.itemId)
    .toSorted();
  const baseUpdated: TaskRecoveryBudgetState = {
    ...current,
    externalWrites: mergedWrites,
    updatedAt: nowIso,
  };

  // Identical failures stop replay on this model. A distinct, untried model
  // still spends one request from the same task ceiling.
  const switching = input.kind === "model_fallback" && input.failedModel !== undefined;
  if (
    current.circuitTrippedReason !== null &&
    !(switching && current.circuitTrippedReason === "zero_progress_circuit_open")
  ) {
    return { allowed: false, reason: current.circuitTrippedReason, nextState: baseUpdated };
  }

  if (inProgressKeys.length > 0) {
    return {
      allowed: false,
      reason: "external_write_unknown_outcome_requires_confirmation",
      nextState: {
        ...baseUpdated,
        lastInProgressWriteKeys: inProgressKeys,
      },
    };
  }

  const madeProgressSinceLastRecovery =
    current.lastProgressFingerprint === null ||
    current.lastProgressFingerprint !== input.progressFingerprint;
  const nextConsecutiveZeroProgress =
    current.totalRecoveryRequests === 0
      ? 0
      : madeProgressSinceLastRecovery
        ? 0
        : current.consecutiveZeroProgress + 1;

  if (nextConsecutiveZeroProgress >= MAX_CONSECUTIVE_ZERO_PROGRESS) {
    return {
      allowed: false,
      reason: "zero_progress_circuit_open",
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
        circuitTrippedReason: "zero_progress_circuit_open",
      },
    };
  }

  if (current.totalRecoveryRequests >= MAX_TASK_RECOVERY_REQUESTS) {
    return {
      allowed: false,
      reason: "task_recovery_budget_exhausted",
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
        circuitTrippedReason: "task_recovery_budget_exhausted",
      },
    };
  }

  if (input.countsAsAutoContinuation && current.autoContinuations >= MAX_TASK_AUTO_CONTINUATIONS) {
    return {
      allowed: false,
      reason: "auto_continuation_cap_reached",
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
      },
    };
  }

  const countsAsTransientRetry = input.kind === "adapter_retry" && !input.countsAsAutoContinuation;
  if (countsAsTransientRetry && current.transientRetries >= MAX_TRANSIENT_RETRIES_PER_TURN) {
    return {
      allowed: false,
      reason: "transient_retry_cap_reached",
      nextState: {
        ...baseUpdated,
        consecutiveZeroProgress: nextConsecutiveZeroProgress,
        lastProgressFingerprint: input.progressFingerprint,
      },
    };
  }

  return {
    allowed: true,
    reason: null,
    nextState: {
      ...baseUpdated,
      totalRecoveryRequests: current.totalRecoveryRequests + 1,
      autoContinuations: current.autoContinuations + (input.countsAsAutoContinuation ? 1 : 0),
      ...(switching ? { circuitTrippedReason: null } : {}),
      ...(input.failedModel
        ? { failedModels: [...(current.failedModels ?? []), input.failedModel] }
        : {}),
      ...(input.fallbackResetAt ? { fallbackResetAt: input.fallbackResetAt } : {}),
      transientRetries: switching ? 0 : current.transientRetries + (countsAsTransientRetry ? 1 : 0),
      staleSessionRecoveries:
        current.staleSessionRecoveries + (input.kind === "stale_session" ? 1 : 0),
      consecutiveZeroProgress: nextConsecutiveZeroProgress,
      lastProgressFingerprint: input.progressFingerprint,
      lastInProgressWriteKeys: [],
    },
  };
}

export function redactFailureEvidence(record: FailureEvidenceRecord): FailureEvidenceRecord {
  return {
    ...record,
    reason: sanitizeTextForRecovery(record.reason, 160),
    model: sanitizeTextForRecovery(record.model, 120),
    failure: {
      class: record.failure.class,
      code: record.failure.code === null ? null : sanitizeTextForRecovery(record.failure.code, 128),
      message: sanitizeTextForRecovery(record.failure.message, 2_000),
      retryable: record.failure.retryable,
    },
    tailContextSummary: record.tailContextSummary
      .slice(-12)
      .map((line) => sanitizeTextForRecovery(line, 240)),
    externalWrites: record.externalWrites.map((entry) => ({
      ...entry,
      summary: sanitizeTextForRecovery(entry.summary, 180),
    })),
  };
}

export interface RuntimeRecoveryStoreShape {
  readonly getBudget: (taskKey: string) => Effect.Effect<TaskRecoveryBudgetState>;
  readonly planAndCommitRecovery: (input: RecoveryPlanInput) => Effect.Effect<RecoveryPlanDecision>;
  readonly checkExternalRecovery: (
    input: ExternalRecoveryReservationInput,
  ) => Effect.Effect<ExternalRecoveryReservationResult>;
  readonly tryReserveExternalRecovery: (
    input: ExternalRecoveryReservationInput,
  ) => Effect.Effect<ExternalRecoveryReservationResult>;
  readonly persistExternalWrites: (
    taskKey: string,
    externalWrites: ReadonlyArray<ExternalWriteLedgerEntry>,
  ) => Effect.Effect<void>;
  readonly recordFailureEvidence: (record: FailureEvidenceRecord) => Effect.Effect<string | null>;
}

function makeInMemoryRuntimeRecoveryStore(): RuntimeRecoveryStoreShape {
  const tasks = new Map<string, TaskRecoveryBudgetState>();
  return {
    getBudget: (taskKey) =>
      Effect.map(DateTime.now, (now) => {
        const nowIso = DateTime.formatIso(now);
        return tasks.get(taskKey) ?? emptyTaskRecoveryBudget(taskKey, nowIso);
      }),
    planAndCommitRecovery: Effect.fn("RuntimeRecoveryStore.planAndCommitRecovery")(function* (
      input: RecoveryPlanInput,
    ) {
      const now = yield* DateTime.now;
      const random = input.random ?? (yield* Random.next);
      const nowIso = DateTime.formatIso(now);
      const current = tasks.get(input.taskKey) ?? emptyTaskRecoveryBudget(input.taskKey, nowIso);
      const decision = evaluateTaskRecoveryPlan(current, { ...input, random }, nowIso);
      tasks.set(input.taskKey, decision.nextState);
      return decision;
    }),
    checkExternalRecovery: (input) =>
      Effect.map(DateTime.now, (now) => {
        const nowIso = DateTime.formatIso(now);
        const current = tasks.get(input.taskKey) ?? emptyTaskRecoveryBudget(input.taskKey, nowIso);
        return evaluateExternalRecoveryReservation(current, input, nowIso);
      }),
    tryReserveExternalRecovery: (input) =>
      Effect.map(DateTime.now, (now) => {
        const nowIso = DateTime.formatIso(now);
        const current = tasks.get(input.taskKey) ?? emptyTaskRecoveryBudget(input.taskKey, nowIso);
        const result = evaluateExternalRecoveryReservation(current, input, nowIso);
        tasks.set(input.taskKey, result.nextState);
        return result;
      }),
    persistExternalWrites: (taskKey, externalWrites) =>
      Effect.map(DateTime.now, (now) => {
        if (externalWrites.length === 0) return;
        const nowIso = DateTime.formatIso(now);
        const current = tasks.get(taskKey) ?? emptyTaskRecoveryBudget(taskKey, nowIso);
        tasks.set(taskKey, {
          ...current,
          externalWrites: mergeExternalWrites(current.externalWrites, externalWrites),
          updatedAt: nowIso,
        });
      }),
    recordFailureEvidence: () => Effect.succeed(null),
  };
}

export class RuntimeRecoveryStore extends Context.Reference<RuntimeRecoveryStoreShape>(
  "t3/orchestration-v2/RuntimeRecoveryStore",
  { defaultValue: makeInMemoryRuntimeRecoveryStore },
) {}

function pruneTasks(
  tasks: Map<string, TaskRecoveryBudgetState>,
  nowMs: number,
): Record<string, TaskRecoveryBudgetState> {
  const fresh = [...tasks.entries()]
    .filter(([, state]) => {
      const updatedMs = Date.parse(state.updatedAt);
      return !Number.isFinite(updatedMs) || nowMs - updatedMs <= TASK_RETENTION_MS;
    })
    .toSorted(([, left], [, right]) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, MAX_RETAINED_TASKS);
  tasks.clear();
  const out: Record<string, TaskRecoveryBudgetState> = {};
  for (const [key, value] of fresh) {
    tasks.set(key, value);
    out[key] = value;
  }
  return out;
}

function encodeJsonPretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

interface PersistenceWarning {
  readonly operation: string;
  readonly path: string;
  readonly cause: unknown;
}

export function makeDiskBackedRuntimeRecoveryStore(
  storageDir: string,
): Effect.Effect<RuntimeRecoveryStoreShape> {
  return Effect.sync(() => {
    const budgetsPath = NodePath.join(storageDir, "budgets.json");
    const evidenceDir = NodePath.join(storageDir, "evidence");
    const tasks = new Map<string, TaskRecoveryBudgetState>();
    let loaded = false;
    let flushCounter = 0;
    let storageCorruptedReason: string | null = null;

    const cleanupTempFileQuietly = (tmpPath: string) => {
      try {
        NodeFS.rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort temp cleanup.
      }
    };

    const ensureLoadedSync = (): PersistenceWarning | null => {
      if (loaded) return null;
      loaded = true;
      try {
        if (!NodeFS.existsSync(budgetsPath)) return null;
        const raw = NodeFS.readFileSync(budgetsPath, "utf8");
        const decoded = decodePersistedBudgetFile(raw);
        if (decoded._tag === "Some") {
          for (const [key, value] of Object.entries(decoded.value.tasks)) {
            tasks.set(key, value);
          }
          return null;
        }
        storageCorruptedReason = "recovery_store_corrupted_or_unreadable";
        return {
          operation: "load_budgets_decode",
          path: budgetsPath,
          cause:
            "Persisted recovery budget file failed schema validation; preserving file intact and pausing automatic recovery.",
        };
      } catch (cause) {
        storageCorruptedReason = "recovery_store_corrupted_or_unreadable";
        return { operation: "load_budgets", path: budgetsPath, cause };
      }
    };

    const flushBudgetsSync = (nowMs: number): PersistenceWarning | null => {
      // Never overwrite a corrupted or unreadable budgets file with empty in-memory state.
      if (storageCorruptedReason !== null) {
        return {
          operation: "flush_budgets_skipped_corrupted",
          path: budgetsPath,
          cause: "Skipped overwriting persisted recovery budget file because initial load failed.",
        };
      }
      const tmpPath = `${budgetsPath}.tmp.${process.pid}.${nowMs}.${++flushCounter}`;
      try {
        NodeFS.mkdirSync(storageDir, { recursive: true });
        const payload = encodeJsonPretty({ version: 1, tasks: pruneTasks(tasks, nowMs) });
        NodeFS.writeFileSync(tmpPath, payload, "utf8");
        NodeFS.renameSync(tmpPath, budgetsPath);
        return null;
      } catch (cause) {
        cleanupTempFileQuietly(tmpPath);
        return { operation: "flush_budgets", path: budgetsPath, cause };
      }
    };

    const pruneEvidenceFilesSync = (): PersistenceWarning | null => {
      try {
        const entries = NodeFS.readdirSync(evidenceDir);
        const jsonFiles = entries.filter((name) => name.endsWith(".json")).toSorted();
        if (jsonFiles.length <= MAX_RETAINED_EVIDENCE_FILES) return null;
        const toRemove = jsonFiles.slice(0, jsonFiles.length - MAX_RETAINED_EVIDENCE_FILES);
        for (const fileName of toRemove) {
          NodeFS.rmSync(NodePath.join(evidenceDir, fileName), { force: true });
        }
        return null;
      } catch (cause) {
        return { operation: "prune_evidence", path: evidenceDir, cause };
      }
    };

    const writeEvidenceSync = (
      record: FailureEvidenceRecord,
    ): {
      readonly filePath: string | null;
      readonly warnings: ReadonlyArray<PersistenceWarning>;
    } => {
      const warnings: Array<PersistenceWarning> = [];
      const sanitized = redactFailureEvidence(record);
      const safeTs = sanitized.recordedAt.replaceAll(":", "-").replaceAll(".", "-");
      const safeThread = sanitized.threadId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48);
      const safeRun = sanitized.runId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48);
      const filePath = NodePath.join(evidenceDir, `${safeTs}-${safeThread}-${safeRun}.json`);
      const tmpPath = `${filePath}.tmp.${process.pid}.${++flushCounter}`;
      try {
        NodeFS.mkdirSync(evidenceDir, { recursive: true });
        NodeFS.writeFileSync(tmpPath, encodeJsonPretty(sanitized), "utf8");
        NodeFS.renameSync(tmpPath, filePath);
        const pruneWarning = pruneEvidenceFilesSync();
        if (pruneWarning !== null) warnings.push(pruneWarning);
        return { filePath, warnings };
      } catch (cause) {
        cleanupTempFileQuietly(tmpPath);
        warnings.push({ operation: "write_evidence", path: filePath, cause });
        return { filePath: null, warnings };
      }
    };

    const logWarnings = (warnings: ReadonlyArray<PersistenceWarning | null>) => {
      const active = warnings.filter((warning): warning is PersistenceWarning => warning !== null);
      if (active.length === 0) return Effect.void;
      return Effect.forEach(
        active,
        (warning) =>
          Effect.logWarning("RuntimeRecoveryStore persistence error", {
            operation: warning.operation,
            path: warning.path,
            cause: warning.cause,
          }),
        { discard: true },
      );
    };

    return {
      getBudget: Effect.fn("RuntimeRecoveryStore.getBudget")(function* (taskKey: string) {
        const now = yield* DateTime.now;
        const loadWarning = ensureLoadedSync();
        yield* logWarnings([loadWarning]);
        const nowIso = DateTime.formatIso(now);
        return tasks.get(taskKey) ?? emptyTaskRecoveryBudget(taskKey, nowIso);
      }),
      planAndCommitRecovery: Effect.fn("RuntimeRecoveryStore.planAndCommitRecovery")(function* (
        input: RecoveryPlanInput,
      ) {
        const now = yield* DateTime.now;
        const random = input.random ?? (yield* Random.next);
        const loadWarning = ensureLoadedSync();
        const nowIso = DateTime.formatIso(now);
        const current = tasks.get(input.taskKey) ?? emptyTaskRecoveryBudget(input.taskKey, nowIso);
        if (storageCorruptedReason !== null) {
          yield* logWarnings([loadWarning]);
          return {
            decision: "stop" as const,
            category: input.classification.category,
            reason: storageCorruptedReason,
            manualConfirmationRequired: true,
            captureEvidence: false,
            nextState: current,
          };
        }
        const decision = evaluateTaskRecoveryPlan(current, { ...input, random }, nowIso);
        tasks.set(input.taskKey, decision.nextState);
        const flushWarning = flushBudgetsSync(DateTime.toEpochMillis(now));
        yield* logWarnings([loadWarning, flushWarning]);
        return decision;
      }),
      checkExternalRecovery: Effect.fn("RuntimeRecoveryStore.checkExternalRecovery")(function* (
        input: ExternalRecoveryReservationInput,
      ) {
        const now = yield* DateTime.now;
        const loadWarning = ensureLoadedSync();
        yield* logWarnings([loadWarning]);
        const nowIso = DateTime.formatIso(now);
        const current = tasks.get(input.taskKey) ?? emptyTaskRecoveryBudget(input.taskKey, nowIso);
        if (storageCorruptedReason !== null) {
          return {
            allowed: false,
            reason: storageCorruptedReason,
            nextState: current,
          };
        }
        return evaluateExternalRecoveryReservation(current, input, nowIso);
      }),
      tryReserveExternalRecovery: Effect.fn("RuntimeRecoveryStore.tryReserveExternalRecovery")(
        function* (input: ExternalRecoveryReservationInput) {
          const now = yield* DateTime.now;
          const loadWarning = ensureLoadedSync();
          const nowIso = DateTime.formatIso(now);
          const current =
            tasks.get(input.taskKey) ?? emptyTaskRecoveryBudget(input.taskKey, nowIso);
          if (storageCorruptedReason !== null) {
            yield* logWarnings([loadWarning]);
            return {
              allowed: false,
              reason: storageCorruptedReason,
              nextState: current,
            };
          }
          const result = evaluateExternalRecoveryReservation(current, input, nowIso);
          tasks.set(input.taskKey, result.nextState);
          const flushWarning = flushBudgetsSync(DateTime.toEpochMillis(now));
          yield* logWarnings([loadWarning, flushWarning]);
          if (flushWarning && input.kind === "model_fallback")
            return { allowed: false, reason: "persistence_failed", nextState: result.nextState };
          return result;
        },
      ),
      persistExternalWrites: Effect.fn("RuntimeRecoveryStore.persistExternalWrites")(function* (
        taskKey: string,
        externalWrites: ReadonlyArray<ExternalWriteLedgerEntry>,
      ) {
        if (externalWrites.length === 0) return;
        const now = yield* DateTime.now;
        const loadWarning = ensureLoadedSync();
        const nowIso = DateTime.formatIso(now);
        const current = tasks.get(taskKey) ?? emptyTaskRecoveryBudget(taskKey, nowIso);
        tasks.set(taskKey, {
          ...current,
          externalWrites: mergeExternalWrites(current.externalWrites, externalWrites),
          updatedAt: nowIso,
        });
        const flushWarning = flushBudgetsSync(DateTime.toEpochMillis(now));
        yield* logWarnings([loadWarning, flushWarning]);
      }),
      recordFailureEvidence: Effect.fn("RuntimeRecoveryStore.recordFailureEvidence")(function* (
        record: FailureEvidenceRecord,
      ) {
        const { filePath, warnings } = writeEvidenceSync(record);
        yield* logWarnings(warnings);
        return filePath;
      }),
    };
  });
}

export const layer = Layer.effect(
  RuntimeRecoveryStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const storageDir = NodePath.join(config.stateDir, "runtime-recovery");
    return yield* makeDiskBackedRuntimeRecoveryStore(storageDir);
  }),
);
