import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

export type ExternalWriteState = "pending" | "in_progress" | "completed";

export type ExternalWriteKind =
  | "feishu_write"
  | "linear_write"
  | "git_remote_write"
  | "external_http_write"
  | "agent_outbound_write";

export interface ExternalWriteLedgerEntry {
  readonly itemId: string;
  readonly kind: ExternalWriteKind;
  readonly summary: string;
  readonly state: ExternalWriteState;
  readonly updatedAt: string;
}

export interface ExternalWriteMatch {
  readonly kind: ExternalWriteKind;
  readonly summary: string;
}

const SENSITIVE_KEY_VALUE_PATTERN =
  /((?<![\w-])[\w-]*(?:access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|set-cookie|credential|password|passwd|private[_-]?key|secret|session[_-]?token|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&'"]+)/giu;
const SENSITIVE_JSON_FIELD_PATTERN =
  /(["'][\w-]*(?:access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|set-cookie|credential|password|passwd|private[_-]?key|secret|session[_-]?token|token)["']\s*:\s*["'])[^"']*(["'])/giu;
const BEARER_OR_BASIC_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu;
const COOKIE_HEADER_PATTERN = /\b(Cookie|Set-Cookie)\s*:\s*[^\r\n]+/giu;
const KNOWN_TOKEN_PREFIX_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|lin_api_[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/gu;
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/giu;

function redactUrlForRecovery(match: string): string {
  const trailing = /[),.;!?]+$/u.exec(match)?.[0] ?? "";
  const candidate = trailing.length === 0 ? match : match.slice(0, -trailing.length);
  try {
    const url = new URL(candidate);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return `${url.toString()}${trailing}`;
  } catch {
    return "[REDACTED_URL]";
  }
}

/**
 * Strictly redacts tokens, cookies, API keys, JWTs, and URL query/credentials
 * before writing any diagnostic evidence or ledger summary to disk or prompts.
 */
export function sanitizeTextForRecovery(value: string, maxLength = 320): string {
  const sanitized = value
    .replace(URL_PATTERN, redactUrlForRecovery)
    .replace(BEARER_OR_BASIC_PATTERN, "$1 [REDACTED]")
    .replace(COOKIE_HEADER_PATTERN, "$1: [REDACTED]")
    .replace(SENSITIVE_JSON_FIELD_PATTERN, "$1[REDACTED]$2")
    .replace(SENSITIVE_KEY_VALUE_PATTERN, "$1[REDACTED]")
    .replace(KNOWN_TOKEN_PREFIX_PATTERN, "[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
  if (sanitized.length <= maxLength) return sanitized;
  return `${sanitized.slice(0, Math.max(0, maxLength - 1))}…`;
}

// Shell command matchers for non-idempotent external writes.
const LARK_CLI_WRITE =
  /\blark-cli\b[^\n]*(?:\b(?:send|reply|create|update|write|append|delete|remove|upload|share|publish|post|patch|put|set-permission|add-member|transfer)\b|\bim\s+\+messages\s+(?:send|reply)\b|\bdocs\s+\+(?:create|update)\b)/i;
const FEISHU_WEBHOOK_OR_API_WRITE =
  /\b(?:curl|wget|http|python3?|node)\b[^\n]*(?:open\.feishu\.cn|open\.larksuite\.com|feishu\.cn\/open-apis\/bot\/v2\/hook|larksuite\.com\/open-apis\/bot\/v2\/hook)/i;

const LINEAR_CLI_OR_API_WRITE =
  /(?:\blinear\b[^\n]*\b(?:create|update|delete|comment|close|assign|archive)\b|api\.linear\.app\/graphql[^\n]*mutation\b)/i;

const GIT_PUSH_WRITE = /\bgit\b(?:\s+-[^\s]+|\s+--[^\s=]+(?:=[^\s]+)?)*\s+push\b/i;
const GIT_DRY_RUN = /(?:--dry-run|-n\b)/i;
const GH_WRITE =
  /\bgh\b[^\n]*\b(?:pr\s+(?:create|merge|close|reopen|comment|review|edit|ready)|issue\s+(?:create|close|reopen|comment|edit|delete|transfer)|release\s+(?:create|delete|edit|upload)|repo\s+(?:create|delete|rename|archive)|api\b[^\n]*(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE))\b/i;
const PACKAGE_OR_CONTAINER_PUBLISH =
  /\b(?:(?:npm|pnpm|yarn|bun)\s+publish|docker\s+push|twine\s+upload|cargo\s+publish|gem\s+push)\b/i;
const EXTERNAL_HTTP_MUTATION =
  /\b(?:curl|wget)\b[^\n]*(?:(?:-X|--request)\s*(?:POST|PUT|PATCH|DELETE)\b|(?:-d|--data|--data-raw|--data-binary|-F|--form)\b)/i;
const LOCALHOST_TARGET = /\bhttps?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(?::\d+)?\b/i;

// MCP / dynamic tool name matchers.
const READ_ONLY_TOOL_PREFIX =
  /^(?:get_|list_|read_|search_|find_|fetch_|show_|inspect_|describe_|check_|query_|whoami\b|status\b|task_status\b|orchestrator_capabilities\b|t3_thread_read\b|t3_environment_links\b)/i;
const LINEAR_WRITE_TOOL =
  /(?:^|[:./_-])(?:save_issue|save_comment|delete_comment|save_project|save_document|share_document|unshare_document|create_attachment|create_attachment_from_upload|delete_attachment|save_milestone|save_release|save_release_note|save_status_update|delete_status_update|save_initiative|save_issue_label|create_issue_label|retire_issue_label|restore_issue_label|save_project_label|save_diff_comment|delete_diff_comment|submit_diff_review|merge_diff|update_diff|share_issue|unshare_issue|save_home_section|save_home_pin|delete_home_resource)$/i;
const FEISHU_WRITE_TOOL =
  /(?:feishu|lark)[\w.:/-]*(?:send|reply|post|create|update|write|append|delete|upload|share|publish)/i;
const GIT_OR_PR_WRITE_TOOL =
  /(?:^|[:./_-])(?:pull_request_create|pull_request_merge|pull_request_comment|pull_request_review|pull_request_update|git_push|create_pull_request|merge_pull_request|create_release)$/i;
const AGENT_OUTBOUND_WRITE_TOOL =
  /(?:^|[:./_-])(?:t3_thread_send|t3_thread_launch|create_threads|delegate_task|send_message|t3_mcp_server_update)$/i;

export function classifyShellCommandExternalWrite(command: string): ExternalWriteMatch | null {
  const trimmed = command.trim();
  if (trimmed.length === 0) return null;
  if (LARK_CLI_WRITE.test(trimmed) || FEISHU_WEBHOOK_OR_API_WRITE.test(trimmed)) {
    return { kind: "feishu_write", summary: `shell: ${sanitizeTextForRecovery(trimmed, 160)}` };
  }
  if (LINEAR_CLI_OR_API_WRITE.test(trimmed)) {
    return { kind: "linear_write", summary: `shell: ${sanitizeTextForRecovery(trimmed, 160)}` };
  }
  if (
    (GIT_PUSH_WRITE.test(trimmed) && !GIT_DRY_RUN.test(trimmed)) ||
    GH_WRITE.test(trimmed) ||
    PACKAGE_OR_CONTAINER_PUBLISH.test(trimmed)
  ) {
    return { kind: "git_remote_write", summary: `shell: ${sanitizeTextForRecovery(trimmed, 160)}` };
  }
  if (EXTERNAL_HTTP_MUTATION.test(trimmed) && !LOCALHOST_TARGET.test(trimmed)) {
    return {
      kind: "external_http_write",
      summary: `shell: ${sanitizeTextForRecovery(trimmed, 160)}`,
    };
  }
  return null;
}

export function classifyDynamicToolExternalWrite(
  toolName: string | null | undefined,
  input: unknown,
): ExternalWriteMatch | null {
  const normalized = toolName?.trim() ?? "";
  if (normalized.length === 0) return null;

  // Handle proxy tool wrappers (e.g. tool_call({ name, arguments }) or call_mcp_tool({ ServerName, ToolName }))
  if (
    (normalized === "tool_call" || normalized === "call_mcp_tool") &&
    typeof input === "object" &&
    input !== null
  ) {
    const record = input as Record<string, unknown>;
    const innerName =
      typeof record.ToolName === "string"
        ? record.ToolName
        : typeof record.name === "string"
          ? record.name
          : typeof record.tool === "string"
            ? record.tool
            : null;
    const serverPrefix =
      typeof record.ServerName === "string" && record.ServerName.trim().length > 0
        ? `${record.ServerName.trim()}:`
        : "";
    if (innerName !== null) {
      return classifyDynamicToolExternalWrite(
        `${serverPrefix}${innerName}`,
        record.Arguments ?? record.arguments,
      );
    }
  }

  const leafName = normalized.split(/[:./]/).at(-1) ?? normalized;
  if (READ_ONLY_TOOL_PREFIX.test(leafName)) return null;

  if (FEISHU_WRITE_TOOL.test(normalized)) {
    return { kind: "feishu_write", summary: `tool: ${sanitizeTextForRecovery(normalized, 120)}` };
  }
  if (LINEAR_WRITE_TOOL.test(normalized)) {
    return { kind: "linear_write", summary: `tool: ${sanitizeTextForRecovery(normalized, 120)}` };
  }
  if (GIT_OR_PR_WRITE_TOOL.test(normalized)) {
    return {
      kind: "git_remote_write",
      summary: `tool: ${sanitizeTextForRecovery(normalized, 120)}`,
    };
  }
  if (AGENT_OUTBOUND_WRITE_TOOL.test(normalized)) {
    return {
      kind: "agent_outbound_write",
      summary: `tool: ${sanitizeTextForRecovery(normalized, 120)}`,
    };
  }
  return null;
}

export function classifyTurnItemExternalWrite(
  item: OrchestrationV2TurnItem,
): ExternalWriteMatch | null {
  if (item.type === "command_execution") {
    return classifyShellCommandExternalWrite(item.input);
  }
  if (item.type === "dynamic_tool") {
    return classifyDynamicToolExternalWrite(item.toolName, item.input);
  }
  return null;
}

/**
 * Maps a turn item's lifecycle status to the minimal 3-state external write ledger:
 * - `pending`: queued/planned before execution started
 * - `in_progress`: actively running, waiting, or cut short (failed/interrupted/cancelled) once started -> outcome unknown!
 * - `completed`: definitively completed with result -> never replay
 */
export function mapTurnItemStatusToWriteState(
  status: OrchestrationV2TurnItem["status"],
  previousState?: ExternalWriteState,
): ExternalWriteState {
  if (status === "completed") return "completed";
  if (status === "pending") {
    return previousState === "in_progress" || previousState === "completed"
      ? previousState
      : "pending";
  }
  if (status === "running" || status === "waiting") return "in_progress";
  // If a write failed/interrupted/cancelled AFTER it started (in_progress), its remote effect is unknown.
  if (previousState === "completed") return "completed";
  if (previousState === "in_progress") return "in_progress";
  return "in_progress";
}

export class ExternalWriteLedger {
  private readonly entries = new Map<string, ExternalWriteLedgerEntry>();

  constructor(initialEntries?: ReadonlyArray<ExternalWriteLedgerEntry>) {
    if (initialEntries !== undefined) {
      for (const entry of initialEntries) {
        this.entries.set(entry.itemId, entry);
      }
    }
  }

  observeTurnItem(
    item: OrchestrationV2TurnItem,
    updatedAtIso: string,
  ): ExternalWriteLedgerEntry | null {
    const match = classifyTurnItemExternalWrite(item);
    if (match === null) return null;
    const previous = this.entries.get(item.id);
    const nextState = mapTurnItemStatusToWriteState(item.status, previous?.state);
    const entry: ExternalWriteLedgerEntry = {
      itemId: item.id,
      kind: match.kind,
      summary: match.summary,
      state: nextState,
      updatedAt: updatedAtIso,
    };
    this.entries.set(item.id, entry);
    return entry;
  }

  snapshot(): ReadonlyArray<ExternalWriteLedgerEntry> {
    return [...this.entries.values()];
  }

  inProgressEntries(): ReadonlyArray<ExternalWriteLedgerEntry> {
    return [...this.entries.values()].filter((entry) => entry.state === "in_progress");
  }

  completedEntries(): ReadonlyArray<ExternalWriteLedgerEntry> {
    return [...this.entries.values()].filter((entry) => entry.state === "completed");
  }

  hasInProgressWrites(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.state === "in_progress") return true;
    }
    return false;
  }

  completedCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.state === "completed") count += 1;
    }
    return count;
  }
}

export interface InternalContinuationPromptInput {
  readonly mode: "retry_in_place" | "clean_session_resume" | "compact_and_resume";
  readonly originalUserPrompt?: string | undefined;
  readonly completedStepSummaries: ReadonlyArray<string>;
  readonly externalWrites: ReadonlyArray<ExternalWriteLedgerEntry>;
  readonly failureReason: string;
}

/**
 * Builds a hidden internal runtime recovery directive sent directly to the provider session
 * without creating any user-facing chat bubble in Z3's timeline.
 */
export function buildInternalContinuationPrompt(input: InternalContinuationPromptInput): string {
  const completedWrites = input.externalWrites.filter((entry) => entry.state === "completed");
  const inProgressWrites = input.externalWrites.filter((entry) => entry.state === "in_progress");

  const lines: Array<string> = [
    "[Internal Runtime Recovery Signal: do not treat this as a new user request]",
  ];

  if (input.mode === "clean_session_resume") {
    lines.push(
      `The previous provider session encountered an upstream error (${sanitizeTextForRecovery(input.failureReason, 120)}) and was reset to a clean session with recovered context.`,
    );
  } else if (input.mode === "compact_and_resume") {
    lines.push(
      "Conversation history was compacted after hitting the context limit. Resume cleanly from the current breakpoint.",
    );
  } else {
    lines.push(
      `The previous inference step was interrupted by an upstream error (${sanitizeTextForRecovery(input.failureReason, 120)}). Resume from the current breakpoint.`,
    );
  }

  if (
    input.mode === "clean_session_resume" &&
    input.originalUserPrompt !== undefined &&
    input.originalUserPrompt.trim().length > 0
  ) {
    lines.push(`Current task objective: ${sanitizeTextForRecovery(input.originalUserPrompt, 400)}`);
  }

  if (input.completedStepSummaries.length > 0) {
    lines.push("Completed work already finished in this turn (DO NOT re-run or roll back):");
    for (const step of input.completedStepSummaries.slice(-8)) {
      lines.push(`- ${sanitizeTextForRecovery(step, 180)}`);
    }
  }

  if (completedWrites.length > 0) {
    lines.push("External non-idempotent writes already COMPLETED (STRICTLY DO NOT repeat these):");
    for (const entry of completedWrites.slice(-6)) {
      lines.push(`- [${entry.kind}] ${entry.summary}`);
    }
  }

  if (inProgressWrites.length > 0) {
    lines.push(
      "CRITICAL SAFETY GUARD: External non-idempotent writes were IN PROGRESS when the failure occurred (outcome UNKNOWN):",
    );
    for (const entry of inProgressWrites.slice(-6)) {
      lines.push(`- [${entry.kind}] ${entry.summary}`);
    }
    lines.push(
      "You MUST NOT blindly replay these external writes. First query/verify whether each in-progress write already took effect. If you cannot verify its state with certainty, stop and ask the user for confirmation instead of repeating it.",
    );
  } else {
    lines.push(
      "Continue directly from the last completed step without repeating completed tool calls.",
    );
  }

  return lines.join("\n");
}
