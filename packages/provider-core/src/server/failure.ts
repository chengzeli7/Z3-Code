import {
  GoogleAccountVerificationUrl,
  type NodeId,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderFailureClass,
  type OrchestrationV2ProviderRetry,
  type OrchestrationV2TurnItem,
  type ProviderDriverKind,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";

import * as IdAllocator from "./IdAllocator.ts";
import type { ProviderAdapterFailureReason } from "./ProviderAdapter.ts";
import * as Schema from "effect/Schema";

export class ContextHandoffBudgetError extends Schema.TaggedError<ContextHandoffBudgetError>()(
  "ContextHandoffBudgetError",
  {},
) {
  override get message() {
    return "The request leaves too little context for a provider handoff. Shorten the request or use a larger-context model; the current request has not been truncated.";
  }
}

export class ContextHandoffBackgroundWorkError extends Schema.TaggedError<ContextHandoffBackgroundWorkError>()(
  "ContextHandoffBackgroundWorkError",
  {},
) {
  override get message() {
    return "The target provider still has background work running. Wait for it to finish or stop it before retrying the handoff.";
  }
}

export const MAX_PROVIDER_FAILURE_MESSAGE_LENGTH = 4_096;
const MAX_PROVIDER_FAILURE_CODE_LENGTH = 128;

const DEFAULT_PROVIDER_FAILURE_MESSAGE = "Provider turn failed.";

// Gateways answer an oversized body with a 413 page; resending the same history fails identically.
const REQUEST_TOO_LARGE_STATUS = /^\s*(?:(?:API Error|Error|HTTP|status)(?:\s*:)?\s*)?413\b/iu;
const REQUEST_TOO_LARGE_REASON = /\b(?:Request Entity|Payload|Content) Too Large\b/u;
const REQUEST_TOO_LARGE_MESSAGE =
  "This thread's request is too large for the provider (HTTP 413), so retrying fails the same way. Start a fresh session with /clear, or continue in a new thread.";

const PROVIDER_FAILURE_CATEGORIES: Partial<
  Record<string, { readonly summary: string; readonly guidance: string }>
> = {
  ProviderAdapterTurnStartError: {
    summary: "The provider could not start this turn",
    guidance: "Retry the turn; if it keeps failing, check the provider setup and server logs.",
  },
  ProviderAdapterEventStreamError: {
    summary: "The provider event stream closed unexpectedly",
    guidance: "Retry the turn; if it keeps failing, check the provider and server logs.",
  },
  ProviderAdapterOpenSessionError: {
    summary: "The provider session could not be opened",
    guidance: "Check that the provider is installed and signed in, then retry the turn.",
  },
  ProviderAdapterResumeThreadError: {
    summary: "The provider conversation could not be resumed",
    guidance: "Retry the turn; if it keeps failing, check the provider and server logs.",
  },
};

// macOS privacy protection (TCC) refuses a CLI the project folder with EPERM.
const PERMISSION_DENIED_OUTPUT = /\bEPERM\b|Operation not permitted/u;

/**
 * What to do after a provider CLI exits on its own. Only recognises the
 * output; the output itself stays out of the message.
 */
export function providerProcessExitGuidance(output: unknown): string {
  return typeof output === "string" && PERMISSION_DENIED_OUTPUT.test(output)
    ? "It was denied access to a file or folder (EPERM). On macOS, allow T3 Code under System Settings > Privacy & Security > Files and Folders, or move the project out of Desktop, Documents, or Downloads, then retry the turn."
    : "Check the server logs for the provider's output, then retry the turn.";
}

// codex_protocol::protocol::validate_thread_goal_objective
const CODEX_GOAL_VALIDATION_MESSAGE =
  /^goal objective must (?:not be empty|be at most \d{1,6} characters)$/u;

// OpenCode's /goal command rejecting an objective longer than it accepts.
const OPENCODE_GOAL_LENGTH_REJECTION =
  /^A goal objective is limited to \d{1,6} characters \(got \d{1,9}\)\.$/u;

// codex_config::ConstraintError::InvalidValue for a managed requirements.toml or cloud policy.
const CODEX_ACCESS_REQUIREMENT_REJECTION =
  /invalid value for `(approval_policy|sandbox_mode)`: `([A-Za-z]{1,32})(?:\([^`]{0,512}\)| \{[^`]{0,512}\})?` is not in the allowed set /u;

// Codex 0.177+ checks access against managed `allowed_permission_profiles` instead.
const CODEX_PERMISSION_PROFILE_REJECTION =
  /managed requirements do not allow `(:?[A-Za-z][\w-]{0,63})`/u;

const PROVIDER_FAILURE_REASONS: Record<ProviderAdapterFailureReason, string> = {
  previous_turn_active: "the previous turn is still running",
  attachment_unreadable: "an attachment could not be read",
};

/**
 * Walks a cause chain for curated text without reading arbitrary provider
 * defect text. `known` is the message of a domain error T3 raised itself;
 * `category` is the generic message of the innermost provider wrapper seen.
 */
function curatedCauseMessages(cause: unknown): {
  readonly known: string | undefined;
  readonly category: string | undefined;
} {
  const seen = new Set<unknown>();
  let category: (typeof PROVIDER_FAILURE_CATEGORIES)[string];
  let reason: string | undefined;
  const categoryMessage = () => {
    if (category === undefined) return undefined;
    return reason
      ? `${category.summary}: ${reason}. ${category.guidance}`
      : `${category.summary}. ${category.guidance}`;
  };
  for (let depth = 0; depth < 16 && cause != null && !seen.has(cause); depth++) {
    seen.add(cause);
    try {
      if (Cause.isCause(cause)) {
        cause = Cause.squash(cause);
        continue;
      }
      if (typeof cause !== "object") break;
      const tag = (cause as Record<string, unknown>)._tag;
      switch (tag) {
        case "ContextHandoffBudgetError":
          return { known: new ContextHandoffBudgetError().message, category: categoryMessage() };
        case "ContextHandoffBackgroundWorkError":
          return {
            known: new ContextHandoffBackgroundWorkError().message,
            category: categoryMessage(),
          };
        case "AcpModelSelectionError":
        case "ClaudeBackgroundWorkBlocksQueryReplacementError":
        case "ClaudeAppendSystemPromptFileError":
        case "ClaudeAppendSystemPromptMissingValueError":
        case "ClaudeSettingsLaunchArgError":
        case "ClaudeMcpRegistrationTimeoutError":
        case "ClaudeCodeRootRefusalError":
        case "ClaudeCodeStartupExitError":
        case "ClaudeConversationNotFoundError":
        case "CursorModelUnavailableError":
        case "CodexGoalObjectiveTooLongError":
        case "CodexAppServerUnresponsiveError":
        case "CodexAppServerRetiredError":
        case "ProviderSetupError":
        case "ProviderAdapterThreadInUseError":
        case "ProviderCompactionUnsupportedError":
          return { known: stringField(cause, "message"), category: categoryMessage() };
        case "CodexAppServerRequestError": {
          // Only Codex's fixed-shape goal validation and managed-requirements
          // text is actionable and safe to show; other request error text stays hidden.
          const rejection = stringField(cause, "message");
          if (
            (cause as Record<string, unknown>).method === "thread/goal/set" &&
            rejection !== undefined &&
            CODEX_GOAL_VALIDATION_MESSAGE.test(rejection)
          ) {
            return { known: `Codex rejected the goal: ${rejection}.`, category: categoryMessage() };
          }
          const access =
            rejection === undefined ? null : CODEX_ACCESS_REQUIREMENT_REJECTION.exec(rejection);
          if (access !== null) {
            return {
              known: `Codex's managed requirements do not allow \`${access[1]}\` \`${access[2]}\`, which this thread's access mode uses. Switch the thread to an access mode the policy allows.`,
              category: categoryMessage(),
            };
          }
          const profile =
            rejection === undefined ? null : CODEX_PERMISSION_PROFILE_REJECTION.exec(rejection);
          if (profile !== null) {
            return {
              known: `Codex's managed requirements do not allow the \`${profile[1]}\` permission profile, which this thread's access mode uses. Switch the thread to an access mode the policy allows.`,
              category: categoryMessage(),
            };
          }
          break;
        }
        case "CommandExecutionError": {
          // Only OpenCode's fixed-shape goal text is shown; other command output stays hidden.
          const rejection = stringField(cause, "message");
          if ((cause as Record<string, unknown>).command !== "goal" || rejection === undefined) {
            break;
          }
          if (OPENCODE_GOAL_LENGTH_REJECTION.test(rejection)) {
            return {
              known: `OpenCode rejected the goal: ${rejection} Shorten it and send /goal again.`,
              category: categoryMessage(),
            };
          }
          if (rejection === "No paused goal to resume.") {
            return { known: "OpenCode has no paused goal to resume.", category: categoryMessage() };
          }
          break;
        }
        case "AcpProcessExitedError":
        case "CodexAppServerProcessExitedError": {
          const exit = `provider process exited${processExitStatus(cause)}`;
          const stage = category === undefined ? `The ${exit}` : `${category.summary}: the ${exit}`;
          const guidance = providerProcessExitGuidance((cause as Record<string, unknown>).stderr);
          return {
            known: `${stage}. ${guidance}`,
            category: categoryMessage(),
          };
        }
        // ACP reserves -32000 for auth_required; the agent's own text is not shown.
        case "AcpRequestError":
          if ((cause as Record<string, unknown>).code !== -32000) break;
          return {
            known:
              "The provider needs you to sign in. Sign in from its provider settings or with its own CLI or app, then retry the turn.",
            category: categoryMessage(),
          };
        case "ContextHandoffDeliveryUncertainError":
          return {
            known:
              "T3 could not confirm whether conversation history reached the provider. Retry the turn to recover the session.",
            category: categoryMessage(),
          };
        case "ProviderAdapterProtocolError": {
          const typedReason = (cause as Record<string, unknown>).reason;
          if (
            category !== undefined &&
            typeof typedReason === "string" &&
            Object.hasOwn(PROVIDER_FAILURE_REASONS, typedReason)
          ) {
            reason ??= PROVIDER_FAILURE_REASONS[typedReason as ProviderAdapterFailureReason];
          }
          break;
        }
      }
      if (typeof tag === "string" && Object.hasOwn(PROVIDER_FAILURE_CATEGORIES, tag)) {
        category = PROVIDER_FAILURE_CATEGORIES[tag];
        reason = undefined;
      }
      cause = (cause as Record<string, unknown>).cause;
    } catch {
      break;
    }
  }
  return { known: undefined, category: categoryMessage() };
}

// Only the structured status; stderr and the spawner cause can carry provider output.
function processExitStatus(exited: object): string {
  const { signal, code } = exited as Record<string, unknown>;
  if (typeof signal === "string" && /^SIG[A-Z0-9]{1,16}$/u.test(signal)) {
    return ` after signal ${signal}`;
  }
  return typeof code === "number" && Number.isSafeInteger(code) ? ` with code ${code}` : "";
}

/**
 * The curated message of a domain error in a failure's cause chain, if any.
 * Callers that pass their own `message` to `makeProviderFailure` check it
 * first, so a known reason is not hidden behind a wrapper's text.
 */
export function knownProviderFailureMessage(cause: unknown): string | undefined {
  return curatedCauseMessages(cause).known;
}

function stringField(value: unknown, key: "message" | "code"): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    const candidate = (value as Record<string, unknown>)[key];
    return typeof candidate === "string" ? candidate : undefined;
  } catch {
    return undefined;
  }
}

const SENSITIVE_KEY_VALUE_PATTERN =
  /((?<![\w-])[\w-]*(?:access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|set-cookie|credential|password|passwd|private[_-]?key|secret|session[_-]?token|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&'"]+)/giu;
const SENSITIVE_JSON_FIELD_PATTERN =
  /(["'][\w-]*(?:access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|set-cookie|credential|password|passwd|private[_-]?key|secret|session[_-]?token|token)["']\s*:\s*["'])[^"']*(["'])/giu;
const SENSITIVE_CLI_FLAG_VALUE_PATTERN =
  /((?:^|[\s(])(?:--[\w-]*(?:token|api[-_]?key|secret|password|passwd|auth|credential|cookie|webhook|sign|bearer)|--user|-u)(?:\s+|=))(?:"[^"]*"|'[^']*'|[^\s;&|]+)/giu;
const SENSITIVE_HEADER_QUOTED_PATTERN =
  /((?:^|\s)(?:-H|--header)(?:\s+|=)(["']))([^"']*(?:auth|token|key|secret|cookie|session|credential|sign|bearer|password)[^"':]*\s*:\s*)[^"']*\2/giu;
const SENSITIVE_HEADER_UNQUOTED_PATTERN =
  /((?:^|\s)(?:-H|--header)(?:\s+|=)[^\s"'=]*(?:auth|token|key|secret|cookie|session|credential|sign|bearer|password)[^\s"'=:]*\s*:\s*)[^\s;&|]+/giu;
const BEARER_OR_BASIC_PATTERN = /\b(Bearer|Basic)\s+[^\s,;"']+/giu;
const COOKIE_HEADER_PATTERN = /\b(Cookie|Set-Cookie)\s*:\s*[^\r\n"']+/giu;
const KNOWN_TOKEN_PREFIX_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|lin_api_[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/gu;
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/giu;

function redactUrl(match: string): string {
  const trailing = /[),.;!?]+$/u.exec(match)?.[0] ?? "";
  const candidate = trailing.length === 0 ? match : match.slice(0, -trailing.length);
  try {
    const url = new URL(candidate);
    const hasPathOrExtra =
      (url.pathname.length > 0 && url.pathname !== "/") ||
      url.search.length > 0 ||
      url.hash.length > 0;
    const redacted = hasPathOrExtra
      ? `${url.protocol}//${url.host}/[REDACTED_PATH]`
      : `${url.protocol}//${url.host}`;
    return `${redacted}${trailing}`;
  } catch {
    return "[REDACTED_URL]";
  }
}

function replaceUnsafeControlCharacters(value: string): string {
  const sanitized: Array<string> = [];
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    sanitized.push(
      codePoint <= 0x08 ||
        (codePoint >= 0x0b && codePoint <= 0x0c) ||
        (codePoint >= 0x0e && codePoint <= 0x1f) ||
        codePoint === 0x7f
        ? " "
        : character,
    );
  }
  return sanitized.join("");
}

/**
 * Shared credential/secret sanitizer used across provider failures, handoffs,
 * recovery logs, and diagnostic evidence. Strips URL paths/query/credentials,
 * CLI token flags, auth headers, cookies, JSON secrets, and known token prefixes.
 */
export function redactSensitiveText(value: string): string {
  return replaceUnsafeControlCharacters(value)
    .replace(URL_PATTERN, redactUrl)
    .replace(SENSITIVE_HEADER_QUOTED_PATTERN, "$1$3[REDACTED]$2")
    .replace(SENSITIVE_HEADER_UNQUOTED_PATTERN, "$1[REDACTED]")
    .replace(SENSITIVE_CLI_FLAG_VALUE_PATTERN, "$1[REDACTED]")
    .replace(BEARER_OR_BASIC_PATTERN, "$1 [REDACTED]")
    .replace(COOKIE_HEADER_PATTERN, "$1: [REDACTED]")
    .replace(SENSITIVE_JSON_FIELD_PATTERN, "$1[REDACTED]$2")
    .replace(SENSITIVE_KEY_VALUE_PATTERN, "$1[REDACTED]")
    .replace(KNOWN_TOKEN_PREFIX_PATTERN, "[REDACTED]");
}

function redactProviderFailureText(value: string): string {
  return redactSensitiveText(value).trim();
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function boundedText(value: string, maxLength: number): string {
  const redacted = redactProviderFailureText(value);
  if (redacted.length <= maxLength) return redacted;
  const limit = Math.max(0, maxLength - 1);
  let prefix = "";
  for (const { segment } of graphemeSegmenter.segment(redacted)) {
    if (prefix.length + segment.length > limit) break;
    prefix += segment;
  }
  return `${prefix}…`;
}

const decodeVerificationUrl = Schema.decodeUnknownOption(GoogleAccountVerificationUrl);

export function makeProviderFailure(input: {
  readonly cause?: unknown;
  readonly message?: string | undefined;
  readonly code?: string | null | undefined;
  readonly class?: OrchestrationV2ProviderFailureClass;
  readonly retryable?: boolean | null;
  readonly resetAt?: string | null;
  readonly verificationUrl?: unknown;
}): OrchestrationV2ProviderFailure {
  const curated = curatedCauseMessages(input.cause);
  const requestTooLarge =
    input.message !== undefined &&
    (REQUEST_TOO_LARGE_STATUS.test(input.message) || REQUEST_TOO_LARGE_REASON.test(input.message));
  const rawMessage = requestTooLarge
    ? REQUEST_TOO_LARGE_MESSAGE
    : (input.message ?? curated.known ?? curated.category ?? DEFAULT_PROVIDER_FAILURE_MESSAGE);
  const message = boundedText(rawMessage, MAX_PROVIDER_FAILURE_MESSAGE_LENGTH);
  const rawCode = input.code ?? stringField(input.cause, "code") ?? null;
  const code =
    rawCode === null ? null : boundedText(rawCode, MAX_PROVIDER_FAILURE_CODE_LENGTH) || null;
  const verificationUrl = Option.getOrUndefined(decodeVerificationUrl(input.verificationUrl));

  return {
    class: input.class ?? "unknown",
    message: message || DEFAULT_PROVIDER_FAILURE_MESSAGE,
    code,
    retryable: requestTooLarge ? false : (input.retryable ?? null),
    ...(input.class === "usage_limit" &&
    input.resetAt != null &&
    Number.isFinite(Date.parse(input.resetAt))
      ? { resetAt: DateTime.formatIso(DateTime.makeUnsafe(input.resetAt)) }
      : {}),
    ...(verificationUrl === undefined ? {} : { verificationUrl }),
  };
}

export function makeProviderFailureTurnItem(input: {
  // Defaults to the turn's single failure row.
  readonly id?: TurnItemId;
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly nodeId: NodeId | null;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly itemOrdinal: number;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly retry?: OrchestrationV2ProviderRetry;
  readonly retryStartedAt?: DateTime.Utc;
  readonly occurredAt: DateTime.Utc;
}): Extract<OrchestrationV2TurnItem, { readonly type: "error" }> {
  return {
    id:
      input.id ??
      IdAllocator.derive.turnItemFromProviderItem({
        driver: input.driver,
        nativeItemId: `terminal-failure:${input.providerTurnId}`,
      }),
    threadId: input.threadId,
    runId: input.runId,
    nodeId: input.nodeId,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.itemOrdinal,
    status: "failed",
    title: input.failure.class === "usage_limit" ? "Usage limit reached" : "Provider error",
    startedAt: input.retryStartedAt ?? input.occurredAt,
    completedAt: input.occurredAt,
    updatedAt: input.occurredAt,
    type: "error",
    failure: input.failure,
    ...(input.retry === undefined ? {} : { retry: input.retry }),
  };
}

/**
 * Longest a provider retry may run before the adapter fails the turn. Codex counts
 * the whole retry window; Claude counts silence since the latest attempt, since a
 * hung request can take minutes per attempt and its CLI bounds quick failures.
 */
export const PROVIDER_RETRY_BUDGET_MS = 10 * 60 * 1000;

export function makeProviderRetryTurnItem(input: {
  readonly id?: TurnItemId;
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly nodeId: NodeId | null;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly itemOrdinal: number;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly retry: OrchestrationV2ProviderRetry;
  readonly status: Extract<
    OrchestrationV2TurnItem["status"],
    "running" | "completed" | "failed" | "interrupted" | "cancelled"
  >;
  readonly startedAt: DateTime.Utc;
  readonly updatedAt: DateTime.Utc;
}): Extract<OrchestrationV2TurnItem, { readonly type: "error" }> {
  const completed = input.status !== "running";
  let title = "Provider retry";
  if (input.status === "completed") {
    title = "Provider recovered";
  } else if (input.status === "failed") {
    title = input.failure.class === "usage_limit" ? "Usage limit reached" : "Provider error";
  } else if (input.status === "interrupted" || input.status === "cancelled") {
    title = "Provider retry stopped";
  }
  return {
    id:
      input.id ??
      IdAllocator.derive.turnItemFromProviderItem({
        driver: input.driver,
        nativeItemId: `terminal-failure:${input.providerTurnId}`,
      }),
    threadId: input.threadId,
    runId: input.runId,
    nodeId: input.nodeId,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.itemOrdinal,
    status: input.status,
    title,
    startedAt: input.startedAt,
    completedAt: completed ? input.updatedAt : null,
    updatedAt: input.updatedAt,
    type: "error",
    failure: input.failure,
    retry: input.retry,
  };
}

const HTTP_STATUS_BANNER_ONLY =
  /^HTTP\s+\d{3}(?:\s+(?:Bad Request|Unauthorized|Forbidden|Not Found|Request Timeout|Conflict|Gone|Payload Too Large|Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout))?\.?$/i;
const NETWORK_ISSUE_BANNER_ONLY =
  /^There was a network issue connecting to the server,\s*please try again\.?$/i;
const EXECUTOR_ERROR_PREFIX =
  /^(?:Agent execution terminated due to error\.?(?:\s*[:-]\s*|\s+)|agent executor error:\s*)/i;
const GRPC_STATUS_PREFIX = /^[A-Z][A-Z0-9_]*\s*\(code\s+\d{3}\):\s*/;
const API_ERROR_LINE =
  /^(?:API\s+)?Error\s+\d{3},\s*Message:\s*([^\n]+),\s*Status:\s*([^\n]+?)(?:,\s*Details:\s*\[[^\n]*\])?\.?$/i;
const ERROR_JSON_SUFFIX = /\n+\s*\{[\s\S]*"error"\s*:[\s\S]*\}\s*$/;
const HTTP_STATUS_LINE_SUFFIX = /\n+\s*HTTP\s+\d{3}\b[^\n]*$/i;

/**
 * Returns true when emitted assistant text is empty or solely a provider error banner
 * (e.g. Antigravity echoing an upstream error before ending the turn), rather than
 * substantive model output.
 */
export function isPureProviderErrorNotice(
  text: string,
  failure: Pick<OrchestrationV2ProviderFailure, "message" | "code">,
): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  const failureMessage = failure.message.trim();
  const code = failure.code?.trim();
  const matchesFailure = (candidate: string): boolean => {
    const value = candidate.trim();
    if (value.length === 0) return false;
    if (failureMessage.length > 0 && value === failureMessage) return true;
    if (code && failureMessage.length > 0 && value === `${code}: ${failureMessage}`) return true;
    if (HTTP_STATUS_BANNER_ONLY.test(value) || NETWORK_ISSUE_BANNER_ONLY.test(value)) return true;
    return false;
  };
  if (matchesFailure(trimmed)) return true;

  let body = trimmed.replace(ERROR_JSON_SUFFIX, "").trim();
  body = body.replace(HTTP_STATUS_LINE_SUFFIX, "").trim();
  if (matchesFailure(body)) return true;
  if (/^Agent execution terminated due to error\.?$/i.test(body)) return true;

  let stripped = body;
  let changed = true;
  while (changed) {
    changed = false;
    const nextExecutor = stripped.replace(EXECUTOR_ERROR_PREFIX, "").trim();
    if (nextExecutor !== stripped) {
      stripped = nextExecutor;
      changed = true;
    }
    const nextGrpc = stripped.replace(GRPC_STATUS_PREFIX, "").trim();
    if (nextGrpc !== stripped) {
      stripped = nextGrpc;
      changed = true;
    }
  }
  if (stripped !== body) {
    if (stripped.length === 0 || matchesFailure(stripped)) return true;
    const apiMatch = API_ERROR_LINE.exec(stripped);
    if (apiMatch !== null && matchesFailure(apiMatch[1]!)) return true;
  }
  const directApiMatch = API_ERROR_LINE.exec(body);
  if (directApiMatch !== null && matchesFailure(directApiMatch[1]!)) return true;
  return false;
}

/** Matches gRPC NOT_FOUND and HTTP 404 status lines consistently across adapters and run execution. */
export function isStaleSessionNotFoundCode(code: string | null | undefined): boolean {
  if (code == null) return false;
  const normalized = code.trim().toUpperCase();
  return normalized === "NOT_FOUND" || /^404(?:\b|\s)/.test(normalized);
}
