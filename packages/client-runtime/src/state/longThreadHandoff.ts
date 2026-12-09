import type { OrchestrationV2Run, RunId, ThreadId } from "@t3tools/contracts";
import {
  cancelledBeforeStart,
  continuationParentRunId,
  isCountedActiveTurnRun,
  isNonConversationWakeMessage,
  isScheduledFreshRun,
} from "@t3tools/shared/orchestrationV2ContextBoundary";

import type { ThreadStructure, ThreadStructureTurnItem } from "./models.ts";

export const LONG_THREAD_HANDOFF_TURN_THRESHOLD = 40;
const LONG_THREAD_HANDOFF_REMINDER_STEP = 20;
export const LONG_THREAD_HANDOFF_MANUAL_MIN_TURNS = 1;

const THREAD_HANDOFF_REQUEST_PREFIX =
  "Prepare a concise handoff summary for continuing this work in a fresh thread.";

export const THREAD_HANDOFF_REQUEST_PROMPT = [
  THREAD_HANDOFF_REQUEST_PREFIX,
  "Do not call tools, inspect files, run commands, or edit anything.",
  "Respond in the primary language used in this conversation with a compact, self-contained handoff brief covering:",
  "1. Goal and current scope",
  "2. Confirmed decisions and hard constraints",
  "3. Current state (branch/worktree, key modified files, verified tests/checks)",
  "4. Linked PRs, issues, or external references (if any)",
  "5. Remaining items and the immediate next step",
].join("\n");

export function isThreadHandoffRequest(text: string): boolean {
  return text.trim().startsWith(THREAD_HANDOFF_REQUEST_PREFIX);
}

const SUPPRESSED_AUTO_OFFER_PROJECT_DIR_NAMES = new Set([".z3-code-dot", ".ze-code-dot"]);
const SUPPRESSED_AUTO_OFFER_PROJECT_TITLES = new Set(["Z3 Dot", "Ze Dot"]);

export type LongThreadHandoffProject = {
  readonly title?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
};

function workspaceRootBasename(workspaceRoot: string | null | undefined): string | null {
  if (typeof workspaceRoot !== "string") return null;
  const trimmed = workspaceRoot.trim().replace(/[\\/]+$/, "");
  if (trimmed.length === 0) return null;
  const lastSeparator = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const basename = lastSeparator === -1 ? trimmed : trimmed.slice(lastSeparator + 1);
  return basename.length > 0 ? basename : null;
}

export function isLongThreadHandoffAutoOfferSuppressedForProject(
  project: LongThreadHandoffProject | null | undefined,
): boolean {
  if (project == null) return false;
  const basename = workspaceRootBasename(project.workspaceRoot);
  if (basename !== null && SUPPRESSED_AUTO_OFFER_PROJECT_DIR_NAMES.has(basename)) {
    return true;
  }
  const title = project.title?.trim();
  return title !== undefined && SUPPRESSED_AUTO_OFFER_PROJECT_TITLES.has(title);
}

type HandoffEligibleThread = Pick<
  ThreadStructure["thread"],
  "lineage" | "delegatedFrom" | "workflowRun" | "archivedAt"
>;

export function isEligibleForLongThreadHandoff(
  thread: HandoffEligibleThread | null | undefined,
): boolean {
  if (thread == null) return false;
  if (thread.archivedAt !== null) return false;
  if (thread.lineage.sideChat === true) return false;
  if (thread.lineage.relationshipToParent === "subagent") return false;
  if (thread.delegatedFrom !== undefined) return false;
  if (thread.workflowRun !== undefined) return false;
  return true;
}

type HandoffProjection = Pick<ThreadStructure, "thread" | "runs" | "turnItems"> &
  Partial<Pick<ThreadStructure, "messages" | "activeTurnSummary">>;
type HandoffRunsProjection = Pick<
  HandoffProjection,
  "runs" | "turnItems" | "messages" | "activeTurnSummary"
>;

function findRunUserMessageItem(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  turnItems: ReadonlyArray<ThreadStructureTurnItem>,
): Extract<ThreadStructureTurnItem, { readonly type: "user_message" }> | undefined {
  let matched: Extract<ThreadStructureTurnItem, { readonly type: "user_message" }> | undefined;
  for (const item of turnItems) {
    if (item.type !== "user_message") continue;
    if (item.runId === run.id) {
      if (matched?.runId !== run.id || item.ordinal < matched.ordinal) matched = item;
    } else if (matched === undefined && item.messageId === run.userMessageId) {
      matched = item;
    }
  }
  return matched;
}

function findRunLatestAssistantItemId(
  runId: RunId,
  turnItems: ReadonlyArray<ThreadStructureTurnItem>,
): string | null {
  let latest: Extract<ThreadStructureTurnItem, { readonly type: "assistant_message" }> | undefined;
  for (const item of turnItems) {
    if (item.type !== "assistant_message" || item.runId !== runId) continue;
    if (latest === undefined || item.ordinal >= latest.ordinal) latest = item;
  }
  return latest?.id ?? null;
}

function isActiveRunStatus(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "preparing" || status === "starting" || status === "running" || status === "waiting"
  );
}

function resolveOriginRun(
  run: OrchestrationV2Run,
  runById: ReadonlyMap<RunId, OrchestrationV2Run>,
): OrchestrationV2Run {
  const seen = new Set<RunId>([run.id]);
  let current = run;
  while (true) {
    const parentId = continuationParentRunId(current);
    if (parentId === undefined || seen.has(parentId)) return current;
    const parent = runById.get(parentId);
    if (parent === undefined) return current;
    seen.add(parentId);
    current = parent;
  }
}

/**
 * Bounded client snapshots page out older runs and turnItems. Only treat a `freshContext` run as a
 * manual `/clear` boundary when its prompt is loaded and confirmed not to be a scheduled fresh run,
 * so paged-out cron runs cannot falsely reset the client turn count.
 */
function clientContextBoundaryOrdinal(
  projection: Pick<HandoffRunsProjection, "runs" | "turnItems" | "messages">,
): number {
  let boundary = 0;
  for (const run of projection.runs) {
    if (
      run.freshContext !== true ||
      run.status === "queued" ||
      cancelledBeforeStart(run) ||
      run.ordinal <= boundary
    ) {
      continue;
    }
    const prompt = findRunUserMessageItem(run, projection.turnItems);
    if (prompt !== undefined) {
      if (prompt.scheduledTaskId != null) continue;
      boundary = run.ordinal;
      continue;
    }
    const message = projection.messages?.find((candidate) => candidate.id === run.userMessageId);
    if (message === undefined || message.scheduledTaskId != null) continue;
    boundary = run.ordinal;
  }
  return boundary;
}

/** Counts conversation turns in the active context since the latest `/clear` boundary. */
export function activeTurnsSinceContextBoundary(
  projection: HandoffRunsProjection | null | undefined,
): number {
  if (projection == null) return 0;
  const boundary = clientContextBoundaryOrdinal(projection);
  const summary = projection.activeTurnSummary;
  const messageById =
    projection.messages === undefined
      ? undefined
      : new Map(projection.messages.map((message) => [String(message.id), message]));

  // When no live `/clear` occurred past the server's settled watermark, reuse its authoritative
  // baseline and only add turns from runs after `throughRunOrdinal`.
  if (summary !== undefined && boundary <= summary.throughRunOrdinal) {
    let delta = 0;
    for (const run of projection.runs) {
      if (run.ordinal <= summary.throughRunOrdinal) continue;
      if (isCountedActiveTurnRun(run, projection, messageById)) delta += 1;
    }
    return summary.count + delta;
  }

  let count = 0;
  for (const run of projection.runs) {
    if (run.ordinal < boundary) continue;
    if (isCountedActiveTurnRun(run, projection, messageById)) count += 1;
  }
  return count;
}

export function longThreadHandoffMilestone(
  turnCount: number,
  threshold = LONG_THREAD_HANDOFF_TURN_THRESHOLD,
  step = LONG_THREAD_HANDOFF_REMINDER_STEP,
): number | null {
  if (turnCount < threshold) return null;
  return threshold + Math.floor((turnCount - threshold) / step) * step;
}

export type LatestHandoffSummaryRun =
  | { readonly status: "summarizing"; readonly runId: RunId }
  | { readonly status: "ready"; readonly runId: RunId; readonly assistantItemId: string };

/**
 * Checks whether the latest conversation run since the active context boundary is a handoff
 * summary request, either still generating or completed with an assistant reply.
 */
export function latestHandoffSummaryRun(
  projection: HandoffRunsProjection | null | undefined,
): LatestHandoffSummaryRun | null {
  if (projection == null) return null;
  const boundary = clientContextBoundaryOrdinal(projection);
  const runById = new Map(projection.runs.map((run) => [run.id, run]));
  const messageById =
    projection.messages === undefined
      ? undefined
      : new Map(projection.messages.map((message) => [String(message.id), message]));
  let latestRun: OrchestrationV2Run | undefined;
  for (const run of projection.runs) {
    if (run.ordinal < boundary) continue;
    if (run.status === "rolled_back" || run.status === "queued") continue;
    if (cancelledBeforeStart(run)) continue;
    if (isScheduledFreshRun(run, projection.turnItems, projection.messages)) continue;
    const originRun = resolveOriginRun(run, runById);
    const originMessage = messageById?.get(String(originRun.userMessageId));
    if (isNonConversationWakeMessage(originMessage)) continue;
    if (latestRun === undefined || run.ordinal > latestRun.ordinal) latestRun = run;
  }
  if (latestRun === undefined) return null;
  const originRun = resolveOriginRun(latestRun, runById);
  const promptText =
    findRunUserMessageItem(latestRun, projection.turnItems)?.text ??
    findRunUserMessageItem(originRun, projection.turnItems)?.text ??
    null;
  if (promptText === null || !isThreadHandoffRequest(promptText)) return null;
  if (isActiveRunStatus(latestRun.status)) {
    return { status: "summarizing", runId: latestRun.id };
  }
  if (latestRun.status === "completed") {
    const assistantItemId =
      findRunLatestAssistantItemId(latestRun.id, projection.turnItems) ??
      findRunLatestAssistantItemId(originRun.id, projection.turnItems);
    if (assistantItemId !== null) {
      return { status: "ready", runId: latestRun.id, assistantItemId };
    }
  }
  return null;
}

export type LongThreadHandoffState =
  | { readonly kind: "none"; readonly turnCount: number }
  | { readonly kind: "summarizing"; readonly turnCount: number; readonly runId: RunId }
  | {
      readonly kind: "ready";
      readonly turnCount: number;
      readonly runId: RunId;
      readonly assistantItemId: string;
    }
  | { readonly kind: "offer"; readonly turnCount: number; readonly milestone: number };

export function deriveLongThreadHandoffState(input: {
  readonly projection: HandoffProjection | null | undefined;
  readonly project?: LongThreadHandoffProject | null | undefined;
  readonly canOperateThread: boolean;
  readonly dismissedMilestone: number | null;
  readonly dismissedReadyRunId?: RunId | null;
  readonly threshold?: number;
  readonly reminderStep?: number;
}): LongThreadHandoffState {
  const { projection } = input;
  if (projection == null || !isEligibleForLongThreadHandoff(projection.thread)) {
    return { kind: "none", turnCount: 0 };
  }
  const turnCount = activeTurnsSinceContextBoundary(projection);
  const summaryRun = latestHandoffSummaryRun(projection);
  if (summaryRun?.status === "summarizing") {
    return { kind: "summarizing", turnCount, runId: summaryRun.runId };
  }
  if (!input.canOperateThread) {
    return { kind: "none", turnCount };
  }
  if (summaryRun?.status === "ready") {
    if (input.dismissedReadyRunId === summaryRun.runId) {
      return { kind: "none", turnCount };
    }
    return {
      kind: "ready",
      turnCount,
      runId: summaryRun.runId,
      assistantItemId: summaryRun.assistantItemId,
    };
  }
  if (isLongThreadHandoffAutoOfferSuppressedForProject(input.project)) {
    return { kind: "none", turnCount };
  }
  const milestone = longThreadHandoffMilestone(turnCount, input.threshold, input.reminderStep);
  if (
    milestone !== null &&
    (input.dismissedMilestone === null || milestone > input.dismissedMilestone)
  ) {
    return { kind: "offer", turnCount, milestone };
  }
  return { kind: "none", turnCount };
}

export function buildNewThreadHandoffDraft(input: {
  readonly sourceThreadId: ThreadId;
  readonly sourceThreadTitle: string;
  readonly summary: string;
  readonly followUpDraft?: string | null | undefined;
}): string {
  const title = input.sourceThreadTitle.trim() || "previous thread";
  const summary = input.summary.trim();
  const followUp = input.followUpDraft?.trim() ?? "";
  const lines = [
    `Continuing from thread "${title}" (id: ${input.sourceThreadId}).`,
    "Use the handoff summary below as the baseline. Only call t3_thread_read for a specific itemId if a required detail is missing; do not re-read the whole source thread.",
    "",
    "## Handoff summary",
    "",
    summary,
    "",
    "## Next step",
    "",
    ...(followUp.length > 0 ? [followUp] : [""]),
  ];
  return lines.join("\n");
}
