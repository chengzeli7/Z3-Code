import { expect, it } from "vite-plus/test";
import { feishuSignal, linearSignal, triage, type Topic } from "./crossSourceTriage.ts";

const earlier = "2026-12-23T07:20:00Z";
const later = "2026-12-23T15:09:00Z";

function topic(content: string, latestMessageId = "m"): typeof Topic.Type {
  return {
    chatId: "room",
    topicKey: "topic-" + latestMessageId,
    chatType: "group",
    kind: "at_me",
    latestMessageId,
    messageVersion: 1,
    messages: [{ messageId: latestMessageId, content }],
  };
}

function assigned(key: string, title = "", checkedAtIso = later, state = "Todo") {
  return linearSignal({ key, title, state, changeKind: "new_assigned" }, checkedAtIso)!;
}

it("folds one explicit ticket across sources, retaining distinct checks in either order", () => {
  const signals = [
    feishuSignal(topic("崩溃 https://linear.app/kaon-ai/issue/app-32/APP-44?next=APP-33"))!,
    assigned(" app-32 "),
    feishuSignal(topic("APP-32 测试包已好", "second"))!,
  ];
  const result = triage(signals);
  expect(result).toEqual({
    repeated: 0,
    ignored: 0,
    folded: 2,
    suggestions: [
      {
        issue: "APP-32",
        sources: ["feishu", "linear"],
        proposals: ["check_package", "investigate", "review_assignment"],
        hints: [],
      },
    ],
  });
  expect(triage(signals.toReversed())).toEqual(result);
});

it("does not merge ambiguous mentions, questions, private chats or external requests", () => {
  const signals = [
    assigned("APP-9"),
    feishuSignal(topic("APP-9 APP-10 闪退", "many"))!,
    feishuSignal(topic("APP-9 闪退？", "question"))!,
    feishuSignal(topic("APP-9 崩溃，发飞书通知群里", "send"))!,
    feishuSignal({ ...topic("APP-9 生图失败"), chatType: "p2p", kind: "p2p_dm" })!,
  ];
  const result = triage(signals);
  expect(result.folded).toBe(0);
  expect(result.suggestions.slice(1).map((s) => s.proposals)).toEqual(
    Array.from({ length: 4 }, () => ["needs_owner"]),
  );
  expect(result.suggestions.map((s) => s.issue)).toEqual(["APP-9", null, "APP-9", "APP-9", null]);
  expect(result.suggestions.at(-1)?.hints).toEqual([]);
});

it("does not fold a status request or production decision into an investigation", () => {
  for (const text of [
    "APP-9 crash 修改 Linear 状态",
    "APP-9 bug deploy to production",
    "APP-9 线上失败",
  ]) {
    expect(feishuSignal(topic(text))?.proposal).toBe("needs_owner");
  }
});

it.each([
  "崩溃，把状态改成 Done",
  "闪退，把 Linear 工单关掉",
  "崩溃，发消息通知测试群",
  "已出包，回复一下群里",
  "闪退，私聊一下产品",
  "闪退，加到待办",
  "崩溃，直接回滚",
  "crash, update status",
])("keeps a separate owner decision for %s", (request) => {
  const signal = feishuSignal(topic("APP-9 " + request))!;
  expect(triage([assigned("APP-9"), signal])).toMatchObject({
    folded: 0,
    suggestions: [{ sources: ["linear"] }, { sources: ["feishu"], proposals: ["needs_owner"] }],
  });
});

it.each([",", "."])("accepts a Linear URL followed by %s", (suffix) => {
  expect(
    feishuSignal(topic("https://linear.app/kaon-ai/issue/APP-32" + suffix + " crash"))?.issue,
  ).toBe("APP-32");
});

it("ignores foreign URLs, partial identifiers and keys from earlier or unrelated messages", () => {
  for (const text of [
    "P-APP-9",
    "APP-9x",
    "APP-9-10",
    "https://other.invalid/APP-9",
    "https://linear.app/other/issue/APP-9",
  ]) {
    const current = topic(text);
    expect(
      feishuSignal({
        ...current,
        messages: [{ messageId: "older", content: "APP-9" }, ...current.messages],
      })?.issue,
    ).toBeNull();
  }
  for (const override of [
    { chatId: "foreign" },
    { chatType: "p2p" },
    { kind: "p2p_dm" },
    { messageId: "old" },
  ]) {
    expect(
      feishuSignal({ ...topic(""), messages: [{ messageId: "m", content: "APP-9", ...override }] }),
    ).toBeUndefined();
  }
  expect(feishuSignal({ ...topic("APP-9"), kind: "group_watch" })).toBeUndefined();
  expect(assigned("OTHER-9")).toBeUndefined();
  expect(assigned("APP-9", "", "bad")).toBeUndefined();
});

it("reduces out-of-order revisions before filtering and scopes Feishu IDs to the chat", () => {
  const base = topic("APP-1 闪退");
  const revised = {
    ...topic("APP-2 需求不符", "next"),
    topicKey: base.topicKey,
    messageVersion: 2,
  };
  const latest = feishuSignal(revised)!;
  const result = triage([
    latest,
    feishuSignal(base)!,
    latest,
    feishuSignal({ ...base, chatId: "elsewhere" })!,
    assigned("APP-1", "", later, "Done"),
    assigned("APP-1", "", earlier),
  ]);
  expect(result).toMatchObject({
    repeated: 3,
    ignored: 1,
    folded: 0,
    suggestions: [
      { issue: "APP-2", proposals: ["check_requirement"] },
      { issue: "APP-1", proposals: ["investigate"] },
    ],
  });
});

it("keeps an independent owner decision for a Linear bounce-back", () => {
  const change = linearSignal(
    { key: "APP-7", title: "", changeKind: "state_changed", state: "Todo" },
    later,
  )!;
  expect(
    triage([assigned("APP-7", "", earlier), change, feishuSignal(topic("APP-7 crash"))!]),
  ).toMatchObject({
    repeated: 1,
    folded: 0,
    suggestions: [{ proposals: ["needs_owner"] }, { proposals: ["investigate"] }],
  });
});

// Feature-only replay from six historical guagua-feishu-topic load-context
// steps and six guagua-linear-triage changes on Dec 23. Keep only matching
// terms, alias identifiers, preserve the order of the two Linear snapshots.
it("replays twelve redacted workflow observations without inventing an exact match", () => {
  const observations = [
    feishuSignal(topic("？", "a"))!,
    feishuSignal(topic("失败 生图 问题", "b"))!,
    feishuSignal({ ...topic("生图 失败", "c"), chatType: "p2p", kind: "p2p_dm" })!,
    feishuSignal(topic("生图 问题", "d"))!,
    feishuSignal(topic("动态开场 聊天页 发送 聊天页？", "e"))!,
    feishuSignal(topic("线上 问题 APP-62 APP-73 APP-63 APP-67 APP-68", "f"))!,
    assigned("APP-90", "动态开场", earlier),
    assigned("APP-90", "动态开场", later, "In Test"),
    assigned("APP-132", "动态开场 不显示"),
    assigned("APP-133"),
    assigned("APP-42", "生图", later, "In Progress"),
    assigned("APP-68", "", later, "In Test"),
  ];
  const result = triage(observations);
  expect(observations).toHaveLength(12);
  expect(result).toMatchObject({ repeated: 1, ignored: 0, folded: 0 });
  expect(result.suggestions.slice(0, 6).map((s) => [s.issue, s.proposals, s.hints])).toEqual([
    [null, ["needs_owner"], []],
    [null, ["investigate"], ["APP-42"]],
    [null, ["needs_owner"], []],
    [null, ["needs_owner"], ["APP-42"]],
    [null, ["needs_owner"], []],
    [null, ["needs_owner"], []],
  ]);
  expect(result.suggestions.slice(6).map((s) => s.issue)).toEqual([
    "APP-90",
    "APP-132",
    "APP-133",
    "APP-42",
    "APP-68",
  ]);
  expect(result.suggestions.slice(6).every((s) => s.proposals[0] === "review_assignment")).toBe(
    true,
  );
});
