import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, type OrchestrationV2ProviderFailure } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  MAX_INLINE_RETRY_AFTER_MS,
  classifyProviderFailure,
  computeRecoveryDelayMs,
  extractFailureFromCause,
} from "./RuntimeRecoveryClassifier.ts";

const ANTIGRAVITY = ProviderDriverKind.make("antigravity");
const CODEX = ProviderDriverKind.make("codex");
const CLAUDE = ProviderDriverKind.make("claude");
const NOW_MS = Date.parse("2026-12-16T10:00:00.000Z");

const failure = (
  overrides: Partial<OrchestrationV2ProviderFailure> & { readonly message: string },
): OrchestrationV2ProviderFailure => ({
  class: "provider_error",
  code: null,
  retryable: null,
  ...overrides,
});

describe("RuntimeRecoveryClassifier", () => {
  it("classifies transport drops, 5xx, and short-window 429 as transient_transport_or_rate_limit", () => {
    const streamDrop = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        class: "transport_error",
        code: "STREAM_IDLE_TIMEOUT",
        message: "Antigravity timed out waiting for a response from the server.",
        retryable: true,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(streamDrop.category, "transient_transport_or_rate_limit");

    const badGateway = classifyProviderFailure({
      driver: CODEX,
      failure: failure({
        code: "502 Bad Gateway",
        message: "Bad Gateway: Failed to connect to backend API",
        retryable: true,
      }),
      threadDisposition: "reusable",
      hadProgress: false,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(badGateway.category, "transient_transport_or_rate_limit");

    const short429 = classifyProviderFailure({
      driver: CLAUDE,
      failure: failure({
        class: "usage_limit",
        code: "api_error_429",
        message: "Claude API rate limit reached. Try again later.",
        retryable: true,
        resetAt: DateTime.formatIso(DateTime.makeUnsafe(NOW_MS + 12_000)),
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(short429.category, "transient_transport_or_rate_limit");
    assert.equal(short429.retryAfterMs, 12_000);
  });

  it("defers long-window quota exhaustion to scheduler instead of retrying inline", () => {
    const quota = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        class: "usage_limit",
        code: "QUOTA_EXHAUSTED",
        message: "You have reached your Antigravity quota for this period.",
        retryable: true,
        resetAt: DateTime.formatIso(DateTime.makeUnsafe(NOW_MS + 3_600_000)),
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(quota.category, "hard_reject");
    assert.equal(quota.reason, "quota_exhausted_defer_to_scheduler");

    const longRateLimit = classifyProviderFailure({
      driver: CLAUDE,
      failure: failure({
        class: "usage_limit",
        code: "api_error_429",
        message: "Claude API rate limit reached.",
        retryable: true,
        resetAt: DateTime.formatIso(
          DateTime.makeUnsafe(NOW_MS + MAX_INLINE_RETRY_AFTER_MS + 5_000),
        ),
      }),
      threadDisposition: "reusable",
      hadProgress: false,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(longRateLimit.category, "hard_reject");
  });

  it("distinguishes mid-turn opaque 400 state jitter from first-packet static 400 and explicit field validation", () => {
    const midTurnOpaque400 = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        code: "INVALID_ARGUMENT",
        message: "Request contains an invalid argument.",
        retryable: true,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(midTurnOpaque400.category, "suspected_state_jitter");
    assert.isFalse(midTurnOpaque400.requiresCleanSession);

    const firstPacketStatic400 = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        code: "INVALID_ARGUMENT",
        message: "Request contains an invalid argument.",
        retryable: null,
      }),
      threadDisposition: "reusable",
      hadProgress: false,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(firstPacketStatic400.category, "hard_reject");
    assert.equal(firstPacketStatic400.reason, "first_packet_static_400");

    const explicitField400 = classifyProviderFailure({
      driver: CODEX,
      failure: failure({
        code: "INVALID_ARGUMENT",
        message: "missing required parameter: model",
        retryable: null,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(explicitField400.category, "hard_reject");
    assert.equal(explicitField400.reason, "explicit_field_validation_400");

    const specificDescriptive400 = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        code: "INVALID_ARGUMENT",
        message: "Invalid image format: webp is not supported by this endpoint.",
        retryable: null,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(specificDescriptive400.category, "hard_reject");

    // Non-allowlisted 400 with retryable: true mid-turn MUST still be hard-rejected before generic retryable fallback.
    const nonOpaqueRetryable400 = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        code: "INVALID_ARGUMENT",
        message: "Custom client constraint violated on request payload.",
        retryable: true,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(nonOpaqueRetryable400.category, "hard_reject");
    assert.equal(nonOpaqueRetryable400.reason, "non_opaque_400_rejected");

    const wrappedOpaque400 = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        code: "INVALID_ARGUMENT",
        message: "INVALID_ARGUMENT (code 400): Request contains an invalid argument.",
        retryable: true,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(wrappedOpaque400.category, "suspected_state_jitter");

    const unrelatedNumbersMessage = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        code: "CUSTOM_ERROR",
        message: "Processed 500 items up to line 401 before stopping.",
        retryable: false,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(unrelatedNumbersMessage.category, "hard_reject");
    assert.equal(unrelatedNumbersMessage.reason, "adapter_marked_non_retryable");

    const poisonedSignature = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        code: "INVALID_THINKING_SIGNATURE",
        message: "Antigravity's saved conversation can no longer be sent to the model.",
        retryable: true,
      }),
      threadDisposition: "broken",
      hadProgress: false,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(poisonedSignature.category, "suspected_state_jitter");
    assert.isTrue(poisonedSignature.requiresCleanSession);
    assert.isFalse(poisonedSignature.dropAttachmentsOnCleanResume);
  });

  it("classifies context overflow across Antigravity, Claude, Codex, and HTTP 413", () => {
    const claudeTooLong = classifyProviderFailure({
      driver: CLAUDE,
      failure: failure({
        message: "Claude stopped: the prompt exceeds the model's context window.",
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(claudeTooLong.category, "context_overflow");
    assert.isFalse(claudeTooLong.skipInPlaceCompaction);
    assert.isFalse(claudeTooLong.dropAttachmentsOnCleanResume);

    const http413 = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        code: "413",
        message: "This thread's request is too large for the provider (HTTP 413).",
        retryable: false,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(http413.category, "context_overflow");
    assert.isTrue(http413.skipInPlaceCompaction);
    assert.isTrue(http413.dropAttachmentsOnCleanResume);

    const apiError413 = classifyProviderFailure({
      driver: CLAUDE,
      failure: failure({
        code: "API_ERROR_413",
        message: "Request too large.",
        retryable: false,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(apiError413.category, "context_overflow");
    assert.isTrue(apiError413.skipInPlaceCompaction);
    assert.isTrue(apiError413.dropAttachmentsOnCleanResume);

    // Body text mentioning "413 tokens" MUST NOT be mistaken for HTTP 413 payload too large.
    const tokenCount413 = classifyProviderFailure({
      driver: CLAUDE,
      failure: failure({
        code: "CONTEXT_LENGTH_EXCEEDED",
        message: "Prompt exceeds maximum context length by 413 tokens.",
        retryable: true,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(tokenCount413.category, "context_overflow");
    assert.isFalse(tokenCount413.skipInPlaceCompaction);
    assert.isFalse(tokenCount413.dropAttachmentsOnCleanResume);

    // Deterministic 400 mentioning "timeout" must be rejected BEFORE transient fallback.
    const validation400WithTimeoutWord = classifyProviderFailure({
      driver: CODEX,
      failure: failure({
        code: "400",
        message: "Invalid timeout parameter: request timeout must be positive.",
        retryable: true,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: false,
      nowMs: NOW_MS,
    });
    assert.equal(validation400WithTimeoutWord.category, "hard_reject");
  });

  it("extracts nested HTTP status/code from wrapped start errors while redacting secrets", () => {
    const wrapped503 = extractFailureFromCause({
      _tag: "ProviderAdapterTurnStartError",
      cause: { status: 503, message: "Service Unavailable" },
    });
    assert.equal(wrapped503.code, "503");
    assert.equal(
      classifyProviderFailure({
        driver: ANTIGRAVITY,
        failure: wrapped503,
        threadDisposition: "reusable",
        hadProgress: true,
        isScheduledRun: false,
        nowMs: NOW_MS,
      }).category,
      "transient_transport_or_rate_limit",
    );

    const wrapped401 = extractFailureFromCause({
      _tag: "ProviderAdapterTurnStartError",
      cause: {
        statusCode: 401,
        message:
          "Unauthorized for https://open.feishu.cn/open-apis/bot/v2/hook/sec-leak-999 --token leaked_tok",
      },
    });
    assert.equal(wrapped401.code, "401");
    assert.notInclude(wrapped401.message, "sec-leak-999");
    assert.notInclude(wrapped401.message, "leaked_tok");
    assert.equal(
      classifyProviderFailure({
        driver: ANTIGRAVITY,
        failure: wrapped401,
        threadDisposition: "reusable",
        hadProgress: true,
        isScheduledRun: false,
        nowMs: NOW_MS,
      }).category,
      "hard_reject",
    );

    // Explicit 403 nested under `data.httpStatusCode` must win over generic outer/inner `INTERNAL` code.
    const wrappedData403 = extractFailureFromCause({
      _tag: "ProviderAdapterTurnStartError",
      code: "INTERNAL",
      cause: {
        code: "INTERNAL",
        data: { httpStatusCode: 403, message: "Forbidden by policy" },
      },
    });
    assert.equal(wrappedData403.code, "403");
    assert.equal(
      classifyProviderFailure({
        driver: ANTIGRAVITY,
        failure: wrappedData403,
        threadDisposition: "reusable",
        hadProgress: true,
        isScheduledRun: false,
        nowMs: NOW_MS,
      }).category,
      "hard_reject",
    );
  });

  it("hard rejects 401/403, 402 billing, safety refusals, and scheduled periodic tasks", () => {
    for (const candidate of [
      failure({ class: "permission_error", code: "401", message: "Unauthorized" }),
      failure({ code: "403", message: "PERMISSION_DENIED" }),
      failure({ code: "402", message: "Payment Required: insufficient balance" }),
      failure({ code: "SAFETY", message: "Blocked by safety policy" }),
    ]) {
      const result = classifyProviderFailure({
        driver: ANTIGRAVITY,
        failure: candidate,
        threadDisposition: "reusable",
        hadProgress: true,
        isScheduledRun: false,
        nowMs: NOW_MS,
      });
      assert.equal(result.category, "hard_reject");
    }

    const scheduled = classifyProviderFailure({
      driver: ANTIGRAVITY,
      failure: failure({
        class: "transport_error",
        code: "503",
        message: "Service Unavailable",
        retryable: true,
      }),
      threadDisposition: "reusable",
      hadProgress: true,
      isScheduledRun: true,
      nowMs: NOW_MS,
    });
    assert.equal(scheduled.category, "hard_reject");
    assert.equal(scheduled.reason, "scheduled_task_wait_next_cycle");
  });

  it("computes exponential backoff with bounded jitter and respects Retry-After", () => {
    assert.equal(
      computeRecoveryDelayMs({
        category: "transient_transport_or_rate_limit",
        attemptIndex: 0,
        retryAfterMs: null,
        random: 0.5,
      }),
      2_000,
    );
    assert.equal(
      computeRecoveryDelayMs({
        category: "transient_transport_or_rate_limit",
        attemptIndex: 1,
        retryAfterMs: null,
        random: 0.5,
      }),
      5_000,
    );
    assert.equal(
      computeRecoveryDelayMs({
        category: "transient_transport_or_rate_limit",
        attemptIndex: 2,
        retryAfterMs: null,
        random: 0.5,
      }),
      10_000,
    );
    assert.equal(
      computeRecoveryDelayMs({
        category: "transient_transport_or_rate_limit",
        attemptIndex: 0,
        retryAfterMs: 7_500,
        random: 0.9,
      }),
      7_500,
    );
  });
});
