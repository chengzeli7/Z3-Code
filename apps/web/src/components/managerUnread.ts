import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { WorkflowRunsSnapshot } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useUnreadStore, type ManagerTask } from "../unreadStore";
import { parseGuaguaCardContextRecord } from "./chat/guaguaCardQuote";
import { adaptGuaguaRelayModel } from "./chat/guaguaRelayAdapter";

export function observeCards(threadKey: string, snapshot: WorkflowRunsSnapshot, muted: boolean) {
  const cards: ManagerTask[] = [];
  for (const item of adaptGuaguaRelayModel({ snapshot }).needs) {
    if (item.kind !== "feishu" && item.kind !== "pr") continue;
    cards.push({
      threadKey,
      id: item.key,
      card: item.kind,
      title: item.title,
      at: Date.parse(item.askedAt),
      active: false,
      unread: !muted,
    });
  }
  useUnreadStore.getState().observe(cards, { threadKey, source: "cards" });
}

export function managerResults(
  threadKey: string,
  projection: Pick<ThreadStructure, "runs" | "messages" | "visibleTurnItems" | "subagents">,
  since: number,
  muted: boolean,
) {
  const children = new Map(projection.subagents.map((child) => [child.id, child]));
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  const answers = new Map<string, ThreadStructure["messages"][number]>();
  for (const { item } of projection.visibleTurnItems) {
    if (
      item.type !== "assistant_message" ||
      !item.runId ||
      item.streaming ||
      item.delivery === "async" ||
      (item.phase && item.phase !== "final_answer")
    )
      continue;
    const answer = messages.get(item.messageId);
    if (answer && !answer.streaming && (answer.text.trim() || answer.attachments.length))
      answers.set(item.runId, answer);
  }
  const tasks: ManagerTask[] = [];
  for (const run of projection.runs) {
    const prompt = messages.get(run.userMessageId);
    if (
      !prompt ||
      prompt.scheduledTaskId ||
      prompt.idleCompaction ||
      prompt.workflowScript ||
      (prompt.notification && !prompt.delegatedCompletion) ||
      prompt.senderThreadId ||
      prompt.linkedSender ||
      run.delegatedTaskId
    )
      continue;
    const active =
      run.status === "waiting" ||
      run.status === "running" ||
      run.status === "starting" ||
      run.status === "queued" ||
      run.status === "preparing";
    const answer = answers.get(run.id);
    if (!active && (run.status !== "completed" || !answer || !run.completedAt)) continue;
    const at = DateTime.toEpochMillis(run.completedAt ?? run.requestedAt);
    if (!active && at <= since) continue;
    const card = prompt.context?.records.map(parseGuaguaCardContextRecord).find(Boolean);
    const delegated = prompt.delegatedCompletion?.taskIds;
    const child = delegated?.length === 1 ? children.get(delegated[0]!) : null;
    const id = card
      ? card.runId === "atoll"
        ? card.questionName.replace(/^atoll-(?:todo|alert):/u, "")
        : `${card.runId}:${card.questionName}`
      : child?.childThreadId
        ? `thread-working:${child.childThreadId}`
        : run.id;
    const title =
      card?.title ||
      child?.title ||
      (delegated ? answer?.text : prompt.text.trim()) ||
      answer?.text ||
      run.id;
    tasks.push({
      threadKey,
      id,
      runId: run.id,
      title: title.replace(/\s+/gu, " ").slice(0, 100),
      messageId: active ? prompt.id : answer!.id,
      at,
      active,
      unread: !active && !muted,
    });
  }
  // A delegated job stays reachable through the prompt that launched it. Only a
  // final reply on the manager thread can make that job unread.
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  for (const child of children.values()) {
    if (
      !child.runId ||
      !child.childThreadId ||
      !["pending", "running", "waiting"].includes(child.status)
    )
      continue;
    const parent = runs.get(child.runId);
    const prompt = parent && messages.get(parent.userMessageId);
    if (
      !prompt ||
      prompt.scheduledTaskId ||
      prompt.notification ||
      prompt.senderThreadId ||
      prompt.linkedSender
    )
      continue;
    tasks.push({
      threadKey,
      id: `thread-working:${child.childThreadId}`,
      runId: child.runId,
      title: child.title || prompt.text,
      messageId: prompt.id,
      at: DateTime.toEpochMillis(child.startedAt ?? child.updatedAt),
      active: true,
      unread: false,
    });
  }
  return tasks;
}
