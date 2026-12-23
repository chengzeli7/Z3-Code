import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { isCompleteTurnItemRow } from "@t3tools/client-runtime/state/threads";
import type {
  ManagerCompletionReceipt,
  OrchestrationV2ProjectedTurnItem,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { isObject } from "effect/Predicate";
import { workEntryDisplayIndicatesToolFailure } from "@t3tools/client-runtime/work-log/presentation";
import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export interface ManagerActivity {
  id: string;
  receipt: ManagerCompletionReceipt;
  row: OrchestrationV2ProjectedTurnItem;
  title: string;
  evidence: string;
  updatedAt: number;
}

export function needsAttention({ status }: ManagerCompletionReceipt) {
  return status === "approval_pending" || status === "failed";
}

function isPending(receipt: ManagerCompletionReceipt) {
  return receipt.status === "running" || receipt.status === "approval_pending";
}

function receiptId(receipt: ManagerCompletionReceipt) {
  return "manager:" + JSON.stringify([receipt.parentThreadId, receipt.source, receipt.key]);
}

export function collectManagerActivity(
  rows: readonly ThreadStructureVisibleTurnItem[],
  owner: { threadId: ThreadId; projectId: ProjectId },
): ManagerActivity[] {
  const tasks = new Map<string, ManagerActivity>();
  for (const row of rows) {
    if (!isCompleteTurnItemRow(row)) continue;
    const { item } = row;
    if (item.type !== "subagent" && item.type !== "system_notice") continue;
    const receipt = item.managerCompletionReceipt;
    if (
      !receipt ||
      receipt.parentThreadId !== owner.threadId ||
      receipt.parentProjectId !== owner.projectId ||
      row.sourceThreadId !== owner.threadId ||
      item.threadId !== owner.threadId
    )
      continue;

    // Same identity as the server's durable subscription, independent of run retries.
    const id = receiptId(receipt);
    const previous = tasks.get(id);
    // Replay order can differ from projection order. Keep the earliest slot
    // even if this payload is stale and the previous status must win.
    const position = previous ? Math.min(previous.row.position, row.position) : row.position;
    const updatedAt = DateTime.toEpochMillis(item.updatedAt);
    if (
      previous &&
      // A settled subscription cannot reopen. Use timestamps only within the same phase.
      (isPending(previous.receipt) === isPending(receipt)
        ? previous.updatedAt > updatedAt
        : isPending(receipt))
    ) {
      if (position !== previous.row.position) {
        tasks.set(id, { ...previous, row: { ...previous.row, position } });
      }
      continue;
    }

    const evidence =
      item.type === "system_notice"
        ? item.message
        : (receipt.status === "approval_pending" ? item.progress : item.result) ||
          item.progress ||
          item.title ||
          "";
    const summary =
      item.type === "system_notice"
        ? evidence
            .replace(/^\[(进行中|等待审批或答复|已完成|失败|已取消|有更新)\]\s*/, "")
            .replace(/^等待审批或答复 · /, "")
        : evidence;
    const title = (item.type === "subagent" ? item.title || summary || item.prompt : summary)
      .split("\n")[0]!
      .split(receipt.childThreadId ? " · " + receipt.childThreadId : "\n")[0]!
      .trim();
    tasks.set(id, {
      id,
      receipt,
      row: position === row.position ? row : { ...row, position },
      title,
      evidence,
      updatedAt,
    });
  }
  return [...tasks.values()].sort((a, b) => a.row.position - b.row.position);
}

export function withoutManagerTasks(
  entries: readonly TimelineEntry[],
  tasks: readonly ManagerActivity[],
) {
  const ids = new Set(tasks.map((task) => task.id));
  return entries.filter((entry) => {
    if (entry.kind === "work" && entry.entry.toolLifecycleStatus === "completed") {
      const work = entry.entry;
      const item = work.projectedItem?.item ?? work.structuredPayload;
      const data = isObject(work.toolData) ? work.toolData : undefined;
      const name =
        item?.type === "dynamic_tool"
          ? item.toolName
          : typeof data?.toolName === "string"
            ? data.toolName
            : typeof data?.tool === "string"
              ? data.tool
              : (work.toolTitle ?? work.label);
      if (
        resolveT3McpToolId(name) === "t3_thread_launch" &&
        !workEntryDisplayIndicatesToolFailure(work)
      )
        return false;
    }
    const row =
      entry.kind === "work"
        ? entry.entry.projectedItem
        : entry.kind === "event"
          ? entry.projectedItem
          : undefined;
    const item = row?.item;
    // Server launch and follow-up notices can also appear inside interrupted runs.
    if (
      item?.type === "notification" &&
      item.source.kind === "system" &&
      (item.summary === `Launched thread ${item.outcome}` ||
        item.summary === `Thread ${item.outcome}`)
    ) {
      return false;
    }
    if (item?.type !== "subagent" && item?.type !== "system_notice") return true;
    const receipt = item.managerCompletionReceipt;
    return (
      !receipt || row?.sourceThreadId !== receipt.parentThreadId || !ids.has(receiptId(receipt))
    );
  });
}

// Keep the original projection position, even when a late result updates an older turn.
export function withManagerTasks(rows: MessagesTimelineRow[], tasks: readonly ManagerActivity[]) {
  if (!tasks.length) return rows;
  const result: MessagesTimelineRow[] = [];
  let index = 0;
  const insert = (task: ManagerActivity) =>
    result.push({
      kind: "event",
      id: task.id,
      projectedItem: task.row,
      createdAt: DateTime.formatIso(task.row.item.startedAt ?? task.row.item.updatedAt),
      managerActivity: task,
    });
  for (const row of rows) {
    const position =
      row.kind === "message" || row.kind === "event"
        ? row.projectedItem?.position
        : row.kind === "work"
          ? row.groupedEntries[0]?.projectedItem?.position
          : undefined;
    while (position !== undefined && index < tasks.length && tasks[index]!.row.position < position)
      insert(tasks[index++]!);
    result.push(row);
  }
  while (index < tasks.length) insert(tasks[index++]!);
  return result;
}

// Steering and wake receipts can separate the turn header from live activity.
// Keep the last interactive wait (and its disclosure) with the latest message.
export function quietManagerRows(rows: MessagesTimelineRow[], preparing: boolean) {
  const isWait = (row: MessagesTimelineRow) =>
    (row.kind === "thinking" && !row.subagentWait) ||
    (row.kind === "work-live" && row.active && !workEntryDisplayIndicatesToolFailure(row.entry));
  const wait = rows.findLast(isWait);
  const visible = rows.filter((row) => {
    if (row.kind === "working") return preparing || row.compacting;
    if (wait && isWait(row)) return row === wait;
    if (row.kind === "work-toggle") {
      return row.hasFailure || row.summaryKind !== "reasoning";
    }
    if (row.kind === "work-live" && !row.active) {
      return !row.groupedEntries.every(
        (entry) => !workEntryDisplayIndicatesToolFailure(entry) && entry.itemType === "reasoning",
      );
    }
    return true;
  });
  if (wait) {
    const index = visible.indexOf(wait);
    const lastMessage = visible.findLastIndex(
      (row) => row.kind === "message" || (row.kind === "event" && row.managerActivity),
    );
    if (index < lastMessage) {
      const details = visible[index + 1];
      const count = details?.kind === "work" && details.isExpandedToolGroup ? 2 : 1;
      const moved = visible.splice(index, count);
      visible.splice(lastMessage - count + 1, 0, ...moved);
    }
  }
  return visible;
}

export function workLinkLabels(text: string) {
  return text.replace(/\[((?:[^[\]\n]|\[[^[\]\n]*\])+)\]\((?:[^()\n]|\([^()\n]*\))+\)/g, "$1");
}

export function activitySummary(text: string) {
  return workLinkLabels(text)
    .replace(/https?:\/\/\S+|\b[0-9a-f]{9,64}\b/gi, "")
    .replace(/[*#`]/g, "")
    .trim();
}

export function splitTodoTitle(title: string) {
  const prefix = /^【([^【】]+)】\s*(?=\S)/.exec(title);
  const project = prefix?.[1]?.trim() || null;
  const body = project && prefix ? title.slice(prefix[0].length) : title;
  // Keep the delimiter with the title and leave URLs, times and port numbers intact.
  const split = body.search(/：|:\s/);
  if (split <= 0) return { project, heading: body, detail: "" };
  return { project, heading: body.slice(0, split + 1), detail: body.slice(split + 1) };
}
