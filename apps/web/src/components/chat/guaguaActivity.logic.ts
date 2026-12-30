import {
  managerBriefTitle,
  managerLedgerMarker,
  managerTaskTitle,
} from "@t3tools/shared/guaguaTodo";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { isCompleteTurnItemRow } from "@t3tools/client-runtime/state/threads";
import {
  isCompactionCommandMessage,
  isThreadMoveMessage,
  MessageId,
  type EnvironmentId,
  type ManagerCompletionReceipt,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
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
  ledgerId?: string;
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
  children: readonly { id: ThreadId; title: string }[] = [],
  directory?: {
    environmentId: EnvironmentId;
    shells: readonly { id: ThreadId; environmentId: EnvironmentId; title: string }[];
  },
): ManagerActivity[] {
  let shellTitles: Map<string, string> | undefined;
  const childTitles = new Map(children.map((child) => [child.id, child.title]));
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
    const child = receipt.childThreadId;
    const knownTitle = child && !receipt.environmentId ? childTitles.get(child) : undefined;
    const sourceTitle =
      item.type === "subagent"
        ? item.title
        : evidence
            .replace(/^\[(进行中|等待审批或答复|已完成|失败|已取消|有更新)\]\s*/, "")
            .replace(/^等待审批或答复 · /, "")
            .split(child ? " · " + child : "\n")[0];
    const ledgerId = managerLedgerMarker(sourceTitle)?.id;
    const prompt = item.type === "subagent" ? item.prompt : "";
    const explicit =
      sourceTitle === child || (sourceTitle === receipt.key && !/\s/u.test(sourceTitle))
        ? undefined
        : managerTaskTitle(sourceTitle, prompt);
    let title =
      item.type === "subagent" && (!explicit || explicit === "后台任务")
        ? (managerTaskTitle(knownTitle ?? item.remoteChild?.title, item.prompt) ??
          managerBriefTitle(item.prompt))
        : explicit;
    // Hosted sends can carry only a URL, which disappears in the pill summary.
    if (
      item.type === "system_notice" &&
      child &&
      (!activitySummary(title ?? "") || title === "后台任务")
    ) {
      const link = receipt.launchNoticeLink;
      title = link && link.startsWith("[") ? managerTaskTitle(workLinkLabels(link)) : undefined;
      if (!title && directory) {
        shellTitles ??= new Map(
          directory.shells.map((shell) => [
            JSON.stringify([shell.environmentId, shell.id]),
            shell.title,
          ]),
        );
        const key = JSON.stringify([receipt.environmentId ?? directory.environmentId, child]);
        title = managerTaskTitle(shellTitles.get(key));
      }
      title ??= managerTaskTitle(knownTitle);
    }
    tasks.set(id, {
      id,
      receipt,
      row: position === row.position ? row : { ...row, position },
      ...(ledgerId ? { ledgerId } : {}),
      title: title ?? "",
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

// The run projection is durable even when the initiating item is outside the loaded page.
// Never infer ownership from assistant prose, an MCP prefix or the latest active run.
export function managerTimeline(
  entries: readonly TimelineEntry[],
  runs: readonly Pick<OrchestrationV2Run, "id" | "internalDelivery">[] = [],
) {
  const conversation: TimelineEntry[] = [];
  // Sent, but waiting for a turn of their own. They have no part in any turn's folding yet.
  const queued: MessageRow[] = [];
  const deliveries: EventRow[] = [];
  const sentMessageIds = new Set<string>();
  const internalRuns = new Set(
    runs.filter((run) => run.internalDelivery?.visibility === "attention").map((run) => run.id),
  );
  for (const entry of entries) {
    if (entry.internalRunId) internalRuns.add(entry.internalRunId);
  }
  for (const entry of entries) {
    if (entry.kind === "message") {
      const message = entry.message;
      if (
        message.runId &&
        internalRuns.has(message.runId) &&
        (message.role === "assistant" ||
          (message.role === "user" &&
            message.createdBy === "agent" &&
            message.creationSource === "server" &&
            !message.id.startsWith("dot:voice:")))
      )
        continue;
    } else if (
      (entry.kind === "sent-message" || entry.kind === "html-render") &&
      entry.runId &&
      internalRuns.has(entry.runId)
    )
      continue;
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
  return { conversation, deliveries, queued, internalRuns };
}

// Keep the original projection position, even when a late result updates an older turn.
export function withManagerTasks(
  rows: MessagesTimelineRow[],
  tasks: readonly ManagerActivity[],
  deliveries: readonly EventRow[] = [],
) {
  if (!tasks.length && !deliveries.length) return rows;
  const events: EventRow[] = tasks
    .filter((task) => !task.receipt.internalDelivery || needsAttention(task.receipt))
    .map((task) => ({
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
  readonly internalRuns?: ReadonlySet<RunId>;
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
    const last = rows[index];
    if (
      turn.outcome === "interrupted" &&
      last?.kind === "message" &&
      last.message.role === "assistant" &&
      last.projectedItem?.item.status === "interrupted"
    )
      continue;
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
      if (UNREAD_RUN_STATUSES.has(latestRun.status)) return { state: "starting" };
      if (latestRun.startedAt === null) return { state: "delivered" };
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
        ...(row === lastMessage &&
        !(
          row.message.inputIntent === "queued_turn" &&
          (!row.projectedItem || row.projectedItem.item.status === "pending")
        )
          ? { delivery: messageDelivery(row, unread, turn) }
          : {}),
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
    const unfinished = unfinishedTurns(turn, active);
    // A failed background run may have only an error event, or just a terminal run.
    // Place its single alert by server time, including when paging back through older errors.
    for (const [runId, failure] of unfinished) {
      if (!turn.internalRuns?.has(runId) || failure.outcome === "interrupted") continue;
      const failed = turn.entries.findLast(
        (entry) => timelineEntryFailedItem(entry)?.runId === runId,
      );
      const message = turn.entries.find(
        (entry) => entry.kind === "message" && entry.message.runId === runId,
      );
      const latest = turn.latestRun?.runId === runId ? turn.latestRun : null;
      visible.push({
        kind: "manager-unfinished",
        id: "manager-unfinished:" + runId,
        createdAt:
          failed?.createdAt ?? latest?.completedAt ?? message?.createdAt ?? latest?.startedAt ?? "",
        ...failure,
      });
      unfinished.delete(runId);
    }
    visible = turn.place(visible, turn.latestRun?.runId ?? null);
    visible = withUnfinishedTurns(visible, unfinished);
  }
  // Rebuild a single inert wait. No group, label, disclosure or tool payload.
  // It is always last, below everything you sent, until a reply streams there instead.
  const wait = rows.findLast((row) => row.kind === "thinking");
  const streaming = (row: MessagesTimelineRow | undefined) =>
    row?.kind === "message" && row.message.role === "assistant" && row.message.streaming;
  const working =
    wait !== undefined ||
    (turn?.isWorking === true && (turn.isCompacting === true || visible.some(streaming)));
  if (working && !(active && turn?.internalRuns?.has(active)) && !streaming(visible.at(-1))) {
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
  const prefix = managerLedgerMarker(title) ? null : /^【([^【】]+)】\s*(?=\S)/.exec(title);
  const project = prefix?.[1]?.trim() || null;
  const body = project && prefix ? title.slice(prefix[0].length) : title;
  // Keep the delimiter with the title and leave URLs, times and port numbers intact.
  // A colon belonging to a ledger marker precedes the actual heading.
  const offset = managerLedgerMarker(body)?.length ?? 0;
  const boundary = body.slice(offset).search(/：|:\s/);
  if (boundary <= 0) return { project, heading: body, detail: "" };
  const split = offset + boundary;
  return { project, heading: body.slice(0, split + 1), detail: body.slice(split + 1) };
}

export type OpsSource =
  | NonNullable<ManagerCompletionReceipt["internalDelivery"]>["origin"]
  | "scheduled";
export type OpsState = "running" | "approval_pending" | "failed";

export function opsSource(
  receipt: ManagerCompletionReceipt | undefined,
  title: string,
): OpsSource | null {
  if (receipt?.internalDelivery) return receipt.internalDelivery.origin;
  if (receipt?.source === "scheduled") return "scheduled";
  // Legacy ops shells predate durable origins. Never classify an arbitrary user conversation.
  if (/^台账(?:跟进|同步)(?:$|\s|·)/.test(title)) return "ledger";
  if (/^(?:定时巡检|后台巡检|巡检)(?:$|\s|·)/.test(title)) return "inspection";
  return null;
}

export function opsState(receipt: ManagerCompletionReceipt): OpsState | null {
  return needsAttention(receipt)
    ? receipt.status === "failed"
      ? "failed"
      : "approval_pending"
    : isPending(receipt)
      ? "running"
      : null;
}

export interface OpsGroup<A> {
  source: OpsSource;
  environmentId: EnvironmentId;
  items: A[];
  latest: number;
  today: number;
}

/** Count only the local calendar day, retaining all available details. Live work is never grouped. */
export function groupOps<A>(
  items: readonly A[],
  today: string,
  describe: (item: A) => {
    source: OpsSource | null;
    environmentId: EnvironmentId;
    timestamp: number;
    state: OpsState | null;
  },
) {
  const groups = new Map<string, OpsGroup<A>>();
  const pinned: A[] = [];
  const other: A[] = [];
  const sorted = items
    .map((item) => ({ item, ...describe(item) }))
    .sort((a, b) => b.timestamp - a.timestamp);
  for (const { item, source, environmentId, timestamp, state } of sorted) {
    if (state) {
      pinned.push(item);
      continue;
    }
    if (!source) {
      other.push(item);
      continue;
    }
    const key = JSON.stringify([environmentId, source]);
    const group: OpsGroup<A> = groups.get(key) ?? {
      source,
      environmentId,
      items: [],
      latest: timestamp,
      today: 0,
    };
    group.items.push(item);
    if (new Date(timestamp).toDateString() === today) group.today++;
    groups.set(key, group);
  }
  return { pinned, groups: [...groups.values()], other };
}
