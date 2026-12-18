import type { OrchestrationV2ProviderFailure, ProviderDriverKind } from "@t3tools/contracts";
import { makeProviderFailure, redactSensitiveText } from "@t3tools/provider-core/server/failure";
import * as Cause from "effect/Cause";

export type RuntimeRecoveryCategory =
  | "transient_transport_or_rate_limit"
  | "suspected_state_jitter"
  | "context_overflow"
  | "hard_reject";

export type RuntimeRecoveryStrategy =
  | "none"
  | "retry_in_place"
  | "clean_session_resume"
  | "compact_and_resume";

export interface RuntimeRecoveryClassification {
  readonly category: RuntimeRecoveryCategory;
  readonly reason: string;
  /** Whether the failure indicates poisoned native session history that requires a fresh session. */
  readonly requiresCleanSession: boolean;
  /** Suggested delay in ms when Retry-After / resetAt provides a short window. */
  readonly retryAfterMs: number | null;
  /** Whether the provider reported a 413 / oversized payload where in-place /compact is unlikely to fit. */
  readonly skipInPlaceCompaction: boolean;
  /** True ONLY for oversized payload errors (HTTP 413) where re-sending original attachments would fail again. */
  readonly dropAttachmentsOnCleanResume: boolean;
}

export interface ClassifyProviderFailureInput {
  readonly driver: ProviderDriverKind;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly threadDisposition: "reusable" | "broken";
  readonly promptDropped?: boolean | undefined;
  /** True when the current run already had substantive model output, tool calls, plans, or subagents. */
  readonly hadProgress: boolean;
  /** True when the run was triggered by a scheduled/periodic task (must wait for next cycle). */
  readonly isScheduledRun: boolean;
  readonly nowMs: number;
}

/** Transient 429s with a reset window up to 60s are retried inline; longer windows defer to UsageLimitRecoveryWorker. */
export const MAX_INLINE_RETRY_AFTER_MS = 60_000;
export const MIN_INLINE_RETRY_AFTER_MS = 1_000;
export const TRANSIENT_BACKOFF_BASE_MS = [2_000, 5_000, 10_000] as const;
export const STATE_JITTER_BACKOFF_BASE_MS = 2_000;
export const BACKOFF_JITTER_RATIO = 0.2;

const AUTH_OR_PERMISSION_CODE =
  /^(?:401|403|UNAUTHENTICATED|PERMISSION_DENIED|VALIDATION_REQUIRED|AUTH_REQUIRED|API_ERROR_401|API_ERROR_403|-32000)$/i;
const AUTH_OR_PERMISSION_MESSAGE =
  /(?:(?:^|\b(?:http|status|code|error)\s*[:=]?\s*)(?:401|403)\b|\b(?:unauthorized|unauthenticated|forbidden|permission denied|invalid api key|authentication required|needs you to sign in|verify your google account|access denied)\b)/i;

const BILLING_OR_BALANCE_CODE =
  /^(?:402|API_ERROR_402|PAYMENT_REQUIRED|INSUFFICIENT_BALANCE|INSUFFICIENT_CREDITS|BILLING_ERROR)$/i;
const BILLING_OR_BALANCE_MESSAGE =
  /(?:(?:^|\b(?:http|status|code|error)\s*[:=]?\s*)402\b|\b(?:payment required|insufficient balance|insufficient credits|credit balance is too low|out of credits|billing|quota exceeded.*billing|exceeded your current quota.*plan and billing)\b)/i;

const SAFETY_REFUSAL_CODE =
  /^(?:SAFETY|RECITATION|PROHIBITED_CONTENT|BLOCKLIST|SPII|CONTENT_FILTER|POLICY_VIOLATION|REFUSAL)$/i;
const SAFETY_REFUSAL_MESSAGE =
  /\b(?:safety(?:\s+policy|\s+filter|\s+refusal)?|content(?:\s+policy|\s+filter)|prohibited content|blocked by safety|policy violation|cannot assist with that request)\b/i;

const QUOTA_EXHAUSTED_CODE =
  /^(?:QUOTA_EXHAUSTED|USAGE_LIMIT|QUOTA_EXHAUSTED_DEFER_TO_SCHEDULER)$/i;
const QUOTA_EXHAUSTED_MESSAGE =
  /\b(?:quota exhausted|reached your .* quota for this period|individual quota reached|usage limit reached)\b/i;

const CONTEXT_OVERFLOW_CODE =
  /^(?:CONTEXT_LENGTH_EXCEEDED|CONTEXT_WINDOW_EXCEEDED|MAX_TOKENS_EXCEEDED|PROMPT_TOO_LONG|REQUEST_TOO_LARGE|PAYLOAD_TOO_LARGE|413|API_ERROR_413|HTTP_413|REQUEST_ENTITY_TOO_LARGE)$/i;
const CONTEXT_OVERFLOW_MESSAGE =
  /\b(?:prompt is too long|exceeds the model'?s context window|maximum context length|context_length_exceeded|context window exceeded|too many tokens|input token count exceeds|token limit exceeded|request is too large|http\s+413|payload too large|request entity too large|content too large)\b/i;
const HTTP_413_CODE =
  /^(?:413|API_ERROR_413|HTTP_413|PAYLOAD_TOO_LARGE|REQUEST_TOO_LARGE|REQUEST_ENTITY_TOO_LARGE|413\b.*)$/i;
const HTTP_413_MESSAGE =
  /(?:(?:^|\b(?:http|status|code|error)\s*[:=]?\s*)413\b|\b413\s+(?:payload too large|request entity too large|content too large)\b|\b(?:payload too large|request entity too large)\b)/i;

const POISONED_SESSION_CODE = /^(?:INVALID_THINKING_SIGNATURE|INVALID_ENCRYPTED_CONTENT)$/i;
const POISONED_SESSION_MESSAGE =
  /\b(?:invalid\s+`?signature`?\s+in\s+`?thinking`?\s+block|thinking\.signature:\s*field required|invalid_encrypted_content|saved conversation can no longer be sent)\b/i;

const TRANSIENT_HTTP_OR_GRPC_CODE =
  /^(?:408|429|500|502|503|504|529|API_ERROR_408|API_ERROR_429|API_ERROR_500|API_ERROR_502|API_ERROR_503|API_ERROR_504|API_ERROR_529|INTERNAL|UNAVAILABLE|DEADLINE_EXCEEDED|OVERLOADED|OVERLOADED_ERROR|SERVER_OVERLOADED|SERVEROVERLOADED|RESOURCE_EXHAUSTED|RATE_LIMIT_EXCEEDED|RATE_LIMITED|STREAM_IDLE_TIMEOUT|NETWORK_ERROR|TIMEOUT|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|UND_ERR_SOCKET|5\d\d\b.*|429\b.*)/i;
const TRANSIENT_MESSAGE =
  /(?:(?:^|\b(?:http|status|code|error)\s*[:=]?\s*)(?:500|502|503|504|529)\b|\b(?:bad gateway|service unavailable|gateway timeout|internal server error|overloaded|too many requests|rate limit|stream idle timeout|network issue|unexpected eof|connection reset|broken pipe|tls handshake timeout|i\/o timeout|context deadline exceeded|socket hang up|temporarily unavailable|event stream closed unexpectedly|stream ended without)\b)/i;

const TRANSIENT_NOT_FOUND_CODE = /^(?:NOT_FOUND|404(?:\b|\s).*)$/i;

const GENERIC_400_CODE = /^(?:INVALID_ARGUMENT|400|API_ERROR_400|BAD_REQUEST|400\b.*)$/i;
const EXPLICIT_HTTP_400_MESSAGE =
  /(?:^|\b(?:http|status|code|error)\s*[:=]?\s*)400\b|\b(?:invalid_argument|bad_request)\b/i;
const EXPLICIT_VALIDATION_400_MESSAGE =
  /\b(?:invalid value for|managed requirements do not allow|goal objective must|missing required|unknown parameter|unrecognized field|unsupported parameter|unsupported model|unsupported media|unsupported mime|unsupported file|invalid image|invalid json|malformed|badly formed|invalid base64|invalid parameter|invalid tool|unknown tool|field required|does not match|out of range|model\s+[^\s,;]+\s+(?:not found|not supported|does not exist|is invalid)|invalid model|schema validation|must be (?:a|an|one of|at most|at least|non-empty)|expected (?:string|number|boolean|array|object)|cannot be empty)\b/i;
const GENERIC_OPAQUE_PROVIDER_400_MESSAGE =
  /^(?:(?:(?:invalid_argument|bad_request|bad request)\s*(?:\(code\s+400\))?\s*[:,-]?\s*)?(?:request contains an invalid argument\.?|invalid argument\.?|bad request\.?|provider turn failed\.?|provider error\.?|antigravity stopped this turn because of an error\.?)|error\s+400,\s*message:\s*request contains an invalid argument\.?(?:,\s*status:\s*invalid_argument)?|api error:?\s*400(?:\s*(?:bad request|invalid_argument|invalid argument))?\.?)$/i;

function computeRetryAfterMs(resetAt: string | null | undefined, nowMs: number): number | null {
  if (resetAt == null) return null;
  const parsed = Date.parse(resetAt);
  if (!Number.isFinite(parsed)) return null;
  const delta = parsed - nowMs;
  if (delta <= 0) return MIN_INLINE_RETRY_AFTER_MS;
  return delta;
}

/**
 * Classifies a provider failure into hard_reject, context_overflow,
 * suspected_state_jitter, or transient_transport_or_rate_limit.
 */
export function classifyProviderFailure(
  input: ClassifyProviderFailureInput,
): RuntimeRecoveryClassification {
  const { failure, threadDisposition, hadProgress, isScheduledRun, nowMs } = input;
  const code = failure.code?.trim() ?? "";
  const message = failure.message.trim();

  // Periodic background tasks wait for their next scheduled cycle instead of retrying in place.
  if (isScheduledRun) {
    return {
      category: "hard_reject",
      reason: "scheduled_task_wait_next_cycle",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  // 1. Deterministic hard rejections (checked first so they can never be misclassified as retryable).
  if (
    failure.class === "permission_error" ||
    failure.verificationUrl !== undefined ||
    AUTH_OR_PERMISSION_CODE.test(code) ||
    AUTH_OR_PERMISSION_MESSAGE.test(message)
  ) {
    return {
      category: "hard_reject",
      reason: "auth_or_permission_denied",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  if (BILLING_OR_BALANCE_CODE.test(code) || BILLING_OR_BALANCE_MESSAGE.test(message)) {
    return {
      category: "hard_reject",
      reason: "insufficient_balance_or_billing",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  if (SAFETY_REFUSAL_CODE.test(code) || SAFETY_REFUSAL_MESSAGE.test(message)) {
    return {
      category: "hard_reject",
      reason: "safety_or_policy_refusal",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  if (failure.class === "validation_error") {
    return {
      category: "hard_reject",
      reason: "explicit_validation_error",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  // 2. Context overflow (check before generic 400 because Antigravity/Vertex can wrap token overflows in 400 INVALID_ARGUMENT).
  if (CONTEXT_OVERFLOW_CODE.test(code) || CONTEXT_OVERFLOW_MESSAGE.test(message)) {
    const isHttp413 = HTTP_413_CODE.test(code) || HTTP_413_MESSAGE.test(message);
    return {
      category: "context_overflow",
      reason: "context_window_exceeded",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: isHttp413 || threadDisposition === "broken",
      dropAttachmentsOnCleanResume: isHttp413,
    };
  }

  // 3. Poisoned native session history (e.g. broken thinking signature or invalid encrypted content).
  if (POISONED_SESSION_CODE.test(code) || POISONED_SESSION_MESSAGE.test(message)) {
    return {
      category: "suspected_state_jitter",
      reason: "poisoned_native_history_signature",
      requiresCleanSession: true,
      retryAfterMs: null,
      skipInPlaceCompaction: true,
      dropAttachmentsOnCleanResume: false,
    };
  }

  // Respect explicit adapter-level non-retryable markers (e.g. terminal/unrecoverable errors)
  // after checking context overflow and poisoned native history above.
  if (
    failure.retryable === false &&
    !(failure.class === "usage_limit" && /429|rate.limit/i.test(code))
  ) {
    return {
      category: "hard_reject",
      reason: "adapter_marked_non_retryable",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  // 4. Rate limit vs long-window quota exhaustion.
  const retryAfterMs = computeRetryAfterMs(failure.resetAt, nowMs);
  if (failure.class === "usage_limit" || QUOTA_EXHAUSTED_CODE.test(code)) {
    const isLongQuotaExhaustion =
      (failure.class === "usage_limit" &&
        !failure.resetAt &&
        !/429|rate.limit|too many requests/i.test(`${code} ${message}`)) ||
      QUOTA_EXHAUSTED_CODE.test(code) ||
      QUOTA_EXHAUSTED_MESSAGE.test(message) ||
      (retryAfterMs !== null && retryAfterMs > MAX_INLINE_RETRY_AFTER_MS);
    if (isLongQuotaExhaustion) {
      return {
        category: "hard_reject",
        reason: "quota_exhausted_defer_to_scheduler",
        requiresCleanSession: false,
        retryAfterMs: null,
        skipInPlaceCompaction: false,
        dropAttachmentsOnCleanResume: false,
      };
    }
    return {
      category: "transient_transport_or_rate_limit",
      reason: "short_window_rate_limit",
      requiresCleanSession: false,
      retryAfterMs:
        retryAfterMs === null
          ? null
          : Math.min(Math.max(retryAfterMs, MIN_INLINE_RETRY_AFTER_MS), MAX_INLINE_RETRY_AFTER_MS),
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  // Stale-session 404s (`NOT_FOUND` + `broken` + `promptDropped`) are owned exclusively by the
  // dedicated pre-side-effect stale-session recovery path and must not fall through to mid-turn replay.
  if (
    TRANSIENT_NOT_FOUND_CODE.test(code) &&
    (threadDisposition === "broken" || input.promptDropped === true)
  ) {
    return {
      category: "hard_reject",
      reason: "stale_session_not_found_ineligible",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  // 5. Explicit 400 / INVALID_ARGUMENT / BAD_REQUEST classification runs BEFORE transient message
  // fallback so deterministic 400 validation errors mentioning words like "timeout" or "rate limit"
  // are never misclassified as transient transport failures. (Context overflow & poisoned thinking
  // signatures were already handled in steps 2 and 3 above.)
  if (EXPLICIT_VALIDATION_400_MESSAGE.test(message)) {
    return {
      category: "hard_reject",
      reason: "explicit_field_validation_400",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  const isOpaque400 =
    (GENERIC_400_CODE.test(code) &&
      (message.length === 0 || GENERIC_OPAQUE_PROVIDER_400_MESSAGE.test(message))) ||
    (failure.class === "provider_error" && GENERIC_OPAQUE_PROVIDER_400_MESSAGE.test(message));

  if (isOpaque400) {
    if (hadProgress) {
      return {
        category: "suspected_state_jitter",
        reason: "mid_turn_opaque_400",
        requiresCleanSession: threadDisposition === "broken",
        retryAfterMs: null,
        skipInPlaceCompaction: true,
        dropAttachmentsOnCleanResume: false,
      };
    }
    return {
      category: "hard_reject",
      reason: "first_packet_static_400",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  if (GENERIC_400_CODE.test(code) || EXPLICIT_HTTP_400_MESSAGE.test(message)) {
    return {
      category: "hard_reject",
      reason: "non_opaque_400_rejected",
      requiresCleanSession: false,
      retryAfterMs: null,
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  // 6. Transient transport / network / 5xx / mid-turn reusable edge 404.
  if (
    failure.class === "transport_error" ||
    TRANSIENT_HTTP_OR_GRPC_CODE.test(code) ||
    TRANSIENT_MESSAGE.test(message) ||
    (hadProgress && threadDisposition === "reusable" && TRANSIENT_NOT_FOUND_CODE.test(code))
  ) {
    return {
      category: "transient_transport_or_rate_limit",
      reason:
        failure.class === "transport_error"
          ? "transport_stream_interrupted"
          : "transient_upstream_error",
      requiresCleanSession: false,
      retryAfterMs:
        retryAfterMs === null
          ? null
          : Math.min(Math.max(retryAfterMs, MIN_INLINE_RETRY_AFTER_MS), MAX_INLINE_RETRY_AFTER_MS),
      skipInPlaceCompaction: false,
      dropAttachmentsOnCleanResume: false,
    };
  }

  // Default fail-closed: unknown non-retryable failures stop immediately rather than looping blindly.
  if (failure.retryable === true && hadProgress) {
    return {
      category: "suspected_state_jitter",
      reason: "mid_turn_retryable_provider_error",
      requiresCleanSession: threadDisposition === "broken",
      retryAfterMs: null,
      skipInPlaceCompaction: true,
      dropAttachmentsOnCleanResume: false,
    };
  }

  return {
    category: "hard_reject",
    reason: "non_retryable_provider_failure",
    requiresCleanSession: false,
    retryAfterMs: null,
    skipInPlaceCompaction: false,
    dropAttachmentsOnCleanResume: false,
  };
}

/**
 * Unwraps nested wrapper errors (such as ProviderAdapterTurnStartError -> HTTP/RPC error)
 * to extract underlying HTTP status/code/message/retryable metadata for accurate classification
 * without leaking unredacted secrets.
 */
export function extractFailureFromCause(
  rawCause: unknown,
  fallbackMessage = "Provider turn failed.",
): OrchestrationV2ProviderFailure {
  const visited = new WeakSet<object>();
  const collectedCodes: Array<string> = [];
  const state: {
    message: string | null;
    retryable: boolean | null;
  } = {
    message: null,
    retryable: null,
  };
  let resetAt: string | null = null;
  let extractedClass: OrchestrationV2ProviderFailure["class"] = "provider_error";

  const inspectNode = (node: unknown, depth: number): void => {
    if (depth > 8 || node == null) return;
    if (Cause.isCause(node)) {
      inspectNode(Cause.squash(node), depth + 1);
      return;
    }
    if (typeof node === "string") {
      const trimmed = node.trim();
      if (state.message === null && trimmed.length > 0) {
        state.message = trimmed;
      }
      return;
    }
    if (typeof node !== "object") return;
    if (visited.has(node)) return;
    visited.add(node);

    const record = node as Record<string, unknown>;
    // Inspect nested `cause` / `error` / `response` / `data` first so inner HTTP status/code is captured.
    if ("cause" in record && record.cause !== undefined) {
      inspectNode(record.cause, depth + 1);
    }
    if ("error" in record && record.error !== undefined && typeof record.error === "object") {
      inspectNode(record.error, depth + 1);
    }
    if (
      "response" in record &&
      record.response !== undefined &&
      typeof record.response === "object"
    ) {
      inspectNode(record.response, depth + 1);
    }
    if ("data" in record && record.data !== undefined && typeof record.data === "object") {
      inspectNode(record.data, depth + 1);
    }

    for (const key of [
      "status",
      "statusCode",
      "httpStatus",
      "httpStatusCode",
      "code",
      "errorCode",
    ] as const) {
      const val = record[key];
      if (typeof val === "number" && Number.isFinite(val)) {
        collectedCodes.push(String(val));
      } else if (typeof val === "string" && val.trim().length > 0) {
        collectedCodes.push(val.trim());
      }
    }
    if (typeof record.resetAt === "string" && Number.isFinite(Date.parse(record.resetAt)))
      resetAt = record.resetAt;
    if (record.class === "usage_limit" || record.class === "transport_error")
      extractedClass = record.class;
    if (state.retryable === null && typeof record.retryable === "boolean") {
      state.retryable = record.retryable;
    }
    if (state.message === null) {
      for (const key of ["errorMessage", "detail", "message"] as const) {
        const val = record[key];
        if (typeof val === "string" && val.trim().length > 0) {
          state.message = val.trim();
          break;
        }
      }
    }
  };

  inspectNode(rawCause, 0);

  // Prioritize explicit hard-reject auth/billing codes (401/402/403) over generic inner error codes,
  // then explicit HTTP status codes (4xx/5xx), then the first extracted code.
  const selectedCode =
    collectedCodes.find(
      (candidate) =>
        AUTH_OR_PERMISSION_CODE.test(candidate) || BILLING_OR_BALANCE_CODE.test(candidate),
    ) ??
    collectedCodes.find(
      (candidate) =>
        HTTP_413_CODE.test(candidate) ||
        /^(?:400|404|408|429|5\d\d|API_ERROR_\d{3}|HTTP_\d{3})$/i.test(candidate),
    ) ??
    collectedCodes[0] ??
    null;

  const normalizedCode = selectedCode?.trim() ?? "";
  if (AUTH_OR_PERMISSION_CODE.test(normalizedCode)) {
    extractedClass = "permission_error";
  } else if (/429|RATE_LIMIT|QUOTA_EXHAUSTED|USAGE_LIMIT/i.test(normalizedCode)) {
    extractedClass = "usage_limit";
  } else if (
    /^(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|UND_ERR_SOCKET|STREAM_IDLE_TIMEOUT|NETWORK_ERROR)$/i.test(
      normalizedCode,
    )
  ) {
    extractedClass = "transport_error";
  }

  return makeProviderFailure({
    cause: rawCause,
    class: extractedClass,
    code: selectedCode,
    message: redactSensitiveText(state.message ?? fallbackMessage),
    retryable: state.retryable,
    resetAt,
  });
}

/**
 * Computes exponential backoff delay with +/-20% jitter (approx 2s / 5s / 10s).
 * When a transient 429 carries a bounded Retry-After, honors that value directly.
 */
export function computeRecoveryDelayMs(input: {
  readonly category: RuntimeRecoveryCategory;
  readonly attemptIndex: number;
  readonly retryAfterMs: number | null;
  /** Random sample in [0, 1); injectable for deterministic unit tests. */
  readonly random?: number | undefined;
}): number {
  if (input.category === "hard_reject") return 0;
  if (input.retryAfterMs !== null && input.retryAfterMs > 0) {
    return Math.min(
      Math.max(Math.round(input.retryAfterMs), MIN_INLINE_RETRY_AFTER_MS),
      MAX_INLINE_RETRY_AFTER_MS,
    );
  }
  const base: number =
    input.category === "transient_transport_or_rate_limit"
      ? (TRANSIENT_BACKOFF_BASE_MS[
          Math.min(Math.max(0, input.attemptIndex), TRANSIENT_BACKOFF_BASE_MS.length - 1)
        ] ?? 10_000)
      : input.category === "context_overflow"
        ? 1_000
        : STATE_JITTER_BACKOFF_BASE_MS;
  const sample = input.random ?? 0.5;
  const clampedSample = Math.min(Math.max(sample, 0), 1);
  const jitterFactor = 1 + (clampedSample * 2 - 1) * BACKOFF_JITTER_RATIO;
  return Math.max(250, Math.round(base * jitterFactor));
}
