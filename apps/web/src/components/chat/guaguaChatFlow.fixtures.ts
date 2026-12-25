/** Items as the server projects them while a manager turn is steered. */
import {
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { TimelineLatestRun } from "./MessagesTimeline.logic";

export const threadId = ThreadId.make("manager");
export const live = RunId.make("live");
export const at = (second: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 25, 12, 0, second));

export type Item = OrchestrationV2TurnItem;
export function base(id: string, second: number, runId = live) {
  return {
    id: TurnItemId.make("item:" + id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: second,
    status: "completed" as const,
    title: null,
    startedAt: at(second),
    completedAt: at(second),
    updatedAt: at(second),
  };
}
export const ask = (id: string, second: number, runId = live, queued = false): Item => ({
  ...base(id, second, runId),
  type: "user_message",
  messageId: MessageId.make(id),
  inputIntent: queued ? "queued_turn" : "turn_start",
  ...(queued ? { status: "pending" as const } : {}),
  text: id,
  attachments: [],
  createdBy: "user",
  creationSource: "web",
});
/** `committed` is the server's first write, before the provider reports pending or read. */
export const steer = (
  id: string,
  second: number,
  state: "committed" | "pending" | "read",
): Item => ({
  ...(ask(id, second) as Extract<Item, { type: "user_message" }>),
  inputIntent: "steer",
  status: state === "pending" ? "pending" : "completed",
  completedAt: state === "pending" ? null : at(second),
  updatedAt: at(state === "committed" ? second : second + 1),
});
export const reply = (id: string, second: number, streaming = false, runId = live): Item => ({
  ...base(id, second, runId),
  type: "assistant_message",
  messageId: MessageId.make(id),
  text: id,
  streaming,
  ...(streaming ? { status: "running" as const, completedAt: null } : {}),
});
export const command = (id: string, second: number): Item => ({
  ...base(id, second),
  type: "command_execution",
  input: "pwd",
  output: "/",
  exitCode: 0,
});

export const running: TimelineLatestRun = {
  runId: live,
  status: "running",
  startedAt: DateTime.formatIso(at(0)),
  completedAt: null,
};
export const settled = (status: TimelineLatestRun["status"]): TimelineLatestRun => ({
  ...running,
  status,
  completedAt: DateTime.formatIso(at(50)),
});

export const visibleItems = (items: readonly Item[]) =>
  items.map((item, position): OrchestrationV2ProjectedTurnItem => ({
    position,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  }));
