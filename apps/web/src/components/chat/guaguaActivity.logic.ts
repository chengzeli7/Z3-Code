import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { isCompleteTurnItemRow } from "@t3tools/client-runtime/state/threads";
import {
  isCompactionCommandMessage,
  isThreadMoveMessage,
  MessageId,
  type ManagerCompletionReceipt,
  type OrchestrationV2ProjectedTurnItem,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import type { TimelineEntry } from "../../session-logic";
import {
  deriveUnreadSteerIds,
  deriveUnsettledRunId,
  LIVE_ACTIVITY_ROW_ID,
  messageIsSteer,
  timelineEntryFailedItem,
  type MessageDelivery,
  type MessagesTimelineRow,
  type TimelineLatestRun,
} from "./MessagesTimeline.logic";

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
  return (
    receipt.status === "running" ||
    receipt.status === "approval_pending" ||
    (receipt.status === "updated" && receipt.followUpOwnership?.pausedRunId !== undefined)
  );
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
type MessageRow = Extract<MessagesTimelineRow, { kind: "message" }>;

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

// A ledger run can also carry a real alert. Only suppress bookkeeping acknowledgements.
function ledgerReceipt(text: string) {
  const body = text.trim().replace(/\*\*/g, "");
  if (/[?？]|故障|请你|请承泽|失败|阻塞求助/.test(body)) return false;
  if (/^(?:这条)?(?:暂时|当前|现在)?还?不需要你拍板/.test(body)) return true;
  if (/需要你/.test(body)) return false;
  return (
    /^(?:无需(?:补登|登记|更新)|不(?:用|必|需要)补登|已(?:补登|同步通知|核对台账|登记台账|更新台账))/.test(
      body,
    ) ||
    /^已确认.{0,64}(?:无需登记|未到需拍板|无需补登)/.test(body) ||
    /^(?:已更新|已将)?\s*T\d+.{0,40}(?:台账|收进备忘|登记|已更新)/.test(body)
  );
}

// Extract deliveries before background routing and turn folding can swallow them.
// Retain user-role relay markers until routing has removed their associated replies.
export function managerTimeline(entries: readonly TimelineEntry[]) {
  const conversation: TimelineEntry[] = [];
  // Sent, but waiting for a turn of their own. They have no part in any turn's folding yet.
  const queued: MessageRow[] = [];
  const deliveries: EventRow[] = [];
  const sentMessageIds = new Set<string>();
  const ledgerRuns = new Set<RunId>();
  for (const entry of entries) {
    if (entry.kind === "message" && entry.message.runId) {
      const { role, runId, text, createdBy, inputIntent, streaming } = entry.message;
      if (role === "user") {
        if (createdBy === "agent" && /^\s*\[台账提醒\]/.test(text)) {
          if (inputIntent !== "steer") ledgerRuns.add(runId);
          continue;
        }
        if (ledgerRuns.has(runId) && isManagerUserMessage(entry.message)) ledgerRuns.delete(runId);
      } else if (
        role === "assistant" &&
        ledgerRuns.has(runId) &&
        (streaming || ledgerReceipt(text))
      ) {
        continue;
      }
    }
    if (
      entry.kind === "sent-message" &&
      entry.runId &&
      ledgerRuns.has(entry.runId) &&
      ledgerReceipt(entry.text)
    ) {
      continue;
    }
    const projectedItem =
      entry.kind === "work"
        ? entry.entry.projectedItem
        : entry.kind === "event" || entry.kind === "message"
          ? entry.projectedItem
          : undefined;
    if (projectedItem && dotDeliveryText(projectedItem) !== null) {
      deliveries.push({ kind: "event", id: entry.id, createdAt: entry.createdAt, projectedItem });
    } else if (
      entry.kind === "message" &&
      projectedItem?.item.type === "user_message" &&
      projectedItem.item.inputIntent === "queued_turn" &&
      projectedItem.item.status === "pending"
    ) {
      queued.push({
        kind: "message",
        id: entry.id,
        createdAt: entry.createdAt,
        message: entry.message,
        projectedItem,
        showAssistantMeta: false,
        showAssistantCopyButton: false,
        assistantCopyStreaming: false,
      });
    } else if (
      entry.kind === "html-render" ||
      (entry.kind === "message" && !isCompactionCommandMessage(entry.message))
    ) {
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
  return { conversation, deliveries, queued, ledgerRuns };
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
  if (row.kind === "manager-unfinished" || row.kind === "html-render") return true;
  return (
    row.kind === "event" &&
    (row.managerActivity !== undefined || dotDeliveryText(row.projectedItem) !== null)
  );
}

type UnfinishedRow = Extract<MessagesTimelineRow, { kind: "manager-unfinished" }>;

/** What the rows cannot tell on their own: the thread's full timeline and its live run. */
interface ManagerTurnState {
  readonly entries: readonly TimelineEntry[];
  readonly queued?: readonly MessagesTimelineRow[];
  readonly ledgerRuns?: ReadonlySet<RunId>;
  /** Puts the visible messages in the order they appeared. */
  readonly place: (
    rows: readonly MessagesTimelineRow[],
    liveRunId: RunId | null,
  ) => MessagesTimelineRow[];
  readonly isCompacting?: boolean;
  readonly latestRun: TimelineLatestRun | null;
  readonly runningRunId?: RunId | null | undefined;
  readonly isWorking: boolean;
}

const UNFINISHED_REASON_MAX_LENGTH = 160;

/** Settled turns that ended without finishing their answer. A later answer in the turn clears it. */
function unfinishedTurns(
  { entries, latestRun, isWorking }: ManagerTurnState,
  active: RunId | null,
) {
  const turns = new Map<RunId, Pick<UnfinishedRow, "outcome" | "reason">>();
  if (latestRun?.status === "failed") {
    turns.set(latestRun.runId, { outcome: "failed", reason: null });
  } else if (latestRun?.status === "interrupted" || latestRun?.status === "cancelled") {
    turns.set(latestRun.runId, { outcome: "interrupted", reason: null });
  }
  for (const entry of entries) {
    if (entry.kind === "message") {
      const { role, runId, text } = entry.message;
      const settledBadly = runId === latestRun?.runId && latestRun?.status !== "completed";
      if (role === "assistant" && runId && turns.has(runId) && !settledBadly && text.trim()) {
        turns.delete(runId);
      }
      continue;
    }
    const failed = timelineEntryFailedItem(entry);
    if (failed?.runId) {
      const { failure } = failed;
      turns.set(failed.runId, {
        outcome: failure.class === "usage_limit" ? "usage_limit" : "failed",
        reason:
          failure.message.trim().split("\n", 1)[0]!.slice(0, UNFINISHED_REASON_MAX_LENGTH) || null,
      });
    } else if (entry.kind === "event") {
      const { item } = entry.projectedItem;
      if (item.type === "run_interrupt_result" && item.status === "interrupted" && item.runId) {
        // Stopping a turn can also surface the provider's own error. The stop explains it.
        turns.set(item.runId, { outcome: "interrupted", reason: null });
      }
    }
  }
  if (isWorking && active) turns.delete(active);
  return turns;
}

/** Notes each unfinished turn below the last message of that turn, if you started it here. */
function withUnfinishedTurns(
  rows: MessagesTimelineRow[],
  turns: ReturnType<typeof unfinishedTurns>,
) {
  if (turns.size === 0) return rows;
  const lastIndexByRun = new Map<RunId, number>();
  const asked = new Set<RunId>();
  for (const [index, row] of rows.entries()) {
    if (row.kind !== "message" || !row.message.runId) continue;
    lastIndexByRun.set(row.message.runId, index);
    if (row.message.role === "user") asked.add(row.message.runId);
  }
  const notes = new Map<number, UnfinishedRow>();
  for (const [runId, turn] of turns) {
    const index = lastIndexByRun.get(runId);
    if (index === undefined || !asked.has(runId)) continue;
    notes.set(index, {
      kind: "manager-unfinished",
      id: `manager-unfinished:${runId}`,
      createdAt: rows[index]!.createdAt!,
      ...turn,
    });
  }
  return rows.flatMap((row, index) => {
    const note = notes.get(index);
    return note ? [row, note] : [row];
  });
}

const UNREAD_RUN_STATUSES = new Set(["queued", "preparing", "starting"]);

/** Delivered once the server has it, read once the turn that takes it is running. */
function messageDelivery(
  row: MessageRow,
  unread: ReadonlySet<string>,
  turn: ManagerTurnState | undefined,
): MessageDelivery {
  const item = row.projectedItem?.item;
  if (item === undefined) return { state: "sending" };
  // A cancelled steer was never confirmed read, so it does not claim to be.
  if (item.status !== "completed" || unread.has(row.id)) return { state: "delivered" };
  if (!messageIsSteer(row.message) && turn?.latestRun) {
    const { latestRun, isWorking } = turn;
    if (latestRun.runId === item.runId) {
      if (UNREAD_RUN_STATUSES.has(latestRun.status) || latestRun.startedAt === null)
        return { state: "delivered" };
      return { state: "read", readAt: latestRun.startedAt };
    }
    // Its run is not in the summary yet.
    if (isWorking) return { state: "delivered" };
  }
  return {
    state: "read",
    readAt: item.completedAt ? DateTime.formatIso(item.completedAt) : row.createdAt,
  };
}

/**
 * Decides what depends on neighbours, once hidden steps are out of the way: joined bubbles,
 * one avatar per answer, and an action bar under the last reply to each message.
 */
function annotateManagerRows(
  rows: MessagesTimelineRow[],
  unread: ReadonlySet<string>,
  active: RunId | null,
  turn?: ManagerTurnState,
): MessagesTimelineRow[] {
  const userMessage = (row: MessagesTimelineRow | undefined) =>
    row?.kind === "message" && row.message.role === "user" ? row.message : null;
  const lastMessage = rows.findLast((row) => row.kind === "message");
  const avatarRuns = new Set<RunId | null>();
  const annotated = rows.map((row, index): MessagesTimelineRow => {
    if (row.kind === "thinking") {
      return avatarRuns.has(active) ? row : { ...row, showAssistantAvatar: true };
    }
    if (row.kind !== "message" && row.kind !== "html-render") return row;
    if (row.kind === "message" && row.message.role === "user") {
      avatarRuns.clear();
      const previous = userMessage(rows[index - 1]);
      return {
        ...row,
        groupedWithPrevious: previous !== null,
        groupedWithNext: userMessage(rows[index + 1]) !== null,
        continuesSteer:
          previous !== null && messageIsSteer(row.message) && messageIsSteer(previous),
        ...(row === lastMessage ? { delivery: messageDelivery(row, unread, turn) } : {}),
      };
    }
    // Keep pages mounted while their caption streams in. Join only adjacent rows of a known run.
    const runId = row.kind === "message" ? row.message.runId : row.runId;
    const showAssistantAvatar = !avatarRuns.has(runId);
    avatarRuns.add(runId);
    const previous = rows[index - 1];
    const groupedWithPrevious =
      runId !== null && previous?.kind === "html-render" && previous.runId === runId;
    if (row.kind === "message") return { ...row, showAssistantAvatar, groupedWithPrevious };
    const next = rows[index + 1];
    const groupedWithNext =
      runId !== null &&
      ((next?.kind === "html-render" && next.runId === runId) ||
        (next?.kind === "message" &&
          next.message.role === "assistant" &&
          next.message.runId === runId));
    return { ...row, showAssistantAvatar, groupedWithPrevious, groupedWithNext };
  });

  let latest = true;
  // Whether a later message closed the replies above it, and whether their last is already
  // found. Its bar takes its room at once, even mid-stream, so nothing below moves later.
  let closed = false;
  let found = false;
  for (let index = annotated.length - 1; index >= 0; index -= 1) {
    const row = annotated[index]!;
    if (row.kind !== "message") continue;
    if (row.message.role === "user") {
      closed = true;
      found = false;
      continue;
    }
    const settled = active === null || row.message.runId !== active;
    const last = !found;
    found = true;
    const showAssistantMeta =
      row.showAssistantMeta || (last && (closed || (settled && !row.message.streaming)));
    if (!showAssistantMeta) continue;
    annotated[index] = {
      ...row,
      showAssistantMeta,
      showAssistantCopyButton: true,
      assistantCopyStreaming: row.message.streaming,
      actionsOnHover: !latest,
    };
    latest = false;
  }
  return annotated;
}

export function quietManagerRows(rows: MessagesTimelineRow[], turn?: ManagerTurnState) {
  const active = turn?.isWorking
    ? deriveUnsettledRunId(turn.latestRun, turn.runningRunId ?? null)
    : null;
  const unread = turn?.isWorking ? deriveUnreadSteerIds(turn.entries, active) : new Set<string>();
  let visible = rows.concat(turn?.queued ?? []).filter(isManagerConversationRow);
  if (turn) {
    visible = turn.place(visible, turn.latestRun?.runId ?? null);
    visible = withUnfinishedTurns(visible, unfinishedTurns(turn, active));
  }
  // Rebuild a single inert wait. No group, label, disclosure or tool payload.
  // It is always last, below everything you sent, until a reply streams there instead.
  const wait = rows.findLast((row) => row.kind === "thinking");
  const streaming = (row: MessagesTimelineRow | undefined) =>
    row?.kind === "message" && row.message.role === "assistant" && row.message.streaming;
  const working =
    wait !== undefined ||
    (turn?.isWorking === true && (turn.isCompacting === true || visible.some(streaming)));
  if (working && !(active && turn?.ledgerRuns?.has(active)) && !streaming(visible.at(-1))) {
    visible.push({
      kind: "thinking",
      id: wait?.id ?? LIVE_ACTIVITY_ROW_ID,
      createdAt: wait?.createdAt ?? null,
    });
  }
  return annotateManagerRows(visible, unread, active, turn);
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
