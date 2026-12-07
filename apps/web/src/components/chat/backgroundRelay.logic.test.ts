import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../../session-logic";
import {
  buildFeishuDirectSendInstruction,
  buildPendingDecisionInstruction,
  clearBackgroundRelayNewArrivals,
  createInitialBackgroundRelayVisitState,
  deriveBackgroundRelayFeed,
  isSystemInternalHandoffText,
  parseFeishuDraftSuggestion,
  reconcileBackgroundRelayVisitState,
} from "./backgroundRelay.logic";

const ENV_ID = EnvironmentId.make("env-main");

function userEntry(
  id: string,
  text: string,
  overrides: Partial<Extract<TimelineEntry, { kind: "message" }>["message"]> = {},
): TimelineEntry {
  const messageId = MessageId.make(id);
  return {
    id: messageId,
    kind: "message",
    createdAt: overrides.createdAt ?? "2026-12-07T10:00:00.000Z",
    message: {
      id: messageId,
      role: "user",
      text,
      runId: null,
      streaming: false,
      createdBy: "user",
      creationSource: "web",
      createdAt: overrides.createdAt ?? "2026-12-07T10:00:00.000Z",
      updatedAt: overrides.updatedAt ?? "2026-12-07T10:00:00.000Z",
      ...overrides,
    },
  };
}

function assistantEntry(
  id: string,
  text: string,
  overrides: Partial<Extract<TimelineEntry, { kind: "message" }>["message"]> = {},
): TimelineEntry {
  const messageId = MessageId.make(id);
  return {
    id: messageId,
    kind: "message",
    createdAt: overrides.createdAt ?? "2026-12-07T10:00:05.000Z",
    message: {
      id: messageId,
      role: "assistant",
      text,
      runId: null,
      streaming: false,
      createdAt: overrides.createdAt ?? "2026-12-07T10:00:05.000Z",
      updatedAt: overrides.updatedAt ?? "2026-12-07T10:00:05.000Z",
      ...overrides,
    },
  };
}

describe("backgroundRelay.logic", () => {
  it("parses steady and short Feishu reply drafts from radar messages", () => {
    const parsed = parseFeishuDraftSuggestion(
      [
        "回复目标：李欣然私聊 · 提测进度",
        "追问生图档位 V2 提测情况。",
        "- **稳妥版**：还没正式提测，剩最后一组真机自测，过完推完 PR 就同步你。",
        "- **简短版**：还没哈，还在跑最后一组真机自测，跑完就提测～",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      targetLabel: "李欣然私聊 · 提测进度",
      steady: "还没正式提测，剩最后一组真机自测，过完推完 PR 就同步你。",
      short: "还没哈，还在跑最后一组真机自测，跑完就提测～",
    });
  });

  it("ignores historical items on hydration and earlier paging, while highlighting live arrivals", () => {
    const existing = userEntry("bg-old", "旧回执", {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread-old"),
      createdAt: "2026-12-07T09:00:00.000Z",
    });
    const human = userEntry("human-1", "继续主线聊", {
      createdAt: "2026-12-07T10:00:00.000Z",
    });

    const initial = createInitialBackgroundRelayVisitState("env:main", true, [existing, human]);
    expect(initial.newArrivalIds.size).toBe(0);

    const earlier = userEntry("bg-earlier", "更早的历史回执", {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread-earlier"),
      createdAt: "2026-12-07T08:00:00.000Z",
    });
    const afterPage = reconcileBackgroundRelayVisitState(initial, {
      threadKey: "env:main",
      hydrated: true,
      timelineEntries: [earlier, existing, human],
    });
    expect(afterPage.newArrivalIds.size).toBe(0);

    const live = userEntry("bg-live", "PR #1969 · 冲突预检：撞了 4 个文件，待拍板是否授权解冲突", {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread-pr-1969"),
      createdAt: "2026-12-07T10:02:00.000Z",
    });
    const afterLive = reconcileBackgroundRelayVisitState(afterPage, {
      threadKey: "env:main",
      hydrated: true,
      timelineEntries: [earlier, existing, human, live],
    });
    expect([...afterLive.newArrivalIds]).toEqual([MessageId.make("bg-live")]);

    const cleared = clearBackgroundRelayNewArrivals(afterLive);
    expect(cleared.newArrivalIds.size).toBe(0);
  });

  it("classifies active items into mutually exclusive action, feishu, and subthread tabs", () => {
    const subRunId = RunId.make("run-sub-1");
    const conflictRunId = RunId.make("run-conflict-1");
    const feishuRunId = RunId.make("run-feishu-1");

    const entries: TimelineEntry[] = [
      userEntry("human-1", "聊点正事", { createdAt: "2026-12-07T10:00:00.000Z" }),
      assistantEntry("asst-human-1", "好的", { createdAt: "2026-12-07T10:00:05.000Z" }),
      userEntry("bg-sub", "PR #1976 · shard 4 mock 已修并推送，CI 重跑中", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: ThreadId.make("thread-sub"),
        runId: subRunId,
        createdAt: "2026-12-07T10:01:00.000Z",
      }),
      assistantEntry("asst-sub", "总管已更新台账，出终态再提醒你。", {
        runId: subRunId,
        createdAt: "2026-12-07T10:01:05.000Z",
      }),
      userEntry(
        "bg-conflict",
        "PR #1969 冲突预检完成，与 main 撞了 4 个文件，待拍板是否授权解冲突。",
        {
          createdBy: "agent",
          creationSource: "mcp",
          linkedSender: {
            environmentId: EnvironmentId.make("env-remote"),
            threadId: ThreadId.make("thread-conflict"),
            title: "PR #1969 · 冲突预检",
          },
          runId: conflictRunId,
          createdAt: "2026-12-07T10:02:00.000Z",
        },
      ),
      userEntry(
        "bg-feishu-draft",
        "飞书雷达同步：李欣然私聊追问提测进度\n稳妥版：还没正式提测，跑完真机就推。\n简短版：还没哈，跑完真机就提测～",
        {
          createdBy: "agent",
          creationSource: "server",
          runId: feishuRunId,
          createdAt: "2026-12-07T10:03:00.000Z",
        },
      ),
      userEntry("bg-feishu-radar", "飞书群聊提醒：产品群 @你 询问本周发版窗口", {
        createdBy: "agent",
        creationSource: "server",
        createdAt: "2026-12-07T10:04:00.000Z",
      }),
    ];

    const result = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: entries,
      newArrivalIds: new Set([MessageId.make("bg-feishu-draft")]),
    });

    expect(result.counts).toEqual({
      all: 4,
      action: 1,
      feishu: 2,
      subthread: 1,
    });
    expect(result.activeItems.map((item) => [item.id, item.tab, item.tagKind, item.isNew])).toEqual(
      [
        [MessageId.make("bg-feishu-radar"), "feishu", "feishu", false],
        [MessageId.make("bg-feishu-draft"), "feishu", "feishu", true],
        [MessageId.make("bg-conflict"), "action", "action", false],
        [MessageId.make("bg-sub"), "subthread", "subthread", false],
      ],
    );
    expect(result.activeItems[1]?.feishuDraft).toEqual({
      targetLabel: null,
      steady: "还没正式提测，跑完真机就推。",
      short: "还没哈，跑完真机就提测～",
    });
    expect(result.activeItems[2]?.pendingAction).toEqual({ kind: "resolve-conflict" });
    expect(result.activeItems[3]?.replySummary).toBe("总管已更新台账，出终态再提醒你。");

    expect(
      buildFeishuDirectSendInstruction({
        sourceLabel: "飞书雷达",
        targetLabel: "李欣然",
        draftText: "跑完真机就同步你。",
      }),
    ).toContain("李欣然");
    expect(
      buildPendingDecisionInstruction({
        actionLabel: "授权解冲突",
        sourceLabel: "PR #1969",
        summary: "与 main 撞了 4 个文件",
      }),
    ).toContain("授权解冲突");
  });

  it("collapses older same-source updates by thread or PR number and keeps dismissed stacks clean", () => {
    const senderThreadId = ThreadId.make("thread-pr-1976");
    const entries: TimelineEntry[] = [
      userEntry("pr1976-1", "PR #1976 · 正在修 spotless", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId,
        createdAt: "2026-12-07T10:01:00.000Z",
      }),
      // Same PR without senderThreadId also collapses by PR number.
      userEntry("pr1980-1", "PR #1980 · 触发首轮 CI", {
        createdBy: "agent",
        creationSource: "server",
        createdAt: "2026-12-07T10:02:00.000Z",
      }),
      userEntry("pr1976-2", "PR #1976 · shard 4 mock 已修，等待 CI", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId,
        createdAt: "2026-12-07T10:05:00.000Z",
      }),
      userEntry("pr1980-2", "PR #1980 · 首轮 CI 全部通过", {
        createdBy: "agent",
        creationSource: "server",
        createdAt: "2026-12-07T10:08:00.000Z",
      }),
      userEntry("pr1976-3", "PR #1976 · CI 全绿，随时可合入", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId,
        createdAt: "2026-12-07T10:10:00.000Z",
      }),
    ];

    const collapsed = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: entries,
      newArrivalIds: new Set(),
    });
    expect(collapsed.activeItems).toHaveLength(2);
    expect(collapsed.activeItems[0]?.id).toBe(MessageId.make("pr1976-3"));
    expect(collapsed.activeItems[0]?.stackedHistory.map((item) => item.id)).toEqual([
      MessageId.make("pr1976-2"),
      MessageId.make("pr1976-1"),
    ]);
    expect(collapsed.activeItems[1]?.id).toBe(MessageId.make("pr1980-2"));
    expect(collapsed.activeItems[1]?.stackedHistory.map((item) => item.id)).toEqual([
      MessageId.make("pr1980-1"),
    ]);

    // Dismissing the head archives the card without leaking older stacked updates back to active.
    const dismissed = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: entries,
      newArrivalIds: new Set(),
      handledEntries: [{ id: MessageId.make("pr1976-3"), reason: "dismissed" }],
    });
    expect(dismissed.activeItems.map((item) => item.id)).toEqual([MessageId.make("pr1980-2")]);
    expect(dismissed.archivedItems).toEqual([
      expect.objectContaining({
        id: MessageId.make("pr1976-3"),
        reason: "dismissed",
        restorable: true,
      }),
    ]);

    // A brand-new update from the same source wakes up a fresh active card.
    const woken = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: [
        ...entries,
        userEntry("pr1976-4", "PR #1976 · 收到新的评审评论", {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId,
          createdAt: "2026-12-07T10:20:00.000Z",
        }),
      ],
      newArrivalIds: new Set(),
      handledEntries: [{ id: MessageId.make("pr1976-3"), reason: "dismissed" }],
    });
    expect(woken.activeItems[0]?.id).toBe(MessageId.make("pr1976-4"));
    expect(woken.activeItems[0]?.stackedHistory).toHaveLength(3);
  });

  it("auto-retires pending actions after a later human reply or when sender thread settles", () => {
    const settledThreadId = ThreadId.make("thread-settled");
    const activeThreadId = ThreadId.make("thread-still-open");

    const entries: TimelineEntry[] = [
      userEntry("action-replied", "PR #1969 冲突预检完成，待拍板是否授权解冲突", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: activeThreadId,
        createdAt: "2026-12-07T10:01:00.000Z",
      }),
      // Human replied later in main timeline -> retires action-replied.
      userEntry("human-reply", "授权解冲突吧，直接按 main 合并。", {
        createdAt: "2026-12-07T10:02:00.000Z",
      }),
      userEntry("action-settled", "PR #1972 CI 全绿，请确认是否合并", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: settledThreadId,
        createdAt: "2026-12-07T10:03:00.000Z",
      }),
      userEntry("action-open", "PR #1988 预发检查完毕，待拍板是否发布", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: ThreadId.make("thread-release"),
        createdAt: "2026-12-07T10:04:00.000Z",
      }),
    ];

    const settledSenderKeys = new Set([scopedThreadKey(scopeThreadRef(ENV_ID, settledThreadId))]);
    const result = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: entries,
      newArrivalIds: new Set(),
      settledSenderKeys,
    });

    expect(result.activeItems.map((item) => item.id)).toEqual([MessageId.make("action-open")]);
    expect(result.counts).toEqual({ all: 1, action: 1, feishu: 0, subthread: 0 });
    expect(
      result.archivedItems.map((item) => ({
        id: item.id,
        reason: item.reason,
        restorable: item.restorable,
      })),
    ).toEqual([
      { id: MessageId.make("action-settled"), reason: "sender-settled", restorable: false },
      { id: MessageId.make("action-replied"), reason: "human-replied", restorable: false },
    ]);
  });

  it("filters system internal handoff messages straight to archive and never treats them as actions", () => {
    expect(isSystemInternalHandoffText("[系统内部 · 白天无感原地换脑交接] 待拍板清单如下")).toBe(
      true,
    );
    expect(isSystemInternalHandoffText("[上一班总管主线交接] 你已接棒上一班主线")).toBe(true);

    const entries: TimelineEntry[] = [
      userEntry(
        "sys-handoff",
        "[系统内部 · 白天无感原地换脑交接]\n你已接棒上一班主线，其中有待拍板解冲突与是否合并事项。",
        {
          createdBy: "agent",
          creationSource: "server",
          createdAt: "2026-12-07T09:00:00.000Z",
        },
      ),
      userEntry("real-sub", "PR #1990 · 单测跑通", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: ThreadId.make("thread-1990"),
        createdAt: "2026-12-07T09:10:00.000Z",
      }),
    ];

    const result = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: entries,
      newArrivalIds: new Set(),
    });

    expect(result.counts).toEqual({ all: 1, action: 0, feishu: 0, subthread: 1 });
    expect(result.activeItems.map((item) => item.id)).toEqual([MessageId.make("real-sub")]);
    expect(result.archivedItems).toEqual([
      expect.objectContaining({
        id: MessageId.make("sys-handoff"),
        reason: "system-handoff",
        restorable: false,
      }),
    ]);
  });

  it("reuses WeakMap cached parse fields across streaming chunks on unrelated messages", () => {
    const feishuEntry = userEntry(
      "bg-feishu",
      "回复目标：李欣然\n稳妥版：还没正式提测。\n简短版：还没哈～",
      {
        createdBy: "agent",
        creationSource: "server",
        createdAt: "2026-12-07T10:00:00.000Z",
      },
    );
    const streamingRunId = RunId.make("run-main-stream");
    const first = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: [
        feishuEntry,
        userEntry("human-1", "写个方案", { createdAt: "2026-12-07T10:01:00.000Z" }),
        assistantEntry("asst-stream", "第一段...", {
          runId: streamingRunId,
          streaming: true,
          createdAt: "2026-12-07T10:01:01.000Z",
        }),
      ],
      newArrivalIds: new Set(),
    });
    const second = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: [
        feishuEntry,
        userEntry("human-1", "写个方案", { createdAt: "2026-12-07T10:01:00.000Z" }),
        assistantEntry("asst-stream", "第一段...第二段增量输出", {
          runId: streamingRunId,
          streaming: true,
          createdAt: "2026-12-07T10:01:01.000Z",
        }),
      ],
      newArrivalIds: new Set(),
    });

    // Exact same feishuDraft object reference proves WeakMap cache hit without re-running regexes.
    expect(second.activeItems[0]?.feishuDraft).toBe(first.activeItems[0]?.feishuDraft);
  });
});
