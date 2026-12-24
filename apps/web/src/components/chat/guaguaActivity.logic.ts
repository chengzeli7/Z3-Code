import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { isCompleteTurnItemRow } from "@t3tools/client-runtime/state/threads";
import {
  isCompactionCommandMessage,
  isThreadMoveMessage,
  MessageId,
  type ManagerCompletionReceipt,
  type OrchestrationV2ProjectedTurnItem,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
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
    let receipt = item.managerCompletionReceipt;
    if (
      !receipt ||
      receipt.parentThreadId !== owner.threadId ||
      receipt.parentProjectId !== owner.projectId ||
      row.sourceThreadId !== owner.threadId ||
      item.threadId !== owner.threadId
    )
      continue;

    // Older recoveries cancelled the notice without closing its nested receipt.
    // A delegate can still be following up after its own turn item has finished.
    let evidenceOverride: string | undefined;
    if (item.type === "system_notice" && isPending(receipt)) {
      const status = item.status === "interrupted" ? "cancelled" : item.status;
      if (status === "cancelled" || status === "failed" || status === "completed") {
        receipt = { ...receipt, status };
        const label = status === "cancelled" ? "已取消" : status === "failed" ? "失败" : "已完成";
        evidenceOverride = item.message.replace(/^\[(进行中|等待审批或答复)\]/, "[" + label + "]");
      }
    }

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
        ? (evidenceOverride ?? item.message)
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

type EventRow = Extract<MessagesTimelineRow, { kind: "event" }>;

export function dotDeliveryText({ item }: OrchestrationV2ProjectedTurnItem): string | null {
  // Match the server's durable delivery IDs, never display labels or tool output.
  if (
    item.type === "system_notice" &&
    /^dot:(?:handoff:[^:]+|[^:]+:(?:receipt|result))$/.test(item.id)
  ) {
    return item.message;
  }
  if (
    item.type === "user_message" &&
    item.createdBy === "agent" &&
    item.creationSource === "server" &&
    item.messageId.startsWith("dot:voice:")
  ) {
    return item.text;
  }
  return null;
}

// Extract deliveries before background routing and turn folding can swallow them.
// Retain user-role relay markers until routing has removed their associated replies.
export function managerTimeline(entries: readonly TimelineEntry[]) {
  const conversation: TimelineEntry[] = [];
  const deliveries: EventRow[] = [];
  const sentMessageIds = new Set<string>();
  for (const entry of entries) {
    const projectedItem =
      entry.kind === "work"
        ? entry.entry.projectedItem
        : entry.kind === "event" || entry.kind === "message"
          ? entry.projectedItem
          : undefined;
    if (projectedItem && dotDeliveryText(projectedItem) !== null) {
      deliveries.push({ kind: "event", id: entry.id, createdAt: entry.createdAt, projectedItem });
    } else if (entry.kind === "message" && !isCompactionCommandMessage(entry.message)) {
      conversation.push(entry);
    } else if (entry.kind === "sent-message") {
      // The same delivered mid-turn message can appear again during history catch-up.
      // Dedupe by durable entry identity, not text: different turns may legitimately say the same thing.
      if (sentMessageIds.has(entry.id)) continue;
      sentMessageIds.add(entry.id);
      // send_to_user carries a delivered reply. Only its text belongs in the bubble.
      conversation.push({
        kind: "message",
        deliveredMidTurn: true,
        ...(entry.attempt ? { attempt: entry.attempt } : {}),
        id: entry.id,
        createdAt: entry.createdAt,
        message: {
          role: "assistant",
          id: MessageId.make(entry.id),
          text: entry.text,
          createdAt: entry.createdAt,
          updatedAt: entry.createdAt,
          runId: entry.runId,
          streaming: false,
        },
      });
    }
  }
  return { conversation, deliveries };
}

// Keep the original projection position, even when a late result updates an older turn.
export function withManagerTasks(
  rows: MessagesTimelineRow[],
  tasks: readonly ManagerActivity[],
  deliveries: readonly EventRow[] = [],
) {
  if (!tasks.length && !deliveries.length) return rows;
  const events: EventRow[] = tasks.map((task) => ({
    kind: "event",
    id: task.id,
    projectedItem: task.row,
    createdAt: DateTime.formatIso(task.row.item.startedAt ?? task.row.item.updatedAt),
    managerActivity: task,
  }));
  events.push(...deliveries);
  events.sort((a, b) => a.projectedItem.position - b.projectedItem.position);
  const result: MessagesTimelineRow[] = [];
  let index = 0;
  for (const row of rows) {
    const position =
      row.kind === "message" || row.kind === "event" ? row.projectedItem?.position : undefined;
    while (
      position !== undefined &&
      index < events.length &&
      events[index]!.projectedItem.position < position
    )
      result.push(events[index++]!);
    result.push(row);
  }
  return result.concat(events.slice(index));
}

export function isManagerUserMessage(
  message: Parameters<typeof resolveUserMessagePresentation>[0] & { readonly id: string },
) {
  return (
    message.role === "user" &&
    (message.createdBy === undefined || message.createdBy === "user") &&
    !isThreadMoveMessage(message) &&
    resolveUserMessagePresentation(message).attribution === null
  );
}

export function isManagerConversationRow(row: MessagesTimelineRow) {
  if (row.kind === "message") {
    const { message } = row;
    if (message.role === "assistant") return message.streaming || message.text.trim().length > 0;
    return isManagerUserMessage(message) && !isCompactionCommandMessage(message);
  }
  return (
    row.kind === "event" &&
    (row.managerActivity !== undefined || dotDeliveryText(row.projectedItem) !== null)
  );
}

export function quietManagerRows(rows: MessagesTimelineRow[]) {
  const visible = rows.filter(isManagerConversationRow);
  // Rebuild a single inert wait at the tail. No group, label, disclosure or tool payload.
  const wait = rows.findLast((row) => row.kind === "thinking");
  if (wait) {
    visible.push({
      kind: "thinking",
      id: wait.id,
      createdAt: wait.createdAt,
    });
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
