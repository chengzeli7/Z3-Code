import { MessageId, RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import type { ChatMessage } from "../../types";
import { managerTimeline, quietManagerRows, withManagerTasks } from "./guaguaActivity.logic";
import {
  ask,
  at,
  base,
  command,
  live,
  reply,
  running,
  settled,
  steer,
  visibleItems,
  type Item,
} from "./guaguaChatFlow.fixtures";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import { loneImageFrameSize } from "./TimelineUserMessageRow.logic";

function rowsOf(
  items: readonly Item[],
  latestRun = running,
  optimisticMessages: ChatMessage[] = [],
) {
  const isWorking = latestRun.status === "running";
  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: visibleItems(items),
    optimisticMessages,
  });
  const manager = managerTimeline(entries);
  const raw = deriveMessagesTimelineRows({
    timelineEntries: manager.conversation,
    isWorking,
    latestRun,
    runningRunId: isWorking ? live : null,
    hideReplyFoldHeaders: true,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
  });
  return quietManagerRows(withManagerTasks(raw, [], manager.deliveries), {
    entries,
    latestRun,
    runningRunId: isWorking ? live : null,
    isWorking,
  });
}
const flow = (rows: ReturnType<typeof rowsOf>) =>
  rows.map((row) => {
    if (row.kind === "thinking") return "…";
    if (row.kind !== "message") return row.kind;
    return row.message.id + (row.awaitingRead ? "?" : "");
  });
const optimistic = (id: string, second: number): ChatMessage => ({
  id: MessageId.make(id),
  role: "user",
  text: id,
  runId: null,
  inputIntent: "steer",
  createdAt: DateTime.formatIso(at(second)),
  updatedAt: DateTime.formatIso(at(second)),
  streaming: false,
});

describe("messages sent while the manager is answering", () => {
  it("never reorders the two questions and shows one wait, always where the next answer lands", () => {
    const q1 = ask("q1", 1);
    const tool = command("t1", 2);
    expect(flow(rowsOf([q1, tool]))).toEqual(["q1", "…"]);
    expect(flow(rowsOf([q1, tool], running, [optimistic("q2", 3)]))).toEqual(["q1", "…", "q2?"]);
    expect(flow(rowsOf([q1, tool, steer("q2", 3, "committed")]))).toEqual(["q1", "…", "q2?"]);
    expect(flow(rowsOf([q1, tool, steer("q2", 3, "pending")]))).toEqual(["q1", "…", "q2?"]);
    // The first answer streams in place of the wait. The steer below does not hide that.
    expect(flow(rowsOf([q1, tool, steer("q2", 3, "pending"), reply("a1", 4, true)]))).toEqual([
      "q1",
      "a1",
      "q2?",
    ]);
    // The server moves the steer behind the answer once it is read.
    const read = [q1, tool, reply("a1", 4), steer("q2", 3, "read")];
    expect(flow(rowsOf(read))).toEqual(["q1", "a1", "q2", "…"]);
    expect(flow(rowsOf([...read, reply("a2", 6, true)]))).toEqual(["q1", "a1", "q2", "a2"]);
    expect(flow(rowsOf([...read, reply("a2", 6)], settled("completed")))).toEqual([
      "q1",
      "a1",
      "q2",
      "a2",
    ]);
  });

  it("treats a steer from a provider without receipts as read once the turn moves on", () => {
    const items = [ask("q1", 1), command("t1", 2), steer("q2", 3, "committed")];
    expect(flow(rowsOf(items))).toEqual(["q1", "…", "q2?"]);
    expect(flow(rowsOf([...items, command("t2", 4)]))).toEqual(["q1", "q2", "…"]);
  });

  it("keeps three quick messages in order while only the first has been read", () => {
    const head = [ask("q1", 1), command("t1", 2)];
    // q3 is committed but not yet marked pending when the first answer arrives.
    expect(
      flow(
        rowsOf([
          ...head,
          steer("q2", 3, "pending"),
          steer("q3", 4, "committed"),
          reply("a1", 5, true),
        ]),
      ),
    ).toEqual(["q1", "a1", "q2?", "q3?"]);
    const partial = [
      ...head,
      reply("a1", 5),
      steer("q2", 3, "read"),
      steer("q3", 4, "pending"),
      steer("q4", 6, "pending"),
    ];
    expect(flow(rowsOf(partial))).toEqual(["q1", "a1", "q2", "…", "q3?", "q4?"]);
    const rows = rowsOf([...partial, reply("a2", 7, true)]);
    expect(flow(rows)).toEqual(["q1", "a1", "q2", "a2", "q3?", "q4?"]);
    const waiting = rows.filter((row) => row.kind === "message" && row.awaitingRead);
    expect(waiting).toMatchObject([
      { groupedWithPrevious: false, groupedWithNext: true },
      { groupedWithPrevious: true, groupedWithNext: false },
    ]);
  });

  it("rebuilds the same order after a reconnect, whatever the local clock said", () => {
    const items = [
      ask("q1", 1),
      reply("a1", 30),
      steer("q2", 3, "read"),
      steer("q3", 2, "pending"),
    ];
    expect(flow(rowsOf(items))).toEqual(["q1", "a1", "q2", "…", "q3?"]);
    // The same message still held locally is not repeated.
    expect(flow(rowsOf(items, running, [optimistic("q3", 99)]))).toEqual([
      "q1",
      "a1",
      "q2",
      "…",
      "q3?",
    ]);
  });

  it("hands an unread message to the queue without showing it twice", () => {
    const items = [ask("q1", 1), reply("a1", 2), ask("q2", 3, live, true)];
    expect(flow(rowsOf(items, settled("completed"), [optimistic("q2", 3)]))).toEqual(["q1", "a1"]);
  });

  it("joins bubbles across hidden steps, so one block has one avatar", () => {
    const rows = rowsOf([ask("q1", 1), command("t1", 2), steer("q2", 3, "read"), command("t2", 6)]);
    expect(flow(rows)).toEqual(["q1", "q2", "…"]);
    expect(rows).toMatchObject([
      { groupedWithNext: true, groupedWithPrevious: false },
      { groupedWithNext: false, groupedWithPrevious: true },
      { showAssistantAvatar: true },
    ]);
  });

  it("gives the wait an avatar only when the reply landing there gets one", () => {
    const items = [ask("q1", 1), reply("a1", 2), command("t1", 3)];
    expect(rowsOf(items).at(-1)).not.toHaveProperty("showAssistantAvatar");
    const landed = rowsOf([...items, reply("a2", 4, true)]).at(-1);
    expect(landed).toMatchObject({ showAssistantAvatar: false });
  });
});

describe("manager reply actions", () => {
  const actions = (rows: ReturnType<typeof rowsOf>) =>
    rows.flatMap((row) =>
      row.kind === "message" && row.showAssistantMeta
        ? [row.message.id + (row.actionsOnHover ? " hover" : "")]
        : [],
    );

  it("puts them under the last reply to each message and keeps the newest visible", () => {
    const items = [
      ask("q1", 1),
      reply("progress", 2),
      reply("a1", 3),
      steer("q2", 2, "read"),
      reply("a2", 5),
    ];
    expect(actions(rowsOf(items, settled("completed")))).toEqual(["a1 hover", "a2"]);
    // The live answer has none until its turn ends.
    expect(actions(rowsOf(items))).toEqual(["a1"]);
  });

  it("waits while an unread message leaves the answer above it open", () => {
    const items = [ask("q1", 1), reply("a1", 3), steer("q2", 4, "pending")];
    expect(actions(rowsOf(items))).toEqual([]);
  });
});

describe("unfinished manager turns", () => {
  const failure = (id: string, second: number, usage = false, runId = live): Item => ({
    ...base(id, second, runId),
    type: "error",
    status: "failed",
    failure: {
      class: usage ? "usage_limit" : "provider_error",
      message: "Connection reset\nstack",
      code: null,
      retryable: null,
    },
  });
  const stop = (second: number): Item => ({
    ...base("stop", second),
    type: "run_interrupt_result",
    status: "interrupted",
    message: "Stopped by user",
  });

  it("notes a failure or stop below its own message, even after later turns", () => {
    const old = RunId.make("old");
    const rows = rowsOf(
      [
        ask("q0", 1, old),
        failure("e0", 2, true, old),
        ask("q1", 3),
        reply("half", 4),
        failure("e1", 5),
      ],
      settled("failed"),
    );
    expect(flow(rows)).toEqual(["q0", "manager-unfinished", "q1", "half", "manager-unfinished"]);
    expect(rows[1]).toMatchObject({ outcome: "usage_limit" });
    expect(rows[4]).toMatchObject({ outcome: "failed", reason: "Connection reset" });
    expect(rowsOf([ask("q1", 1), stop(2)], settled("interrupted"))[1]).toMatchObject({
      kind: "manager-unfinished",
      outcome: "interrupted",
      reason: null,
    });
  });

  it("stays quiet while the turn runs, after it recovers, and for turns you did not start", () => {
    const recovering = [ask("q1", 1), failure("e1", 2)];
    expect(flow(rowsOf(recovering))).toEqual(["q1", "…"]);
    expect(flow(rowsOf([...recovering, reply("a1", 3)], settled("completed")))).toEqual([
      "q1",
      "a1",
    ]);
    const background = RunId.make("background");
    expect(
      flow(
        rowsOf([ask("q1", 1), reply("a1", 2), failure("e", 3, false, background)], {
          ...settled("failed"),
          runId: background,
        }),
      ),
    ).toEqual(["q1", "a1"]);
  });
});

it("gives upright images more height and crops long ones to their top", () => {
  expect(loneImageFrameSize({ width: 1080, height: 2400 })).toEqual({
    width: 86.4,
    height: 192,
    cropped: false,
  });
  expect(loneImageFrameSize({ width: 1080, height: 2400 }, true)).toEqual({
    width: 144,
    height: 320,
    cropped: false,
  });
  expect(loneImageFrameSize({ width: 1080, height: 9000 }, true)).toEqual({
    width: 180,
    height: 320,
    cropped: true,
  });
  expect(loneImageFrameSize({ width: 1600, height: 900 }, true).height).toBe(192);
  expect(loneImageFrameSize({ width: 40, height: 200 }, true)).toEqual({
    width: 40,
    height: 200,
    cropped: false,
  });
});
