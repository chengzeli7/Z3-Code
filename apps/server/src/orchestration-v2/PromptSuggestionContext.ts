import { isInternalPromptMessage } from "@t3tools/provider-core/server/promptSuggestion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type {
  MessageId,
  OrchestrationV2AppThread,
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
export const PROMPT_SUGGESTION_SUMMARY_RUN_LIMIT = 3;
export const PROMPT_SUGGESTION_EARLIEST_USER_MESSAGE_SCAN_LIMIT = 24;
export const PROMPT_SUGGESTION_GIT_STATUS_TIMEOUT_MS = 1_500;

const PROMPT_SUGGESTION_LATEST_ASSISTANT_CHAR_LIMIT = 2_500;
const PROMPT_SUGGESTION_RECENT_HISTORY_ASSISTANT_CHAR_LIMIT = 900;
const PROMPT_SUGGESTION_OLDER_HISTORY_ASSISTANT_CHAR_LIMIT = 360;
const PROMPT_SUGGESTION_LATEST_USER_CHAR_LIMIT = 1_200;
const PROMPT_SUGGESTION_RECENT_HISTORY_USER_CHAR_LIMIT = 600;
const PROMPT_SUGGESTION_OLDER_HISTORY_USER_CHAR_LIMIT = 240;
const PROMPT_SUGGESTION_THREAD_GOAL_MAX_CHARS = 260;
const PROMPT_SUGGESTION_STYLE_SAMPLE_MAX_COUNT = 8;
const PROMPT_SUGGESTION_STYLE_SAMPLE_CHAR_LIMIT = 120;
const PROMPT_SUGGESTION_STYLE_SAMPLE_RAW_MAX_CHARS = 500;
const PROMPT_SUGGESTION_TURN_SUMMARY_CHAR_LIMIT = 420;
const PROMPT_SUGGESTION_TRUNCATION_MARKER = "\n...\n";

const PROMPT_SUGGESTION_PROFILE_SECTION = "沟通与边界";
const PROMPT_SUGGESTION_TODOS_SECTIONS = ["等你拍板", "在途派活"] as const;
const PROMPT_SUGGESTION_PROFILE_MAX_CHARS = 260;
const PROMPT_SUGGESTION_TODOS_MAX_CHARS = 360;
const PROMPT_SUGGESTION_WORKSPACE_CONTEXT_MAX_CHARS = 650;
const EMPTY_PLACEHOLDER_ITEM_PATTERN = /^(?:无|暂无|none|n\/a|-+|—+)$/i;

const PROMPT_SUGGESTION_GIT_STATUS_MAX_OUTPUT_BYTES = 64 * 1024;
const PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_CHARS = 320;
const PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_FILES = 5;
const PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_PATH_CHARS = 48;
const PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_BRANCH_CHARS = 60;

const SENSITIVE_FILENAME_PATTERNS: ReadonlyArray<RegExp> = [
  /^\.env(?:\..+)?$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|crt|der)$/i,
  /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\..*)?$/i,
  /^(?:\.npmrc|\.netrc|\.pypirc|\.dockercfg|\.htpasswd|\.secrets?)$/i,
  /^(?:secrets?|credentials?|tokens?|passwords?)\.(?:json|ya?ml|toml|ini|txt|conf|cfg|env)$/i,
];
const INLINE_SECRET_PATTERN =
  /(?:gh[pousr]_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{10,}|bearer\s+[A-Za-z0-9._~+/-]{12,})/i;

export const PROMPT_SUGGESTION_SUMMARY_TURN_ITEM_TYPES: ReadonlyArray<
  OrchestrationV2TurnItem["type"]
> = [
  "file_change",
  "command_execution",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
  "proposed_plan",
];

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
  readonly samplePaths: ReadonlyArray<string>;
  readonly totalChangedFiles: number;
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

function isSilentReceipt(text: string): boolean {
  return /^(?:NO_REPLY|已(?:静默)?(?:同步|更新|记录)台账|(?:已同步通知[^。！？!?\n]{0,120}[，,。]\s*)?T\d+\s*已(?:绑定(?:执行中)?|更新台账|登记|同步))[。.]?$/i.test(
    text.trim(),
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

export function extractPromptSuggestionThreadGoal(input: {
  readonly earliestUserMessages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly recentMessages: ReadonlyArray<
    OrchestrationV2ConversationMessage & { readonly role: "user" | "assistant" }
  >;
  readonly historyExceedsWindow: boolean;
}): string | undefined {
  if (!input.historyExceedsWindow) return undefined;
  const earliestValidUser = input.earliestUserMessages.find(
    (message) => message.role === "user" && isEligiblePromptSuggestionMessage(message),
  );
  if (earliestValidUser === undefined) return undefined;
  const normalized = earliestValidUser.text.trim().replace(/\s+/g, " ");
  if (normalized.length === 0) return undefined;
  const alreadyInConversation = input.recentMessages.some(
    (message) =>
      message.id === earliestValidUser.id ||
      (message.role === "user" && message.text.trim().replace(/\s+/g, " ") === normalized),
  );
  if (alreadyInConversation) return undefined;
  return clipPromptSuggestionContext(normalized, PROMPT_SUGGESTION_THREAD_GOAL_MAX_CHARS);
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
      raw.length > PROMPT_SUGGESTION_STYLE_SAMPLE_RAW_MAX_CHARS ||
      raw.includes("```") ||
      raw.split("\n").length > 6
    ) {
      continue;
    }
    const normalized = raw.replace(/\s+/g, " ");
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const clipped =
      normalized.length <= PROMPT_SUGGESTION_STYLE_SAMPLE_CHAR_LIMIT
        ? normalized
        : `${normalized.slice(0, PROMPT_SUGGESTION_STYLE_SAMPLE_CHAR_LIMIT - 3).trimEnd()}...`;
    samples.push(clipped);
    if (samples.length >= PROMPT_SUGGESTION_STYLE_SAMPLE_MAX_COUNT) break;
  }
  return samples.toReversed();
}

function formatPromptSuggestionPullRequestSummary(
  thread: Pick<
    OrchestrationV2AppThread,
    "pullRequests" | "linkedPullRequest" | "branchPullRequest"
  >,
): string | null {
  const visiblePrs = (thread.pullRequests ?? []).filter((pr) => pr.source !== "stack-dismissed");
  const primaryPr = visiblePrs.find((pr) => pr.snapshot?.state === "open") ?? visiblePrs.at(-1);
  if (primaryPr !== undefined) {
    const snapshot = primaryPr.snapshot;
    if (snapshot === null) {
      return `PR #${primaryPr.number}`;
    }
    const state = snapshot.state === "open" && snapshot.isDraft ? "draft" : snapshot.state;
    const checks =
      snapshot.state === "open" && snapshot.checksState !== undefined
        ? `, checks ${snapshot.checksState}`
        : "";
    return `PR #${primaryPr.number} (${state}${checks})`;
  }
  const fallbackPr = thread.linkedPullRequest ?? thread.branchPullRequest;
  return fallbackPr ? `PR #${fallbackPr.number}` : null;
}

function isFailedCommandTurnItem(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "command_execution" &&
    (item.status === "failed" ||
      item.outputIndicatesFailure === true ||
      (item.exitCode !== undefined && item.exitCode !== 0))
  );
}

function summarizeTurnItemsActivity(
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): string | null {
  const editedFiles = new Set<string>();
  let commandCount = 0;
  let failedCommandCount = 0;
  let searchCount = 0;
  let toolCount = 0;
  let failedToolCount = 0;
  let subagentCount = 0;
  let proposedPlanCount = 0;

  for (const item of turnItems) {
    switch (item.type) {
      case "file_change":
        editedFiles.add(item.fileName);
        break;
      case "command_execution":
        commandCount += 1;
        if (isFailedCommandTurnItem(item)) {
          failedCommandCount += 1;
        }
        break;
      case "file_search":
      case "web_search":
        searchCount += 1;
        break;
      case "dynamic_tool":
        toolCount += 1;
        if (item.status === "failed") {
          failedToolCount += 1;
        }
        break;
      case "subagent":
        subagentCount += 1;
        break;
      case "proposed_plan":
        proposedPlanCount += 1;
        break;
      default:
        break;
    }
  }

  const activityParts: Array<string> = [];
  if (editedFiles.size > 0) {
    activityParts.push(`edited ${editedFiles.size} file${editedFiles.size === 1 ? "" : "s"}`);
  }
  if (commandCount > 0) {
    const cmdStatus = failedCommandCount > 0 ? `${failedCommandCount} failed` : "ok";
    activityParts.push(`ran ${commandCount} cmd${commandCount === 1 ? "" : "s"} (${cmdStatus})`);
  }
  if (searchCount > 0) {
    activityParts.push(`${searchCount} search${searchCount === 1 ? "" : "es"}`);
  }
  if (toolCount > 0) {
    const toolStatus = failedToolCount > 0 ? ` (${failedToolCount} failed)` : "";
    activityParts.push(`${toolCount} tool call${toolCount === 1 ? "" : "s"}${toolStatus}`);
  }
  if (subagentCount > 0) {
    activityParts.push(`${subagentCount} subagent${subagentCount === 1 ? "" : "s"}`);
  }
  if (proposedPlanCount > 0) {
    activityParts.push("proposed plan");
  }
  return activityParts.length > 0 ? activityParts.join(", ") : null;
}

export function buildPromptSuggestionTurnSummary(input: {
  readonly thread: Pick<
    OrchestrationV2AppThread,
    "title" | "pullRequests" | "linkedPullRequest" | "branchPullRequest"
  >;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly latestRunId: RunId;
}): string | undefined {
  const sections: Array<string> = [];

  const title = input.thread.title.trim().replace(/\s+/g, " ");
  if (title.length > 0 && title.toLowerCase() !== "new thread") {
    const clippedTitle = title.length <= 60 ? title : `${title.slice(0, 57).trimEnd()}...`;
    sections.push(`Thread: ${clippedTitle}`);
  }

  const prSummary = formatPromptSuggestionPullRequestSummary(input.thread);
  if (prSummary !== null) {
    sections.push(prSummary);
  }

  const latestTurnItems: Array<OrchestrationV2TurnItem> = [];
  const priorTurnItems: Array<OrchestrationV2TurnItem> = [];
  for (const item of input.turnItems) {
    if (item.runId === input.latestRunId) {
      latestTurnItems.push(item);
    } else if (item.runId !== null) {
      priorTurnItems.push(item);
    }
  }

  const latestActivity = summarizeTurnItemsActivity(latestTurnItems);
  if (latestActivity !== null) {
    sections.push(`Latest run: ${latestActivity}`);
  }

  const priorActivity = summarizeTurnItemsActivity(priorTurnItems);
  if (priorActivity !== null) {
    sections.push(`Prior recent: ${priorActivity}`);
  }

  if (sections.length === 0) return undefined;
  const line = sections.join(" | ").replace(/\s+/g, " ").trim();
  return clipPromptSuggestionContext(line, PROMPT_SUGGESTION_TURN_SUMMARY_CHAR_LIMIT);
}

function normalizeMarkdownHeadingTitle(rawHeading: string): string {
  return rawHeading
    .trim()
    .replace(/\s+#+$/, "")
    .replace(/\s*[（(][^）)]*[）)]\s*$/, "")
    .trim();
}

function extractMarkdownLevel2SectionLines(
  markdown: string,
  targetHeading: string,
): ReadonlyArray<string> {
  const lines = markdown.split(/\r?\n/);
  const collected: Array<string> = [];
  let inCodeFence = false;
  let inTargetSection = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    const headingMatch = /^(#{1,2})\s+(.+?)\s*$/.exec(line);
    if (headingMatch !== null) {
      const level = headingMatch[1]!.length;
      const title = normalizeMarkdownHeadingTitle(headingMatch[2]!);
      if (level === 2 && title === targetHeading) {
        inTargetSection = true;
      } else if (inTargetSection) {
        break;
      }
      continue;
    }
    if (inTargetSection) {
      collected.push(line);
    }
  }
  return collected;
}

function sanitizeWorkspaceMemoryItem(raw: string): string {
  const cleaned = raw
    // Keep readable label of Markdown links; drop bare URL or threadId labels.
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string) => {
      const trimmedLabel = label.trim();
      if (
        trimmedLabel.length === 0 ||
        /^(?:https?|t3|conversation|file):\/\//i.test(trimmedLabel) ||
        /^thread[_-]?id\s*[:=]/i.test(trimmedLabel)
      ) {
        return "";
      }
      return trimmedLabel;
    })
    // Drop threadId references and bare URLs / deep links.
    .replace(/`?\bthread[_-]?id\s*[:=]\s*["']?[^\s,，;；)）\]】"'`]+["']?`?/gi, "")
    .replace(/(?:https?|t3|conversation|file):\/\/[^\s)）\]】>,"'`]+/gi, "")
    // Remove empty or punctuation-only parentheticals left after stripping noise.
    .replace(/[（([【]\s*[,，;；|·/—\-:：\s]*\s*[）)\]】]/g, "")
    .replace(/([（([【])[,，;；|·/—\-\s]+/g, "$1")
    .replace(/[,，;；|·/—\-\s]+([）)\]】])/g, "$1")
    .replace(/(?:\s*[|·]\s*){2,}/g, " | ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,，;；|·/—\-:\s]+|[,，;；|·/—\-:\s]+$/g, "")
    .trim();

  return EMPTY_PLACEHOLDER_ITEM_PATTERN.test(cleaned) ? "" : cleaned;
}

function extractBulletItemsFromSectionLines(
  lines: ReadonlyArray<string>,
  options: { readonly incompleteOnly: boolean },
): ReadonlyArray<string> {
  const items: Array<string> = [];
  const seen = new Set<string>();
  let completedParentIndent: number | null = null;
  for (const line of lines) {
    const bulletMatch = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
    if (bulletMatch === null) continue;
    const indent = bulletMatch[1]!.length;
    if (completedParentIndent !== null) {
      if (indent > completedParentIndent) continue;
      completedParentIndent = null;
    }
    let content = bulletMatch[2]!.trim();
    const checkboxMatch = /^\[([^\]]?)\]\s*(.*)$/.exec(content);
    if (checkboxMatch !== null) {
      const marker = checkboxMatch[1]!.trim().toLowerCase();
      const isCompleted = marker === "x" || marker === "-" || marker === "~";
      if (options.incompleteOnly && isCompleted) {
        completedParentIndent = indent;
        continue;
      }
      content = checkboxMatch[2]!.trim();
    } else if (options.incompleteOnly && /^~~.+~~$/.test(content)) {
      completedParentIndent = indent;
      continue;
    }
    const cleaned = sanitizeWorkspaceMemoryItem(content);
    if (cleaned.length === 0) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(cleaned);
  }
  return items;
}

function formatBoundedSectionLine(
  label: string,
  items: ReadonlyArray<string>,
  maxChars: number,
): string | null {
  if (items.length === 0) return null;
  const prefix = `${label}: `;
  if (maxChars <= prefix.length + 3) return null;
  const joined: Array<string> = [];
  let length = prefix.length;
  for (const item of items) {
    const separator = joined.length === 0 ? "" : "；";
    if (length + separator.length + item.length <= maxChars) {
      joined.push(item);
      length += separator.length + item.length;
    } else {
      const remaining = maxChars - length - separator.length;
      if (joined.length === 0 || remaining >= 16) {
        joined.push(clipPromptSuggestionContext(item, Math.max(4, remaining)));
      }
      break;
    }
  }
  return clipPromptSuggestionContext(`${prefix}${joined.join("；")}`, maxChars);
}

function extractPromptSuggestionProfileContext(markdown: string): string | null {
  const lines = extractMarkdownLevel2SectionLines(markdown, PROMPT_SUGGESTION_PROFILE_SECTION);
  const items = extractBulletItemsFromSectionLines(lines, { incompleteOnly: false });
  return formatBoundedSectionLine(
    PROMPT_SUGGESTION_PROFILE_SECTION,
    items,
    PROMPT_SUGGESTION_PROFILE_MAX_CHARS,
  );
}

function extractPromptSuggestionTodosContext(markdown: string): string | null {
  const extracted = PROMPT_SUGGESTION_TODOS_SECTIONS.map((heading) => ({
    heading,
    items: extractBulletItemsFromSectionLines(
      extractMarkdownLevel2SectionLines(markdown, heading),
      { incompleteOnly: true },
    ),
  })).filter((entry) => entry.items.length > 0);
  if (extracted.length === 0) return null;

  if (extracted.length === 1) {
    const only = extracted[0]!;
    return formatBoundedSectionLine(only.heading, only.items, PROMPT_SUGGESTION_TODOS_MAX_CHARS);
  }

  const [first, second] = extracted as [(typeof extracted)[number], (typeof extracted)[number]];
  const fullFirstLen = `${first.heading}: ${first.items.join("；")}`.length;
  const fullSecondLen = `${second.heading}: ${second.items.join("；")}`.length;
  const availableForContent = PROMPT_SUGGESTION_TODOS_MAX_CHARS - 1;
  const half = Math.floor(availableForContent / 2);
  let firstBudget = half;
  let secondBudget = availableForContent - half;
  if (fullFirstLen < firstBudget) {
    firstBudget = fullFirstLen;
    secondBudget = availableForContent - firstBudget;
  } else if (fullSecondLen < secondBudget) {
    secondBudget = fullSecondLen;
    firstBudget = availableForContent - secondBudget;
  }
  const lines = [
    formatBoundedSectionLine(first.heading, first.items, firstBudget),
    formatBoundedSectionLine(second.heading, second.items, secondBudget),
  ].filter((line): line is string => line !== null);
  return lines.length === 0
    ? null
    : clipPromptSuggestionContext(lines.join("\n"), PROMPT_SUGGESTION_TODOS_MAX_CHARS);
}

export function buildPromptSuggestionWorkspaceContext(input: {
  readonly profileMarkdown?: string | null;
  readonly todosMarkdown?: string | null;
}): string | undefined {
  const sections: Array<string> = [];
  if (typeof input.profileMarkdown === "string" && input.profileMarkdown.trim().length > 0) {
    const profile = extractPromptSuggestionProfileContext(input.profileMarkdown);
    if (profile !== null) sections.push(profile);
  }
  if (typeof input.todosMarkdown === "string" && input.todosMarkdown.trim().length > 0) {
    const todos = extractPromptSuggestionTodosContext(input.todosMarkdown);
    if (todos !== null) sections.push(todos);
  }
  if (sections.length === 0) return undefined;
  return clipPromptSuggestionContext(
    sections.join("\n"),
    PROMPT_SUGGESTION_WORKSPACE_CONTEXT_MAX_CHARS,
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

function unquoteGitPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function sanitizeWorkspaceRelativePath(rawPath: string): string | null {
  const unquoted = unquoteGitPath(rawPath);
  const normalized = stripControlAndTagChars(unquoted)
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized.startsWith("~") ||
    /^[a-zA-Z]:\//.test(normalized) ||
    /(?:^|\/)\.\.(?:\/|$)/.test(normalized) ||
    INLINE_SECRET_PATTERN.test(normalized)
  ) {
    return null;
  }
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) return null;
  const basename = segments.at(-1)!;
  if (SENSITIVE_FILENAME_PATTERNS.some((pattern) => pattern.test(basename))) {
    return null;
  }
  if (normalized.length <= PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_PATH_CHARS) {
    return normalized;
  }
  const tailSegments = segments.slice(-2).join("/");
  if (tailSegments.length + 4 <= PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_PATH_CHARS) {
    return `.../${tailSegments}`;
  }
  return `...${normalized.slice(-(PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_PATH_CHARS - 3))}`;
}

function extractPorcelainV2FieldTail(line: string, spaceCount: number): string | null {
  let seen = 0;
  for (let index = 0; index < line.length; index += 1) {
    if (line.charCodeAt(index) === 0x20) {
      seen += 1;
      if (seen === spaceCount) {
        return line.slice(index + 1);
      }
    }
  }
  return null;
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

  const seenRawPaths = new Set<string>();
  const samplePaths: Array<string> = [];
  const seenSamplePaths = new Set<string>();

  const recordPath = (rawPath: string | null) => {
    if (rawPath === null) return;
    const rawKey = rawPath.trim();
    if (rawKey.length === 0) return;
    seenRawPaths.add(rawKey);
    if (samplePaths.length >= PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_FILES) return;
    const sanitized = sanitizeWorkspaceRelativePath(rawKey);
    if (sanitized !== null && !seenSamplePaths.has(sanitized)) {
      seenSamplePaths.add(sanitized);
      samplePaths.push(sanitized);
    }
  };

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

    if (line.startsWith("1 ") && line.length >= 4) {
      sawHeaderOrEntry = true;
      const x = line[2];
      const y = line[3];
      if (x !== ".") stagedCount += 1;
      if (y !== ".") unstagedCount += 1;
      recordPath(extractPorcelainV2FieldTail(line, 8));
      continue;
    }

    if (line.startsWith("2 ") && line.length >= 4) {
      sawHeaderOrEntry = true;
      const x = line[2];
      const y = line[3];
      if (x !== ".") stagedCount += 1;
      if (y !== ".") unstagedCount += 1;
      const tail = extractPorcelainV2FieldTail(line, 9);
      const tabIndex = tail === null ? -1 : tail.indexOf("\t");
      recordPath(tail === null ? null : tabIndex === -1 ? tail : tail.slice(0, tabIndex));
      continue;
    }

    if (line.startsWith("u ") && line.length >= 4) {
      sawHeaderOrEntry = true;
      unmergedCount += 1;
      recordPath(extractPorcelainV2FieldTail(line, 10));
      continue;
    }

    if (line.startsWith("? ")) {
      sawHeaderOrEntry = true;
      untrackedCount += 1;
      recordPath(line.slice(2));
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
    samplePaths,
    totalChangedFiles: seenRawPaths.size,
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

  let filesSegment = "";
  if (gitState.samplePaths.length > 0) {
    const remainingBudget =
      PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_CHARS - header.length - failureSuffix.length;
    const prefix = " | files: ";
    if (remainingBudget > prefix.length + 4) {
      const selected: Array<string> = [];
      let used = prefix.length;
      for (const samplePath of gitState.samplePaths) {
        const sep = selected.length === 0 ? "" : ", ";
        if (used + sep.length + samplePath.length <= remainingBudget) {
          selected.push(samplePath);
          used += sep.length + samplePath.length;
        } else {
          break;
        }
      }
      if (selected.length > 0) {
        const hiddenCount = Math.max(0, gitState.totalChangedFiles - selected.length);
        const moreText = hiddenCount > 0 ? `, +${hiddenCount} more` : "";
        const suffix = used + moreText.length <= remainingBudget ? moreText : "";
        filesSegment = `${prefix}${selected.join(", ")}${suffix}`;
      }
    }
  }

  const combined = stripControlAndTagChars(`${header}${filesSegment}${failureSuffix}`);
  if (combined.length === 0) return undefined;
  return clipPromptSuggestionContext(combined, PROMPT_SUGGESTION_WORKSPACE_STATE_MAX_CHARS);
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
