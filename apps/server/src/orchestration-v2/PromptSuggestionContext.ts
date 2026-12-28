import {
  isInternalPromptMessage,
  isSilentReceipt,
} from "@t3tools/provider-core/server/promptSuggestion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
  RunId,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type * as ProcessRunner from "../processRunner.ts";
import { unsetInheritedRepositoryEnv } from "../vcs/VcsProcess.ts";

export const PROMPT_SUGGESTION_RECENT_RUN_LIMIT = 6;
export const PROMPT_SUGGESTION_RECENT_MESSAGE_LIMIT = 12;
export const PROMPT_SUGGESTION_GIT_STATUS_TIMEOUT_MS = 1_500;

const PROMPT_SUGGESTION_LATEST_ASSISTANT_CHAR_LIMIT = 2_500;
const PROMPT_SUGGESTION_RECENT_HISTORY_ASSISTANT_CHAR_LIMIT = 900;
const PROMPT_SUGGESTION_OLDER_HISTORY_ASSISTANT_CHAR_LIMIT = 360;
const PROMPT_SUGGESTION_LATEST_USER_CHAR_LIMIT = 1_200;
const PROMPT_SUGGESTION_RECENT_HISTORY_USER_CHAR_LIMIT = 600;
const PROMPT_SUGGESTION_OLDER_HISTORY_USER_CHAR_LIMIT = 240;
const PROMPT_SUGGESTION_STYLE_SAMPLE_MAX_COUNT = 6;
const PROMPT_SUGGESTION_STYLE_SAMPLE_CHAR_LIMIT = 60;
const PROMPT_SUGGESTION_TRUNCATION_MARKER = "\n...\n";

const PROMPT_SUGGESTION_GIT_STATUS_MAX_OUTPUT_BYTES = 64 * 1024;
const PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_BRANCH_CHARS = 60;

const INLINE_SECRET_PATTERN =
  /(?:gh[pousr]_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{10,}|bearer\s+[A-Za-z0-9._~+/-]{12,})/i;

export type PromptSuggestionMessageTier = "latest" | "recent" | "older";

export interface PromptSuggestionGitState {
  readonly branch: string | null;
  readonly detached: boolean;
  readonly ahead: number;
  readonly behind: number;
  readonly stagedCount: number;
  readonly unstagedCount: number;
  readonly untrackedCount: number;
  readonly unmergedCount: number;
}

export function clipPromptSuggestionContext(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  if (maxChars <= 3) return trimmed.slice(0, maxChars);
  return `${trimmed.slice(0, maxChars - 3).trimEnd()}...`;
}

export function truncatePromptSuggestionMessage(
  role: "user" | "assistant",
  text: string,
  tier: PromptSuggestionMessageTier,
): string {
  const trimmed = text.trim();
  const limit =
    role === "assistant"
      ? tier === "latest"
        ? PROMPT_SUGGESTION_LATEST_ASSISTANT_CHAR_LIMIT
        : tier === "recent"
          ? PROMPT_SUGGESTION_RECENT_HISTORY_ASSISTANT_CHAR_LIMIT
          : PROMPT_SUGGESTION_OLDER_HISTORY_ASSISTANT_CHAR_LIMIT
      : tier === "latest"
        ? PROMPT_SUGGESTION_LATEST_USER_CHAR_LIMIT
        : tier === "recent"
          ? PROMPT_SUGGESTION_RECENT_HISTORY_USER_CHAR_LIMIT
          : PROMPT_SUGGESTION_OLDER_HISTORY_USER_CHAR_LIMIT;
  if (trimmed.length <= limit) {
    return trimmed;
  }
  // Assistant replies put conclusions, option lists, and open questions at the end.
  const budget = limit - PROMPT_SUGGESTION_TRUNCATION_MARKER.length;
  const headChars =
    role === "assistant"
      ? tier === "latest"
        ? 400
        : tier === "recent"
          ? 200
          : 100
      : Math.floor(budget / 2);
  const tailChars = budget - headChars;
  return `${trimmed.slice(0, headChars).trimEnd()}${PROMPT_SUGGESTION_TRUNCATION_MARKER}${trimmed.slice(-tailChars).trimStart()}`;
}

export function isEligiblePromptSuggestionMessage(
  message: OrchestrationV2ConversationMessage,
): message is OrchestrationV2ConversationMessage & { readonly role: "user" | "assistant" } {
  return (
    (message.role === "assistant" ||
      (message.role === "user" &&
        message.createdBy === "user" &&
        message.scheduledTaskId === undefined &&
        message.senderThreadId === undefined &&
        message.linkedSender === undefined &&
        !isInternalPromptMessage(message.text))) &&
    !message.streaming &&
    !message.workflowScript &&
    !message.delegatedCompletion &&
    message.idleCompaction === undefined &&
    message.notification === undefined &&
    message.text.trim().length > 0
  );
}

export function condensePromptSuggestionMessages(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
): ReadonlyArray<OrchestrationV2ConversationMessage & { readonly role: "user" | "assistant" }> {
  const eligible = messages.filter(isEligiblePromptSuggestionMessage);
  const humanRuns = new Set(
    eligible.filter((message) => message.role === "user").map((message) => message.runId),
  );
  // Keep only the final complete assistant reply per run, dropping intermediate progress updates.
  const lastAssistantIdByRun = new Map<RunId, MessageId>();
  for (const message of eligible) {
    if (message.role === "assistant" && message.runId !== null) {
      lastAssistantIdByRun.set(message.runId, message.id);
    }
  }
  return eligible.filter((message, index, list) => {
    if (message.role !== "assistant") return true;
    // Check the final reply after grouping so a receipt cannot expose an earlier progress update.
    if (!humanRuns.has(message.runId) || isSilentReceipt(message.text)) return false;
    if (message.runId !== null) {
      return lastAssistantIdByRun.get(message.runId) === message.id;
    }
    const next = list[index + 1];
    return next === undefined || next.role !== "assistant";
  });
}

export function buildPromptSuggestionConversation(input: {
  readonly recentMessages: ReadonlyArray<
    OrchestrationV2ConversationMessage & { readonly role: "user" | "assistant" }
  >;
  readonly latestRunId: RunId;
}): ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }> {
  const orderedRunIds: Array<RunId> = [];
  const seenRunIds = new Set<RunId>();
  for (const message of input.recentMessages) {
    if (message.runId !== null && !seenRunIds.has(message.runId)) {
      seenRunIds.add(message.runId);
      orderedRunIds.push(message.runId);
    }
  }
  const latestIndex = orderedRunIds.indexOf(input.latestRunId);
  if (latestIndex !== -1 && latestIndex !== orderedRunIds.length - 1) {
    orderedRunIds.splice(latestIndex, 1);
    orderedRunIds.push(input.latestRunId);
  }
  const recencyByRunId = new Map<RunId, number>();
  for (let index = 0; index < orderedRunIds.length; index += 1) {
    recencyByRunId.set(orderedRunIds[index]!, orderedRunIds.length - 1 - index);
  }

  return input.recentMessages.map((message) => {
    let tier: PromptSuggestionMessageTier;
    if (message.runId === input.latestRunId) {
      tier = "latest";
    } else if (message.runId !== null) {
      const recency = recencyByRunId.get(message.runId);
      tier = recency === 0 ? "latest" : recency === 1 || recency === 2 ? "recent" : "older";
    } else {
      tier = "older";
    }
    return {
      role: message.role,
      text: truncatePromptSuggestionMessage(message.role, message.text, tier),
    };
  });
}

export function collectPromptSuggestionUserStyleSamples(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
): ReadonlyArray<string> {
  const samples: Array<string> = [];
  const seen = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "user" || !isEligiblePromptSuggestionMessage(message)) continue;
    const raw = message.text.trim();
    if (
      raw.length === 0 ||
      raw.length > PROMPT_SUGGESTION_STYLE_SAMPLE_CHAR_LIMIT ||
      raw.includes("```") ||
      /[\r\n]/.test(raw) ||
      INLINE_SECRET_PATTERN.test(raw)
    ) {
      continue;
    }
    const normalized = raw.replace(/\s+/g, " ");
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    samples.push(normalized);
    if (samples.length >= PROMPT_SUGGESTION_STYLE_SAMPLE_MAX_COUNT) break;
  }
  return samples.toReversed();
}

function isFailedCommandTurnItem(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "command_execution" &&
    (item.status === "failed" ||
      item.outputIndicatesFailure === true ||
      (item.exitCode !== undefined && item.exitCode !== 0))
  );
}

export function needsPromptSuggestionGitState(
  messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "text" | "runId">>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  recentRunIds: ReadonlyArray<RunId>,
): boolean {
  const inWindow = (id: RunId | null) => id !== null && recentRunIds.includes(id);
  return (
    turnItems.some(
      (item) =>
        inWindow(item.runId) && (item.type === "file_change" || isFailedCommandTurnItem(item)),
    ) ||
    messages.some(
      (message) =>
        inWindow(message.runId) &&
        /改(?:动|了|下|一下|写|好|完)?(?:这段)?代码|代码(?:改动|变更|修改)|修(?:复|改).*?(?:文件|bug|脚本)|分支|提交|合并|推送|命令.{0,8}(?:失败|报错)|\b(?:git|pr|branch|commit|push|merge|pull request|(?:edit|change|modify|update)(?:d)? (?:the )?code|command failed)\b/i.test(
          message.text,
        ),
    )
  );
}

function stripControlAndTagChars(text: string): string {
  let result = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      result += " ";
    } else if (text[index] !== "<" && text[index] !== ">") {
      result += text[index]!;
    }
  }
  return result.replace(/\s+/g, " ").trim();
}

function sanitizeBranchName(rawBranch: string): string | null {
  const cleaned = stripControlAndTagChars(rawBranch);
  if (cleaned.length === 0 || INLINE_SECRET_PATTERN.test(cleaned)) {
    return null;
  }
  return clipPromptSuggestionContext(cleaned, PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_BRANCH_CHARS);
}

export function parseGitStatusPorcelainV2(
  stdout: string,
  options?: { readonly truncated?: boolean },
): PromptSuggestionGitState | null {
  const rawLines = stdout.split(/\r?\n/);
  const lines = (options?.truncated ? rawLines.slice(0, -1) : rawLines).filter(
    (line) => line.length > 0,
  );
  if (lines.length === 0) return null;

  let branch: string | null = null;
  let detached = false;
  let ahead = 0;
  let behind = 0;
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;
  let unmergedCount = 0;
  let sawHeaderOrEntry = false;

  for (const line of lines) {
    if (line.startsWith("# ")) {
      sawHeaderOrEntry = true;
      if (line.startsWith("# branch.head ")) {
        const value = line.slice("# branch.head ".length).trim();
        if (value === "(detached)") {
          detached = true;
          branch = null;
        } else {
          detached = false;
          branch = sanitizeBranchName(value);
        }
      } else if (line.startsWith("# branch.ab ")) {
        const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line);
        if (match !== null) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }

    if ((line.startsWith("1 ") || line.startsWith("2 ")) && line.length >= 4) {
      sawHeaderOrEntry = true;
      const x = line[2];
      const y = line[3];
      if (x !== ".") stagedCount += 1;
      if (y !== ".") unstagedCount += 1;
      continue;
    }

    if (line.startsWith("u ") && line.length >= 4) {
      sawHeaderOrEntry = true;
      unmergedCount += 1;
      continue;
    }

    if (line.startsWith("? ")) {
      sawHeaderOrEntry = true;
      untrackedCount += 1;
    }
  }

  if (!sawHeaderOrEntry) return null;
  return {
    branch,
    detached,
    ahead,
    behind,
    stagedCount,
    unstagedCount,
    untrackedCount,
    unmergedCount,
  };
}

export function buildPromptSuggestionWorkspaceState(input: {
  readonly gitState: PromptSuggestionGitState | null;
  readonly latestTurnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): string | undefined {
  const lastCommandFailed = input.latestTurnItems.some(isFailedCommandTurnItem);
  const gitState = input.gitState;
  if (gitState === null) {
    return lastCommandFailed ? "last command failed" : undefined;
  }

  const branchLabel = gitState.detached
    ? "detached HEAD"
    : gitState.branch !== null
      ? `branch ${gitState.branch}`
      : "repo";
  const abParts: Array<string> = [];
  if (gitState.ahead > 0) abParts.push(`+${gitState.ahead}`);
  if (gitState.behind > 0) abParts.push(`-${gitState.behind}`);
  const abSuffix = abParts.length > 0 ? ` (${abParts.join("/")})` : "";

  const countParts: Array<string> = [];
  if (gitState.unmergedCount > 0) countParts.push(`${gitState.unmergedCount} conflicted`);
  if (gitState.stagedCount > 0) countParts.push(`${gitState.stagedCount} staged`);
  if (gitState.unstagedCount > 0) countParts.push(`${gitState.unstagedCount} unstaged`);
  if (gitState.untrackedCount > 0) countParts.push(`${gitState.untrackedCount} untracked`);

  const header =
    countParts.length === 0
      ? `Git: ${branchLabel}${abSuffix} (clean)`
      : `Git: ${branchLabel}${abSuffix}, ${countParts.join(", ")}`;
  const failureSuffix = lastCommandFailed ? " | last command failed" : "";

  return header + failureSuffix;
}

export const collectPromptSuggestionGitState = Effect.fn(
  "PromptSuggestionContext.collectPromptSuggestionGitState",
)(function* (input: {
  readonly cwd: string | undefined;
  readonly processRunner: ProcessRunner.ProcessRunner["Service"] | undefined;
  readonly platform?: NodeJS.Platform;
  readonly timeoutMs?: number;
}): Effect.fn.Return<PromptSuggestionGitState | null> {
  const cwd = input.cwd?.trim();
  if (!cwd || input.processRunner === undefined) {
    return null;
  }
  const timeoutMs = Math.min(
    input.timeoutMs ?? PROMPT_SUGGESTION_GIT_STATUS_TIMEOUT_MS,
    PROMPT_SUGGESTION_GIT_STATUS_TIMEOUT_MS,
  );
  const platform = input.platform ?? (yield* HostProcess.Platform);
  const inheritedEnv = yield* HostProcess.Environment;
  return yield* input.processRunner
    .run({
      command: "git",
      args: [
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
        "-c",
        "core.quotepath=false",
        "status",
        "--porcelain=v2",
        "--branch",
      ],
      cwd,
      env: {
        ...unsetInheritedRepositoryEnv(inheritedEnv, platform),
        GIT_OPTIONAL_LOCKS: "0",
      },
      timeout: Duration.millis(timeoutMs),
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: PROMPT_SUGGESTION_GIT_STATUS_MAX_OUTPUT_BYTES,
      outputMode: "truncate",
    })
    .pipe(
      Effect.map((result) =>
        result.timedOut || result.code !== 0
          ? null
          : parseGitStatusPorcelainV2(result.stdout, { truncated: result.stdoutTruncated }),
      ),
      Effect.orElseSucceed(() => null),
      Effect.catchDefect(() => Effect.succeed(null)),
    );
});
