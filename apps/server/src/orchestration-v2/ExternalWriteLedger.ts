// oxlint-disable effecttsgo/node-builtin-import -- synchronous SHA-256 hashing produces secret-free structured summaries without yielding the ingestion fiber.
import * as NodeCrypto from "node:crypto";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { redactSensitiveText } from "@t3tools/provider-core/server/failure";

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

export interface ObservedExternalWriteChange {
  readonly entry: ExternalWriteLedgerEntry;
  readonly changed: boolean;
}

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/giu;

function shortTargetHash(value: string): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/**
 * Strictly redacts tokens, cookies, API keys, JWTs, CLI token flags, auth headers,
 * and URL paths/query/credentials before writing any diagnostic evidence or summary.
 */
export function sanitizeTextForRecovery(value: string, maxLength = 320): string {
  const sanitized = redactSensitiveText(value).replace(/\s+/g, " ").trim();
  if (sanitized.length <= maxLength) return sanitized;
  return `${sanitized.slice(0, Math.max(0, maxLength - 1))}…`;
}

/**
 * Preserves long-task constraints (head + tail) while strictly redacting secrets and URL paths.
 */
export function formatObjectiveForCleanResume(value: string, maxLength = 4_000): string {
  const sanitized = redactSensitiveText(value).trim();
  if (sanitized.length <= maxLength) return sanitized;
  const separator = "\n...[middle omitted for length]...\n";
  const budget = Math.max(200, maxLength - separator.length);
  const headLength = Math.floor(budget * 0.5);
  const tailLength = budget - headLength;
  return `${sanitized.slice(0, headLength).trimEnd()}${separator}${sanitized.slice(-tailLength).trimStart()}`;
}

function splitShellSegments(command: string, depth = 0): Array<string> {
  const segments: Array<string> = [];
  const nestedSubstitutions: Array<string> = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed.length > 0) segments.push(trimmed);
    current = "";
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      // Double-quoted strings in POSIX/bash/zsh execute `$(...)` and `` `...` `` substitutions.
      if (quote === '"' && ch === "$" && command[i + 1] === "(") {
        let j = i + 2;
        let parenDepth = 1;
        let innerQuote: "'" | '"' | null = null;
        let innerEscaped = false;
        while (j < command.length && parenDepth > 0) {
          const innerCh = command[j]!;
          if (innerEscaped) {
            innerEscaped = false;
          } else if (innerCh === "\\" && innerQuote !== "'") {
            innerEscaped = true;
          } else if (innerQuote !== null) {
            if (innerCh === innerQuote) innerQuote = null;
          } else if (innerCh === "'" || innerCh === '"') {
            innerQuote = innerCh;
          } else if (innerCh === "(") {
            parenDepth += 1;
          } else if (innerCh === ")") {
            parenDepth -= 1;
          }
          j += 1;
        }
        const innerEnd = parenDepth === 0 ? j - 1 : j;
        const innerCmd = command.slice(i + 2, innerEnd).trim();
        if (innerCmd.length > 0) nestedSubstitutions.push(innerCmd);
        current += command.slice(i, j);
        i = j - 1;
        continue;
      }
      if (quote === '"' && ch === "`") {
        let j = i + 1;
        let innerEscaped = false;
        while (j < command.length) {
          const innerCh = command[j]!;
          if (innerEscaped) {
            innerEscaped = false;
          } else if (innerCh === "\\") {
            innerEscaped = true;
          } else if (innerCh === "`") {
            break;
          }
          j += 1;
        }
        const innerCmd = command.slice(i + 1, j).trim();
        if (innerCmd.length > 0) nestedSubstitutions.push(innerCmd);
        current += command.slice(i, Math.min(j + 1, command.length));
        i = j;
        continue;
      }
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      pushCurrent();
      continue;
    }
    if (ch === "&") {
      if (command[i + 1] === "&") {
        pushCurrent();
        i += 1;
        continue;
      }
      // Keep `&>` / `&>>` and `>&` / `<&` redirections intact; treat standalone `&` as background command separator.
      const prevChar = current.length > 0 ? current[current.length - 1] : undefined;
      if (command[i + 1] === ">" || prevChar === ">" || prevChar === "<") {
        current += ch;
        continue;
      }
      pushCurrent();
      continue;
    }
    if (ch === "|") {
      pushCurrent();
      if (command[i + 1] === "|") i += 1;
      continue;
    }
    // Split subshells `( ... )`, command substitutions `$( ... )` / `` `...` ``, and shell group braces `{ ... ; }`.
    if (ch === "$" && command[i + 1] === "(") {
      pushCurrent();
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "`") {
      pushCurrent();
      continue;
    }
    if (ch === "{" || ch === "}") {
      const prev = i > 0 ? command[i - 1] : undefined;
      const next = i + 1 < command.length ? command[i + 1] : undefined;
      const prevIsBoundary = prev === undefined || /[\s;&|()]/.test(prev);
      const nextIsBoundary = next === undefined || /[\s;&|()]/.test(next);
      if (prevIsBoundary && nextIsBoundary) {
        pushCurrent();
        continue;
      }
    }
    current += ch;
  }
  pushCurrent();
  if (depth < 4) {
    for (const inner of nestedSubstitutions) {
      segments.push(...splitShellSegments(inner, depth + 1));
    }
  }
  return segments;
}

function tokenizeShellWords(segment: string): Array<string> {
  const tokens: Array<string> = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let hasToken = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

function basenameOfExecutable(token: string): string {
  const idx = token.lastIndexOf("/");
  return (idx === -1 ? token : token.slice(idx + 1)).toLowerCase();
}

const SHELL_CONTROL_PREFIX_KEYWORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "do",
  "done",
  "while",
  "until",
  "esac",
  "time",
  "!",
  "coproc",
  "exec",
]);

function stripCommandWrappers(tokens: ReadonlyArray<string>): ReadonlyArray<string> {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (SHELL_CONTROL_PREFIX_KEYWORDS.has(token.toLowerCase())) {
      index += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index += 1;
      continue;
    }
    const base = basenameOfExecutable(token);
    if (base === "env" || base === "command" || base === "nohup") {
      index += 1;
      while (index < tokens.length && tokens[index]!.startsWith("-")) {
        const flag = tokens[index]!;
        index += 1;
        if (flag === "-u" || flag === "--unset" || flag === "-C" || flag === "--chdir") {
          index += 1;
        }
      }
      continue;
    }
    if (base === "sudo") {
      index += 1;
      while (index < tokens.length && tokens[index]!.startsWith("-")) {
        const flag = tokens[index]!;
        index += 1;
        if (flag === "-u" || flag === "-g" || flag === "-p" || flag === "-C") {
          index += 1;
        }
      }
      continue;
    }
    if (base === "timeout") {
      index += 1;
      while (index < tokens.length && tokens[index]!.startsWith("-")) {
        const flag = tokens[index]!;
        index += 1;
        if (flag === "-k" || flag === "-s") index += 1;
      }
      if (index < tokens.length) index += 1; // duration argument
      continue;
    }
    if (base === "ze-heavy-guard") {
      const separatorIndex = tokens.indexOf("--", index + 1);
      if (separatorIndex !== -1) {
        index = separatorIndex + 1;
        continue;
      }
    }
    break;
  }
  return tokens.slice(index);
}

const GIT_GLOBAL_FLAGS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
  "--list-cmds",
]);

function extractGitSubcommand(args: ReadonlyArray<string>): {
  readonly subcommand: string | null;
  readonly subcommandArgs: ReadonlyArray<string>;
} {
  let index = 0;
  while (index < args.length) {
    const token = args[index]!;
    if (token === "--") {
      index += 1;
      break;
    }
    if (GIT_GLOBAL_FLAGS_WITH_VALUE.has(token)) {
      index += 2;
      continue;
    }
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    return { subcommand: token.toLowerCase(), subcommandArgs: args.slice(index + 1) };
  }
  return { subcommand: null, subcommandArgs: [] };
}

function extractUrlHostsAndPaths(
  text: string,
): Array<{ readonly host: string; readonly pathname: string }> {
  const results: Array<{ readonly host: string; readonly pathname: string }> = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const raw = match[0];
    const trailing = /[),.;!?]+$/u.exec(raw)?.[0] ?? "";
    const candidate = trailing.length === 0 ? raw : raw.slice(0, -trailing.length);
    try {
      const parsed = new URL(candidate);
      results.push({ host: parsed.host.toLowerCase(), pathname: parsed.pathname });
    } catch {
      // Ignore malformed URLs.
    }
  }
  return results;
}

function isLocalhostHost(host: string): boolean {
  const normalized = host
    .replace(/^\[|\]$/g, "")
    .replace(/:\d+$/, "")
    .toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "0.0.0.0"
  );
}

function isFeishuHost(host: string): boolean {
  const hostname = host.replace(/:\d+$/, "").toLowerCase();
  return (
    hostname === "open.feishu.cn" ||
    hostname === "open.larksuite.com" ||
    hostname.endsWith(".feishu.cn") ||
    hostname.endsWith(".larksuite.com")
  );
}

function formatStructuredSummary(input: {
  readonly op: string;
  readonly host?: string | undefined;
  readonly hashSource: string;
}): string {
  const parts = [`op=${input.op}`];
  if (input.host !== undefined && input.host.length > 0) {
    parts.push(`host=${input.host}`);
  }
  parts.push(`ref=${shortTargetHash(input.hashSource)}`);
  return parts.join(" ");
}

const LARK_CLI_WRITE_VERBS = new Set([
  "send",
  "reply",
  "create",
  "update",
  "write",
  "append",
  "delete",
  "remove",
  "upload",
  "share",
  "publish",
  "post",
  "patch",
  "put",
  "set-permission",
  "add-member",
  "transfer",
  "+create",
  "+update",
]);

const LINEAR_CLI_WRITE_VERBS = new Set([
  "create",
  "update",
  "delete",
  "comment",
  "close",
  "assign",
  "archive",
]);

const GH_MUTATING_SUBCOMMANDS: Record<string, ReadonlySet<string>> = {
  pr: new Set(["create", "merge", "close", "reopen", "comment", "review", "edit", "ready"]),
  issue: new Set(["create", "close", "reopen", "comment", "edit", "delete", "transfer"]),
  release: new Set(["create", "delete", "edit", "upload"]),
  repo: new Set(["create", "delete", "rename", "archive"]),
};

function detectHttpMethod(args: ReadonlyArray<string>): {
  readonly method: string;
  readonly isMutating: boolean;
} {
  let explicitMethod: string | null = null;
  let hasBodyFlag = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === "-X" || token === "--request" || token === "--method") {
      const next = args[i + 1];
      if (next !== undefined) {
        explicitMethod = next.toUpperCase();
        i += 1;
      }
      continue;
    }
    if (token.startsWith("-X") && token.length > 2) {
      explicitMethod = token.slice(2).toUpperCase();
      continue;
    }
    if (token.startsWith("--request=") || token.startsWith("--method=")) {
      explicitMethod = token.slice(token.indexOf("=") + 1).toUpperCase();
      continue;
    }
    if (
      token === "-d" ||
      token === "--data" ||
      token === "--data-raw" ||
      token === "--data-binary" ||
      token === "--data-urlencode" ||
      token === "--json" ||
      token === "-F" ||
      token === "--form" ||
      token === "-T" ||
      token === "--upload-file" ||
      token.startsWith("--data=") ||
      token.startsWith("--data-raw=") ||
      token.startsWith("--json=") ||
      token.startsWith("--post-data") ||
      token.startsWith("--post-file") ||
      token.startsWith("--body-data") ||
      token.startsWith("--body-file")
    ) {
      hasBodyFlag = true;
    }
  }
  const method = explicitMethod ?? (hasBodyFlag ? "POST" : "GET");
  const isMutating =
    method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
  return { method, isMutating };
}

function classifySingleShellSegment(segment: string, depth: number): ExternalWriteMatch | null {
  const rawTokens = tokenizeShellWords(segment);
  const tokens = stripCommandWrappers(rawTokens);
  if (tokens.length === 0) return null;

  const executable = basenameOfExecutable(tokens[0]!);
  const args = tokens.slice(1);

  // Recursively inspect `sh -c "..."`, `bash -lc "..."`, `zsh -ec "..."`, `eval "..."`.
  if (depth < 4 && (executable === "sh" || executable === "bash" || executable === "zsh")) {
    for (let i = 0; i < args.length; i += 1) {
      const flag = args[i]!;
      if (flag === "--") break;
      if (flag === "-o" || flag === "+o") {
        i += 1;
        continue;
      }
      if (/^-[a-zA-Z]*c$/.test(flag)) {
        const inner = args[i + 1];
        if (inner !== undefined) {
          const innerMatch = classifyShellCommandExternalWriteDepth(inner, depth + 1);
          if (innerMatch !== null) return innerMatch;
        }
        break;
      }
    }
  }
  if (depth < 4 && executable === "eval" && args.length > 0) {
    const innerMatch = classifyShellCommandExternalWriteDepth(args.join(" "), depth + 1);
    if (innerMatch !== null) return innerMatch;
  }

  const urls = extractUrlHostsAndPaths(segment);
  const primaryHost = urls[0]?.host;

  // 1. Feishu / Lark CLI or webhook/API writes.
  if (executable === "lark-cli") {
    const lowerArgs = args.map((token) => token.toLowerCase());
    const matchedVerb = lowerArgs.find((token) => LARK_CLI_WRITE_VERBS.has(token));
    if (matchedVerb !== undefined) {
      return {
        kind: "feishu_write",
        summary: formatStructuredSummary({
          op: `lark-cli:${matchedVerb}`,
          host: primaryHost,
          hashSource: segment,
        }),
      };
    }
  }

  if (
    executable === "curl" ||
    executable === "wget" ||
    executable === "http" ||
    executable === "python" ||
    executable === "python3" ||
    executable === "node"
  ) {
    const feishuTarget = urls.find((entry) => isFeishuHost(entry.host));
    if (feishuTarget !== undefined) {
      const isWebhook = /\/open-apis\/bot\/v2\/hook\b/i.test(feishuTarget.pathname);
      const httpInfo = detectHttpMethod(args);
      if (
        isWebhook ||
        httpInfo.isMutating ||
        executable === "python" ||
        executable === "python3" ||
        executable === "node"
      ) {
        return {
          kind: "feishu_write",
          summary: formatStructuredSummary({
            op: isWebhook ? "feishu:webhook" : `http:${httpInfo.method}`,
            host: feishuTarget.host,
            hashSource: segment,
          }),
        };
      }
    }
  }

  // 2. Linear CLI or GraphQL mutation writes.
  if (executable === "linear") {
    const matchedVerb = args
      .map((token) => token.toLowerCase())
      .find((token) => LINEAR_CLI_WRITE_VERBS.has(token));
    if (matchedVerb !== undefined) {
      return {
        kind: "linear_write",
        summary: formatStructuredSummary({
          op: `linear:${matchedVerb}`,
          host: primaryHost,
          hashSource: segment,
        }),
      };
    }
  }
  if (urls.some((entry) => entry.host === "api.linear.app") && /\bmutation\b/i.test(segment)) {
    return {
      kind: "linear_write",
      summary: formatStructuredSummary({
        op: "linear:graphql-mutation",
        host: "api.linear.app",
        hashSource: segment,
      }),
    };
  }

  // 3. Git remote push (including global flags such as `git -C /repo push`, `git -c k=v push`).
  if (executable === "git") {
    const { subcommand, subcommandArgs } = extractGitSubcommand(args);
    if (subcommand === "push") {
      const isDryRun = subcommandArgs.some((arg) => arg === "--dry-run" || arg === "-n");
      if (!isDryRun) {
        return {
          kind: "git_remote_write",
          summary: formatStructuredSummary({
            op: "git:push",
            host: primaryHost,
            hashSource: segment,
          }),
        };
      }
    }
  }

  // 4. GitHub CLI mutations (`gh pr create`, `gh issue create`, `gh release create`, mutating `gh api`).
  if (executable === "gh") {
    const nonFlagArgs = args.filter((arg) => !arg.startsWith("-"));
    const group = nonFlagArgs[0]?.toLowerCase();
    const action = nonFlagArgs[1]?.toLowerCase();
    if (
      group !== undefined &&
      action !== undefined &&
      GH_MUTATING_SUBCOMMANDS[group]?.has(action)
    ) {
      return {
        kind: "git_remote_write",
        summary: formatStructuredSummary({
          op: `gh:${group}:${action}`,
          host: primaryHost,
          hashSource: segment,
        }),
      };
    }
    if (group === "api") {
      const httpInfo = detectHttpMethod(args);
      const hasGhFieldFlag = args.some(
        (arg) =>
          arg === "-f" ||
          arg === "-F" ||
          arg === "--field" ||
          arg === "--raw-field" ||
          arg === "--input" ||
          arg.startsWith("--field=") ||
          arg.startsWith("--raw-field=") ||
          arg.startsWith("--input="),
      );
      if (httpInfo.isMutating || hasGhFieldFlag) {
        return {
          kind: "git_remote_write",
          summary: formatStructuredSummary({
            op: `gh:api:${httpInfo.isMutating ? httpInfo.method : "POST"}`,
            host: primaryHost,
            hashSource: segment,
          }),
        };
      }
    }
  }

  // 5. Package / container registry publish.
  if (
    ((executable === "npm" ||
      executable === "pnpm" ||
      executable === "yarn" ||
      executable === "bun" ||
      executable === "cargo") &&
      args.some((arg) => arg.toLowerCase() === "publish")) ||
    ((executable === "docker" || executable === "gem") &&
      args.some((arg) => arg.toLowerCase() === "push")) ||
    (executable === "twine" && args.some((arg) => arg.toLowerCase() === "upload"))
  ) {
    const verb =
      executable === "twine"
        ? "upload"
        : executable === "docker" || executable === "gem"
          ? "push"
          : "publish";
    return {
      kind: "git_remote_write",
      summary: formatStructuredSummary({
        op: `${executable}:${verb}`,
        host: primaryHost,
        hashSource: segment,
      }),
    };
  }

  // 6. External HTTP mutations (excluding localhost targets).
  if (executable === "curl" || executable === "wget") {
    const httpInfo = detectHttpMethod(args);
    const hasOnlyLocalTargets =
      urls.length > 0 && urls.every((entry) => isLocalhostHost(entry.host));
    if (httpInfo.isMutating && !hasOnlyLocalTargets) {
      return {
        kind: "external_http_write",
        summary: formatStructuredSummary({
          op: `http:${httpInfo.method}`,
          host: primaryHost,
          hashSource: segment,
        }),
      };
    }
  }

  return null;
}

function classifyShellCommandExternalWriteDepth(
  command: string,
  depth: number,
): ExternalWriteMatch | null {
  const trimmed = command.trim();
  if (trimmed.length === 0) return null;
  for (const segment of splitShellSegments(trimmed)) {
    const match = classifySingleShellSegment(segment, depth);
    if (match !== null) return match;
  }
  return null;
}

export function classifyShellCommandExternalWrite(command: string): ExternalWriteMatch | null {
  return classifyShellCommandExternalWriteDepth(command, 0);
}

/**
 * Produces a strictly secret-free structured summary for ANY shell command
 * (used for failure evidence and continuation step summaries without storing raw arguments/URLs).
 */
export function summarizeShellCommandSafely(command: string): string {
  const trimmed = command.trim();
  if (trimmed.length === 0) return "op=shell:empty";
  const externalWrite = classifyShellCommandExternalWrite(trimmed);
  if (externalWrite !== null) return externalWrite.summary;

  const firstSegment = splitShellSegments(trimmed)[0] ?? trimmed;
  const tokens = stripCommandWrappers(tokenizeShellWords(firstSegment));
  const rawExec = tokens[0] === undefined ? "shell" : basenameOfExecutable(tokens[0]);
  const safeExec = /^[a-z0-9._-]+$/i.test(rawExec) ? rawExec : "shell";

  let safeSub: string | undefined;
  if (safeExec === "git") {
    const { subcommand } = extractGitSubcommand(tokens.slice(1));
    if (subcommand !== null && /^[a-z0-9._-]+$/i.test(subcommand)) {
      safeSub = subcommand;
    }
  } else {
    const next = tokens[1];
    if (next !== undefined && /^[a-z0-9][a-z0-9._:-]{0,31}$/i.test(next) && !next.includes("=")) {
      safeSub = next.toLowerCase();
    }
  }

  const urls = extractUrlHostsAndPaths(trimmed);
  const host = urls[0]?.host;
  return formatStructuredSummary({
    op: safeSub === undefined ? `shell:${safeExec}` : `shell:${safeExec}:${safeSub}`,
    host,
    hashSource: trimmed,
  });
}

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

function stableInputHashSource(toolName: string, input: unknown): string {
  try {
    return `${toolName}:${JSON.stringify(input ?? null)}`;
  } catch {
    return toolName;
  }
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

  const safeToolOp = sanitizeTextForRecovery(normalized, 80).replace(/\s+/g, "_");
  const hashSource = stableInputHashSource(safeToolOp, input);

  if (FEISHU_WRITE_TOOL.test(normalized)) {
    return {
      kind: "feishu_write",
      summary: formatStructuredSummary({ op: `tool:${safeToolOp}`, hashSource }),
    };
  }
  if (LINEAR_WRITE_TOOL.test(normalized)) {
    return {
      kind: "linear_write",
      summary: formatStructuredSummary({ op: `tool:${safeToolOp}`, hashSource }),
    };
  }
  if (GIT_OR_PR_WRITE_TOOL.test(normalized)) {
    return {
      kind: "git_remote_write",
      summary: formatStructuredSummary({ op: `tool:${safeToolOp}`, hashSource }),
    };
  }
  if (AGENT_OUTBOUND_WRITE_TOOL.test(normalized)) {
    return {
      kind: "agent_outbound_write",
      summary: formatStructuredSummary({ op: `tool:${safeToolOp}`, hashSource }),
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

  observeTurnItemChange(
    item: OrchestrationV2TurnItem,
    updatedAtIso: string,
  ): ObservedExternalWriteChange | null {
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
    const changed =
      previous === undefined ||
      previous.state !== entry.state ||
      previous.kind !== entry.kind ||
      previous.summary !== entry.summary;
    this.entries.set(item.id, entry);
    return { entry, changed };
  }

  observeTurnItem(
    item: OrchestrationV2TurnItem,
    updatedAtIso: string,
  ): ExternalWriteLedgerEntry | null {
    return this.observeTurnItemChange(item, updatedAtIso)?.entry ?? null;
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
    lines.push(
      `Current task objective and constraints:\n${formatObjectiveForCleanResume(input.originalUserPrompt)}`,
    );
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
