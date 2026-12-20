import * as DateTime from "effect/DateTime";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import {
  isLiveSubagentTurnItem,
  waitingOnSubagentsLabel,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { liveThoughtLine } from "@t3tools/client-runtime/work-log/presentation";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, part, plural } from "gt-react";
import { m, type MessageResolver } from "../../i18n/messages";
import type { WorkLogEntry } from "../../session-logic";
import { sliceThoughtPreviewSource } from "./TimelineWorkEntryRow.logic";

/** Minimum interval between live thought stage title transitions to prevent rapid flicker. */
export const THOUGHT_STAGE_THROTTLE_MS = 1_500;

/** Seconds without a new stage title or reasoning output before showing elapsed time. */
export const LONG_THINKING_HINT_THRESHOLD_SECONDS = 20;

/** Seconds without a new stage title or reasoning output before offering an explicit interrupt hint. */
export const LONG_THINKING_INTERRUPT_THRESHOLD_SECONDS = 120;

const GENERIC_REASONING_TITLES = new Set(["thought", "thinking", "reasoning"]);

export interface SubagentWaitSummary {
  readonly totalCount: number;
  readonly activeCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
  readonly subagents: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
}

export interface ThrottledStageState {
  readonly displayed: string;
  readonly lastCommittedAtMs: number | null;
  readonly pending: string | null;
  readonly pendingDueAtMs: number | null;
}

export const INITIAL_THROTTLED_STAGE_STATE: ThrottledStageState = {
  displayed: "",
  lastCommittedAtMs: null,
  pending: null,
  pendingDueAtMs: null,
};

export type ThinkingStallPhase = "normal" | "long" | "interruptible";

export interface ThinkingStallState {
  readonly phase: ThinkingStallPhase;
  readonly stallSeconds: number;
  readonly elapsedSeconds: number;
}

export function summarizeSubagentWait(
  subagents: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): SubagentWaitSummary | null {
  // Multiple sends to one remote thread represent a single agent. Keep its active
  // request ahead of queued follow-ups, or its latest result once it has settled.
  const remoteIndexes = new Map<string, number>();
  const agents: OrchestrationV2ProjectedTurnItem[] = [];
  for (const entry of subagents) {
    const { item } = entry;
    if (item.type !== "subagent") continue;
    if (item.remoteChild) {
      const key = JSON.stringify([item.remoteChild.environmentId, item.remoteChild.threadId]);
      const index = remoteIndexes.get(key);
      if (index !== undefined) {
        const current = agents[index]!.item;
        if (
          !isLiveSubagentTurnItem(current) ||
          (current.status === "pending" && isLiveSubagentTurnItem(item))
        ) {
          agents[index] = entry;
        }
        continue;
      }
      remoteIndexes.set(key, agents.length);
    }
    agents.push(entry);
  }
  let activeCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  for (const entry of agents) {
    const item = entry.item;
    if (item.type !== "subagent") continue;
    if (isLiveSubagentTurnItem(item)) {
      activeCount += 1;
    } else if (item.status === "completed") {
      completedCount += 1;
    } else if (item.status === "failed") {
      failedCount += 1;
    }
  }
  if (activeCount === 0) return null;
  return {
    totalCount: agents.length,
    activeCount,
    completedCount,
    failedCount,
    subagents: agents,
  };
}

export function subagentWaitSummaryEqual(
  left: SubagentWaitSummary | undefined,
  right: SubagentWaitSummary | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.totalCount !== right.totalCount ||
    left.activeCount !== right.activeCount ||
    left.completedCount !== right.completedCount ||
    left.failedCount !== right.failedCount ||
    left.subagents.length !== right.subagents.length
  ) {
    return false;
  }
  return left.subagents.every((entry, index) => {
    const other = right.subagents[index];
    return other !== undefined && entry === other;
  });
}

export function formatSubagentWaitLabel(
  summary: SubagentWaitSummary,
  resolve: MessageResolver = m,
): string {
  if (summary.completedCount > 0) {
    return resolve(
      msg`${plural(
        { count: summary.totalCount },
        {
          "=1": part`Waiting on a subagent · ${{ completed: summary.completedCount }}/${{ total: summary.totalCount }} done`,
          other: part`Waiting on ${{ count: summary.totalCount }} subagents · ${{ completed: summary.completedCount }}/${{ total: summary.totalCount }} done`,
        },
      )}`,
    );
  }
  if (summary.failedCount > 0) {
    return resolve(
      msg`${plural(
        { count: summary.totalCount },
        {
          "=1": part`Waiting on a subagent · ${{ failed: summary.failedCount }}/${{ total: summary.totalCount }} failed`,
          other: part`Waiting on ${{ count: summary.totalCount }} subagents · ${{ failed: summary.failedCount }}/${{ total: summary.totalCount }} failed`,
        },
      )}`,
    );
  }
  return waitingOnSubagentsLabel(summary.activeCount, resolve);
}

/**
 * Prefers a non-generic upstream reasoning title when present; otherwise extracts
 * the live stage heading or lead sentence from the reasoning Markdown text.
 */
export function resolveReasoningStageTitle(entry: {
  readonly detail?: string | undefined;
  readonly projectedItem?: WorkLogEntry["projectedItem"] | undefined;
}): string {
  const projected = entry.projectedItem?.item;
  if (projected?.type === "reasoning" && projected.title !== null) {
    const title = projected.title.trim().replace(/\s+/g, " ");
    if (title.length > 0 && !GENERIC_REASONING_TITLES.has(title.toLowerCase())) {
      return title;
    }
  }
  const detail = entry.detail ?? "";
  if (detail.trim().length === 0) return "";
  return liveThoughtLine(sliceThoughtPreviewSource(detail));
}

export function nextThrottledStageState(
  previous: ThrottledStageState,
  candidate: string,
  nowMs: number,
  throttleMs = THOUGHT_STAGE_THROTTLE_MS,
): ThrottledStageState {
  const normalized = candidate.trim();
  if (normalized.length === 0) {
    if (
      previous.displayed === "" &&
      previous.pending === null &&
      previous.pendingDueAtMs === null
    ) {
      return previous;
    }
    return {
      displayed: "",
      lastCommittedAtMs: previous.lastCommittedAtMs,
      pending: null,
      pendingDueAtMs: null,
    };
  }
  if (normalized === previous.displayed) {
    if (previous.pending === null && previous.pendingDueAtMs === null) {
      return previous;
    }
    return {
      ...previous,
      pending: null,
      pendingDueAtMs: null,
    };
  }
  if (
    previous.displayed === "" ||
    previous.lastCommittedAtMs === null ||
    nowMs - previous.lastCommittedAtMs >= throttleMs
  ) {
    return {
      displayed: normalized,
      lastCommittedAtMs: nowMs,
      pending: null,
      pendingDueAtMs: null,
    };
  }
  const dueAtMs = previous.lastCommittedAtMs + throttleMs;
  if (previous.pending === normalized && previous.pendingDueAtMs === dueAtMs) {
    return previous;
  }
  return {
    ...previous,
    pending: normalized,
    pendingDueAtMs: dueAtMs,
  };
}

export function flushThrottledStageState(
  previous: ThrottledStageState,
  nowMs: number,
): ThrottledStageState {
  if (previous.pending === null) return previous;
  return {
    displayed: previous.pending,
    lastCommittedAtMs: nowMs,
    pending: null,
    pendingDueAtMs: null,
  };
}

export function deriveThinkingStallState(input: {
  readonly stallSinceMs: number;
  readonly displayStartedAtMs: number;
  readonly nowMs: number;
}): ThinkingStallState {
  const stallSeconds = Math.max(0, Math.floor((input.nowMs - input.stallSinceMs) / 1000));
  const elapsedSeconds = Math.max(
    stallSeconds,
    Math.floor((input.nowMs - input.displayStartedAtMs) / 1000),
  );
  const phase: ThinkingStallPhase =
    stallSeconds >= LONG_THINKING_INTERRUPT_THRESHOLD_SECONDS
      ? "interruptible"
      : stallSeconds >= LONG_THINKING_HINT_THRESHOLD_SECONDS
        ? "long"
        : "normal";
  return { phase, stallSeconds, elapsedSeconds };
}

export function formatCompactThinkingDuration(
  elapsedSeconds: number,
  resolve: MessageResolver = m,
): string {
  const seconds = Math.max(0, Math.floor(elapsedSeconds));
  if (seconds < 60) {
    return resolve(msg`${{ seconds }}s`);
  }
  return formatDuration(seconds * 1_000, resolve);
}

export function formatLongThinkingLabel(
  elapsedSeconds: number,
  resolve: MessageResolver = m,
): string {
  const duration = formatCompactThinkingDuration(elapsedSeconds, resolve);
  return resolve(msg`Still thinking · ${{ duration }}`);
}

export function formatLongThinkingStageLabel(
  stageLabel: string,
  elapsedSeconds: number,
  resolve: MessageResolver = m,
): string {
  const duration = formatCompactThinkingDuration(elapsedSeconds, resolve);
  return resolve(msg`${{ stageLabel }} · ${{ duration }}`);
}

function entryTimeRangeMs(
  entry: Pick<WorkLogEntry, "createdAt" | "projectedItem">,
): { readonly startMs: number; readonly endMs: number } | null {
  const item = entry.projectedItem?.item;
  const startMs =
    item !== undefined && item.startedAt !== null
      ? DateTime.toEpochMillis(item.startedAt)
      : Date.parse(entry.createdAt);
  if (!Number.isFinite(startMs)) return null;
  const endCandidate =
    item !== undefined
      ? item.completedAt !== null
        ? DateTime.toEpochMillis(item.completedAt)
        : DateTime.toEpochMillis(item.updatedAt)
      : startMs;
  const endMs = Number.isFinite(endCandidate) ? Math.max(startMs, endCandidate) : startMs;
  return { startMs, endMs };
}

export function reasoningGroupDurationSeconds(
  entries: ReadonlyArray<Pick<WorkLogEntry, "createdAt" | "projectedItem">>,
): number | null {
  let minStart = Infinity;
  let maxEnd = -Infinity;
  for (const entry of entries) {
    const range = entryTimeRangeMs(entry);
    if (!range) continue;
    if (range.startMs < minStart) minStart = range.startMs;
    if (range.endMs > maxEnd) maxEnd = range.endMs;
  }
  if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd) || maxEnd <= minStart) {
    return null;
  }
  const seconds = Math.floor((maxEnd - minStart) / 1000);
  return seconds >= 1 ? seconds : null;
}

export function formatCollapsedReasoningSummary(
  entries: ReadonlyArray<Pick<WorkLogEntry, "createdAt" | "projectedItem">>,
  resolve: MessageResolver = m,
): string {
  const durationSeconds = reasoningGroupDurationSeconds(entries);
  const count = entries.length;
  if (durationSeconds !== null) {
    const duration = formatCompactThinkingDuration(durationSeconds, resolve);
    if (count <= 1) {
      return resolve(msg`Thought for ${{ duration }}`);
    }
    return resolve(
      msg`${plural(
        { count },
        {
          one: part`Thought for ${{ duration }} · ${{ count }} step`,
          other: part`Thought for ${{ duration }} · ${{ count }} steps`,
        },
      )}`,
    );
  }
  return count <= 1
    ? resolve(msg({ context: "noun, a reasoning step" })`Thought`)
    : resolve(msg`Thought (×${{ count }})`);
}
