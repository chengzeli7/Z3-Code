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
import { createManagerMessageOrder } from "./managerMessageOrder";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import { loneImageFrameSize } from "./TimelineUserMessageRow.logic";

/** The thread keeps a message out of its items until the message's own run starts. */
const waits = (item: Item) =>
  item.type === "user_message" && item.inputIntent === "queued_turn" && item.status === "pending";

/** One open chat: rows keep their places from one update to the next, as on screen. */
function openChat(internal: readonly RunId[] = []) {
  const place = createManagerMessageOrder();
  return (items: readonly Item[], latestRun = running, optimisticMessages: ChatMessage[] = []) => {
    const isWorking = latestRun.status === "running" || latestRun.status === "starting";
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: visibleItems(items).filter(({ item }) => !waits(item)),
      queuedTurnItems: visibleItems(items).filter(({ item }) => waits(item)),
      optimisticMessages,
      sentMessages: items.flatMap((item) =>
        item.type === "user_message" ? [{ id: item.messageId, createdAt: at(item.ordinal) }] : [],
      ),
    });
    const manager = managerTimeline(
      entries,
      internal.map((id) => ({
        id,
        internalDelivery: { origin: "ledger", visibility: "attention" },
      })),
    );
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
      queued: manager.queued,
      internalRuns: manager.internalRuns,
      place: (rows, liveRunId) => place("manager", rows, liveRunId),
      latestRun,
      runningRunId: isWorking ? live : null,
      isWorking,
    });
  };
}
/** The same thread opened fresh, as after a reload. */
const rowsOf = (...args: Parameters<ReturnType<typeof openChat>>) => openChat()(...args);
const flow = (rows: ReturnType<typeof rowsOf>) =>
  rows.map((row) => {
    if (row.kind === "thinking") return "…";
    if (row.kind !== "message") return row.kind;
    return row.message.id + (row.delivery ? ` ${row.delivery.state}` : "");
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

describe("inline pages in manager chat", () => {
  const htmlRender = { attachmentId: "manager-chart-html", title: "Chart", height: 580 };
  const page = {
    ...base("chart", 2),
    type: "dynamic_tool",
    toolName: "t3-code.html_render",
    input: { title: "Chart" },
    output: JSON.stringify({ htmlRender }),
  } satisfies Item;
  const turn = [ask("question", 1), page, reply("answer", 3)];
  const done = settled("completed");

  const reminder = {
    ...(ask("[台账提醒]\n- x", 1) as Extract<Item, { type: "user_message" }>),
    createdBy: "agent",
    creationSource: "server",
  } satisfies Item;

  it.each([
    [
      "我核对 APP-19080 的取消记录和排查结论，再收掉过期提醒。",
      "APP-19080 已取消，排查待办已收口，未改代码。",
    ],
    ["我核对这次审计的结论，尤其是关掉开关后仍可能影响旧版用户的路径。", "线上影响审计已完成。"],
    ["无需补登，圆桌讨论进行中", "请你确认？失败、故障、阻塞求助"],
  ])("keeps internal turns out of live chat and partial replay: %s", (progress, final) => {
    const chat = openChat([live]);
    expect(flow(chat([reminder]))).toEqual([]);
    expect(flow(chat([reminder, reply(progress, 2, true)]))).toEqual([]);
    expect(flow(chat([reminder, reply(progress, 2), page, reply(final, 4, true)]))).toEqual([]);
    expect(flow(chat([reminder, reply(progress, 2), page, reply(final, 4)], done))).toEqual([]);
    expect(flow(openChat([live])([reply(progress, 2), reply(final, 4)], done))).toEqual([]);
    expect(flow(openChat([live])([reply(progress, 2, true)]))).toEqual([]);
  });

  it("does not let an MCP sender or pasted text assign visibility", () => {
    const text = "无需补登，圆桌讨论进行中";
    expect(flow(rowsOf([ask(reminder.text, 1), reply(text, 2)], done))).toEqual([
      reminder.text,
      text,
    ]);
    expect(flow(rowsOf([{ ...reminder, creationSource: "mcp" }, reply(text, 2)], done))).toContain(
      text,
    );
    expect(flow(rowsOf([reminder, reply(text, 2)], done))).toContain(text);
  });

  it("keeps a partial history page quiet without a loaded run or trigger", () => {
    const visibleTurnItems = visibleItems([
      reply("old progress", 2),
      page,
      reply("old result", 4),
    ]).map((row) => ({
      ...row,
      internalDelivery: { origin: "inspection" as const, visibility: "attention" as const },
    }));
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems,
      optimisticMessages: [],
    });
    expect(managerTimeline(entries, []).conversation).toEqual([]);
    expect(managerTimeline(entries.slice(1, 2), []).conversation).toEqual([]);
  });

  it("keeps independent human replies during a late background result", () => {
    const old = RunId.make("old-ledger");
    const chat = openChat([old]);
    const messages = [
      { ...reminder, inputIntent: "queued_turn" as const, runId: old },
      ask("处理了吗", 3),
      reply("已同步通知", 4, false, old),
      reply("已同步通知用户", 5),
    ];
    expect(flow(chat(messages, done))).toEqual(["处理了吗", "已同步通知用户"]);
    expect(flow(openChat([old])(messages.slice(1), done))).toEqual(["处理了吗", "已同步通知用户"]);
  });

  it("keeps a human steer without opening up an internal reply", () => {
    expect(
      flow(openChat([live])([reminder, steer("接下来呢", 4, "read"), reply("后台结果", 6)], done)),
    ).toEqual(["接下来呢 read"]);
  });

  it("keeps a published page between the question and reply as the turn completes", () => {
    const chat = openChat();
    expect(chat(turn.slice(0, 2))).toContainEqual(
      expect.objectContaining({ kind: "html-render", htmlRender }),
    );
    expect(flow(chat(turn, done))).toEqual(["question", "html-render", "answer"]);
    expect(flow(rowsOf(turn, done))).toEqual(["question", "html-render", "answer"]);
  });

  it("anchors one avatar to the first page through streaming, completion and replay", () => {
    const chat = openChat();
    const pages = [ask("question", 1), page, { ...page, ...base("second", 3) }];
    const pending = chat(pages);
    expect(
      pending.filter((row) => "showAssistantAvatar" in row && row.showAssistantAvatar),
    ).toMatchObject([{ kind: "html-render", groupedWithNext: true }]);
    expect(pending[2]).toMatchObject({ groupedWithPrevious: true, groupedWithNext: false });
    const complete = [...pages, reply("answer", 4)];
    for (const rows of [
      chat([...pages, reply("answer", 4, true)]),
      chat(complete, done),
      rowsOf(complete, done),
    ]) {
      expect(rows.slice(1)).toMatchObject([
        { kind: "html-render", showAssistantAvatar: true, groupedWithNext: true },
        {
          kind: "html-render",
          showAssistantAvatar: false,
          groupedWithPrevious: true,
          groupedWithNext: true,
        },
        { kind: "message", showAssistantAvatar: false, groupedWithPrevious: true },
      ]);
    }
  });

  it("keeps a page separate across runs and intervening questions", () => {
    const other = reply("other", 3, false, RunId.make("other"));
    for (const tail of [[other], [steer("question", 3, "read"), reply("after", 4)]]) {
      const rows = rowsOf([page, ...tail], done);
      expect(rows[0]).toMatchObject({
        kind: "html-render",
        showAssistantAvatar: true,
        groupedWithNext: false,
      });
      expect(rows.at(-1)).toMatchObject({
        kind: "message",
        showAssistantAvatar: true,
        groupedWithPrevious: false,
      });
    }
  });

  it("places a page fetched with older history next to its own reply", () => {
    const chat = openChat();
    const old = RunId.make("old");
    const history = [
      ask("question", 1, old),
      { ...page, runId: old },
      reply("answer", 3, false, old),
    ];
    const recent = [ask("recent", 5), reply("latest", 6)];
    chat(recent, done);
    expect(flow(chat([...history, ...recent], done))).toEqual([
      "question",
      "html-render",
      "answer",
      "recent",
      "latest",
    ]);
  });

  it("keeps failed, unrelated and incomplete tool results out of the conversation", () => {
    expect(
      flow(
        rowsOf(
          [
            ask("question", 1),
            { ...page, status: "failed" },
            { ...page, ...base("other", 3), toolName: "other.html_render" },
            { ...page, ...base("partial", 4), output: "Preparing page" },
            reply("answer", 5),
          ],
          done,
        ),
      ),
    ).toEqual(["question", "answer"]);
  });
});

describe("messages sent while the manager is answering", () => {
  const q1 = ask("q1", 1);
  const tool = command("t1", 2);

  it("stacks quick messages at the end and answers below them all", () => {
    const chat = openChat();
    expect(flow(chat([q1, tool]))).toEqual(["q1 read", "…"]);
    expect(flow(chat([q1, tool], running, [optimistic("q2", 3)]))).toEqual([
      "q1",
      "q2 sending",
      "…",
    ]);
    expect(flow(chat([q1, tool, steer("q2", 3, "committed")]))).toEqual([
      "q1",
      "q2 delivered",
      "…",
    ]);
    const two = [q1, tool, steer("q2", 3, "pending"), steer("q3", 4, "pending")];
    expect(flow(chat(two))).toEqual(["q1", "q2", "q3 delivered", "…"]);
    const read = [q1, tool, steer("q2", 3, "read"), steer("q3", 4, "read")];
    expect(flow(chat(read))).toEqual(["q1", "q2", "q3 read", "…"]);
    expect(flow(chat([...read, reply("a1", 6, true)]))).toEqual(["q1", "q2", "q3", "a1"]);
    expect(flow(chat([...read, reply("a1", 6)], settled("completed")))).toEqual([
      "q1",
      "q2",
      "q3",
      "a1",
    ]);
  });

  it("leaves a message below the reply it interrupted, and waits below it", () => {
    const chat = openChat();
    chat([q1, tool]);
    expect(flow(chat([q1, tool, reply("a1", 3, true)]))).toEqual(["q1", "a1"]);
    // The reply is still streaming above, so the end of the chat shows the wait.
    expect(flow(chat([q1, tool, reply("a1", 3, true)], running, [optimistic("q2", 4)]))).toEqual([
      "q1",
      "a1",
      "q2 sending",
      "…",
    ]);
    const pending = [q1, tool, steer("q2", 4, "pending"), reply("a1", 3, true)];
    expect(flow(chat(pending))).toEqual(["q1", "a1", "q2 delivered", "…"]);
    const read = [q1, tool, reply("a1", 3), steer("q2", 4, "read")];
    expect(flow(chat(read))).toEqual(["q1", "a1", "q2 read", "…"]);
    expect(flow(chat([...read, reply("a2", 6)], settled("completed")))).toEqual([
      "q1",
      "a1",
      "q2",
      "a2",
    ]);
  });

  it("never moves a message the server reorders once the agent has read it", () => {
    // Both messages were on screen before the reply began. The server puts the reply first.
    const before = [q1, tool, steer("q2", 3, "pending"), reply("a1", 5, true)];
    const after = [q1, tool, reply("a1", 5), steer("q2", 3, "read"), reply("a2", 8)];
    const chat = openChat();
    expect(flow(chat(before))).toEqual(["q1", "q2", "a1"]);
    expect(flow(chat(after))).toEqual(["q1", "q2", "a1", "a2", "…"]);
    // A reload reads the same way.
    expect(flow(rowsOf(after))).toEqual(["q1", "q2", "a1", "a2", "…"]);
  });

  it("adds whatever arrives later at the end, even when its clock is behind", () => {
    const chat = openChat();
    chat([q1, tool]);
    // This device's clock is ahead: the bubble is stamped 9, then a reply stamped 5 arrives.
    chat([q1, tool], running, [optimistic("q2", 9)]);
    expect(flow(chat([q1, tool, reply("a1", 5)], running, [optimistic("q2", 9)]))).toEqual([
      "q1",
      "q2",
      "a1",
      "…",
    ]);
    expect(flow(chat([q1, tool, reply("a1", 5), steer("q2", 6, "read")]))).toEqual([
      "q1",
      "q2",
      "a1",
      "…",
    ]);
  });

  it("keeps five quick messages in the order they were sent through partial reads", () => {
    const chat = openChat();
    const states = [
      [],
      ["committed"],
      ["pending", "committed"],
      ["pending", "pending", "committed"],
      ["read", "pending", "pending", "pending"],
      ["read", "read", "read", "read"],
    ] as const;
    for (const state of states) {
      const items = [q1, tool, ...state.map((value, i) => steer(`q${i + 2}`, i + 3, value))];
      const ids = ["q1", ...state.map((_, i) => `q${i + 2}`)];
      const last =
        state.at(-1) === "pending" || state.at(-1) === "committed" ? "delivered" : "read";
      expect(flow(chat(items))).toEqual([...ids.slice(0, -1), `${ids.at(-1)} ${last}`, "…"]);
    }
  });

  it("loads older messages above and never between the ones on screen", () => {
    const old = RunId.make("old");
    const chat = openChat();
    const place = [ask("q1", 11), reply("a1", 12), steer("q2", 13, "read")];
    chat(place);
    expect(flow(chat([ask("p1", 1, old), reply("p2", 2, false, old), ...place]))).toEqual([
      "p1",
      "p2",
      "q1",
      "a1",
      "q2 read",
      "…",
    ]);
  });

  it("keeps every reply once the turn ends, so nothing on screen disappears", () => {
    const items = [q1, reply("a1", 2), tool, reply("a2", 4)];
    expect(flow(rowsOf(items))).toEqual(["q1", "a1", "a2", "…"]);
    expect(flow(rowsOf(items, settled("completed")))).toEqual(["q1", "a1", "a2"]);
  });

  it("shows a queued message where it was sent, before and after its own turn starts", () => {
    const next = RunId.make("next");
    const chat = openChat();
    const wait = [q1, reply("a1", 2, true)];
    chat(wait, running, [optimistic("q2", 3)]);
    // The server queued it behind a turn that cannot take it, such as a compaction.
    expect(flow(chat([...wait, ask("q2", 3, next, true)], running, [optimistic("q2", 3)]))).toEqual(
      ["q1", "a1", "q2 delivered", "…"],
    );
    const done = [q1, reply("a1", 2), reply("a2", 5)];
    expect(flow(chat([...done, ask("q2", 3, next, true)], settled("completed")))).toEqual([
      "q1",
      "a1",
      "q2",
      "a2",
    ]);
    // Its item starts late, but its place is when it was sent.
    const started = {
      ...ask("q2", 3, next),
      inputIntent: "queued_turn",
      startedAt: at(20),
    } as Item;
    const run = { ...running, runId: next, startedAt: DateTime.formatIso(at(20)) };
    expect(flow(chat([...done, started], run))).toEqual(["q1", "a1", "q2", "a2", "…"]);
    expect(flow(rowsOf([...done, started], run))).toEqual(["q1", "a1", "q2", "a2", "…"]);
  });

  it("says delivered until the turn runs, then when it was read", () => {
    const delivery = (rows: ReturnType<typeof rowsOf>) =>
      rows.flatMap((row) => (row.kind === "message" && row.delivery ? [row.delivery] : []));
    const starting = { ...running, status: "starting" as const, startedAt: null };
    expect(delivery(rowsOf([], running, [optimistic("q1", 1)]))).toEqual([{ state: "sending" }]);
    expect(delivery(rowsOf([q1], starting))).toEqual([{ state: "delivered" }]);
    expect(delivery(rowsOf([q1]))).toEqual([{ state: "read", readAt: running.startedAt }]);
    const read = { ...steer("q2", 3, "read"), completedAt: at(7) } as Item;
    expect(delivery(rowsOf([q1, read]))).toEqual([
      { state: "read", readAt: DateTime.formatIso(at(7)) },
    ]);
    // The turn ended without confirming it read this one.
    const dropped = { ...steer("q2", 3, "pending"), status: "cancelled" } as Item;
    expect(delivery(rowsOf([q1, dropped], settled("interrupted")))).toEqual([
      { state: "delivered" },
    ]);
    expect(delivery(rowsOf([q1, reply("a1", 2)], settled("completed")))).toEqual([]);
  });

  it("treats a steer from a provider without receipts as read once the turn moves on", () => {
    const items = [q1, tool, steer("q2", 3, "committed")];
    expect(flow(rowsOf(items))).toEqual(["q1", "q2 delivered", "…"]);
    expect(flow(rowsOf([...items, command("t2", 4)]))).toEqual(["q1", "q2 read", "…"]);
  });

  it("joins bubbles across hidden steps, so one block has one avatar", () => {
    const rows = rowsOf([q1, tool, steer("q2", 3, "read"), command("t2", 6)]);
    expect(rows).toMatchObject([
      { groupedWithNext: true, groupedWithPrevious: false },
      { groupedWithNext: false, groupedWithPrevious: true },
      { showAssistantAvatar: true },
    ]);
  });

  it("gives the wait an avatar only when the reply landing there gets one", () => {
    const items = [q1, reply("a1", 2), command("t1", 3)];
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
      steer("q2", 4, "read"),
      reply("a2", 5),
    ];
    expect(actions(rowsOf(items, settled("completed")))).toEqual(["a1 hover", "a2"]);
    // The live answer has none until its turn ends.
    expect(actions(rowsOf(items))).toEqual(["a1"]);
  });

  it("makes room under a streaming reply as soon as a message lands below it", () => {
    const items = [ask("q1", 1), steer("q2", 4, "pending"), reply("a1", 3, true)];
    expect(actions(rowsOf(items))).toEqual(["a1"]);
    expect(actions(rowsOf([ask("q1", 1), reply("a1", 3, true)]))).toEqual([]);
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

  it("retains an internal error without a prompt at its historical position exactly once", () => {
    const old = RunId.make("earlier-check");
    const rows = openChat([old])(
      [
        failure("offline", 1, false, old),
        failure("retry", 2, false, old),
        ask("next", 3),
        reply("okay", 4),
      ],
      settled("completed"),
    );
    expect(flow(rows)).toEqual(["manager-unfinished", "next", "okay"]);
    expect(rows[0]).toMatchObject({ reason: "Connection reset" });
    expect(flow(openChat([live])([], settled("failed")))).toEqual(["manager-unfinished"]);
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
    expect(flow(rowsOf(recovering))).toEqual(["q1 read", "…"]);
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
