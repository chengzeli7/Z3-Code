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
  isBackgroundRelayEnabledForThread,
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

  it("keeps dev subthreads and Feishu-group PR review notifications out of the Feishu tab", () => {
    const radarThreadId = ThreadId.make("thread-feishu-radar");
    const devThreadId = ThreadId.make("thread-z3-ui");
    const prThreadId = ThreadId.make("thread-pr-1969");

    const entries: TimelineEntry[] = [
      userEntry(
        "dev-z3-report",
        "后台动态栏 V2（含自适应高度）已落地：4 组互斥页签（「全部 / 待拍板 / 飞书 / 子线程」），顶部「清空已读」不误伤待拍板和飞书。\n下一步由主线决定是否合入本地 main。",
        {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: devThreadId,
          createdAt: "2026-12-07T19:40:00.000Z",
        },
      ),
      userEntry("dev-pr-feishu-mention", "PR #1969 已在飞书群发起复审，当前等待 CI 终态。", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: prThreadId,
        createdAt: "2026-12-07T19:41:00.000Z",
      }),
      userEntry(
        "radar-pr-review-in-feishu-group",
        "雷达同步：飞书『Android 原生』群收到 Android Master 对 PR #1969 的第 2 轮复审通知，openChatId=oc_android_native。",
        {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: radarThreadId,
          createdAt: "2026-12-07T19:42:00.000Z",
        },
      ),
      userEntry(
        "radar-real-feishu-dm",
        "雷达同步：黎星刚刚（19:43）发来飞书私聊，询问平时主力模型选择。\nhttps://applink.feishu.cn/client/chat/open?openChatId=oc_lixing",
        {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: radarThreadId,
          createdAt: "2026-12-07T19:43:00.000Z",
        },
      ),
    ];

    const result = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: entries,
      newArrivalIds: new Set(),
    });

    const byId = new Map(result.activeItems.map((item) => [item.id, item]));
    expect(byId.get(MessageId.make("dev-z3-report"))?.tab).toBe("action");
    expect(byId.get(MessageId.make("dev-z3-report"))?.pendingAction).toEqual({ kind: "merge" });
    expect(byId.get(MessageId.make("dev-pr-feishu-mention"))?.tab).toBe("subthread");
    expect(byId.get(MessageId.make("radar-pr-review-in-feishu-group"))?.tab).toBe("subthread");
    expect(byId.get(MessageId.make("radar-real-feishu-dm"))?.tab).toBe("feishu");
    expect(byId.get(MessageId.make("radar-real-feishu-dm"))?.inferredTitle).toBe("黎星");
    expect(result.counts).toEqual({ all: 4, action: 1, feishu: 1, subthread: 2 });
  });

  it("detects natural-person merge decisions and auto-retires them after a later human reply", () => {
    const pr1969Thread = ThreadId.make("thread-pr-1969");
    const z3Thread = ThreadId.make("thread-z3-ui");

    const beforeReply: TimelineEntry[] = [
      userEntry(
        "pr1969-final",
        "PR #1969 冲突已全部解完且 CI 全绿，可请承泽拍板合并（等待承泽人工确认合并）。",
        {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: pr1969Thread,
          createdAt: "2026-12-07T19:06:00.000Z",
        },
      ),
      userEntry(
        "z3-1940-final",
        "后台动态栏 V2 与三处性能加固已验证提交，下一步由主线决定是否合入本地 main。",
        {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: z3Thread,
          createdAt: "2026-12-07T19:40:00.000Z",
        },
      ),
    ];

    const activeBefore = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: beforeReply,
      newArrivalIds: new Set(),
    });
    expect(activeBefore.counts).toEqual({ all: 2, action: 2, feishu: 0, subthread: 0 });
    expect(activeBefore.activeItems.map((item) => item.pendingAction)).toEqual([
      { kind: "merge" },
      { kind: "merge" },
    ]);

    const afterReply = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: [
        beforeReply[0]!,
        userEntry("human-merge-prs", "两个 PR 都压缩合并吧", {
          createdAt: "2026-12-07T19:14:00.000Z",
        }),
        beforeReply[1]!,
        userEntry("human-merge-main", "确认合入本地 main", {
          createdAt: "2026-12-07T19:42:00.000Z",
        }),
      ],
      newArrivalIds: new Set(),
    });
    expect(afterReply.activeItems).toHaveLength(0);
    expect(afterReply.archivedItems.map((item) => [item.id, item.reason])).toEqual([
      [MessageId.make("z3-1940-final"), "human-replied"],
      [MessageId.make("pr1969-final"), "human-replied"],
    ]);
  });

  it("groups by Feishu target, radar PR number, or dev thread without cross-collapsing unrelated alerts", () => {
    const sharedRadarThread = ThreadId.make("thread-shared-radar-webhook");
    const devThread = ThreadId.make("thread-dev-feature");

    const entries: TimelineEntry[] = [
      // Two different colleagues from the same radar webhook thread must NOT collapse together.
      userEntry("dm-lixing-1", "雷达同步：黎星刚刚（19:10）发来飞书私聊：你开 Antigravity 了吗？", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: sharedRadarThread,
        createdAt: "2026-12-07T19:10:00.000Z",
      }),
      userEntry("dm-lixing-2", "雷达同步：黎星刚刚（19:12）发来飞书私聊：顺便问下额度够用吗？", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: sharedRadarThread,
        createdAt: "2026-12-07T19:12:00.000Z",
      }),
      userEntry("dm-lixinran", "雷达同步：李欣然刚刚（19:15）发来飞书私聊：提测今天能推吗？", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: sharedRadarThread,
        createdAt: "2026-12-07T19:15:00.000Z",
      }),
      // Two different PRs from the same radar webhook thread must group by PR number, not webhook thread.
      userEntry("radar-pr-1969-1", "雷达同步：PR #1969 Android Master 第 1 轮复审开始", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: sharedRadarThread,
        createdAt: "2026-12-07T19:16:00.000Z",
      }),
      userEntry("radar-pr-1976-1", "雷达同步：PR #1976 Android Master 第 1 轮复审开始", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: sharedRadarThread,
        createdAt: "2026-12-07T19:17:00.000Z",
      }),
      userEntry("radar-pr-1969-2", "雷达同步：PR #1969 Android Master 第 2 轮复审通过", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: sharedRadarThread,
        createdAt: "2026-12-07T19:18:00.000Z",
      }),
      // Dev subthread moving from subthread progress -> action stays collapsed under the same thread.
      userEntry("dev-step-1", "正在补单测和类型检查", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: devThread,
        createdAt: "2026-12-07T19:19:00.000Z",
      }),
      userEntry("dev-step-2", "全部验证通过，下一步由主线决定是否合入本地 main。", {
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: devThread,
        createdAt: "2026-12-07T19:20:00.000Z",
      }),
    ];

    const result = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: entries,
      newArrivalIds: new Set(),
    });

    const byId = new Map(result.activeItems.map((item) => [item.id, item]));
    expect(result.activeItems).toHaveLength(5);
    expect(byId.get(MessageId.make("dm-lixing-2"))?.stackedHistory.map((item) => item.id)).toEqual([
      MessageId.make("dm-lixing-1"),
    ]);
    expect(byId.get(MessageId.make("dm-lixinran"))?.stackedHistory).toEqual([]);
    expect(
      byId.get(MessageId.make("radar-pr-1969-2"))?.stackedHistory.map((item) => item.id),
    ).toEqual([MessageId.make("radar-pr-1969-1")]);
    expect(byId.get(MessageId.make("radar-pr-1976-1"))?.stackedHistory).toEqual([]);
    expect(byId.get(MessageId.make("dev-step-2"))?.tab).toBe("action");
    expect(byId.get(MessageId.make("dev-step-2"))?.stackedHistory.map((item) => item.id)).toEqual([
      MessageId.make("dev-step-1"),
    ]);
  });

  it("strips hint prefixes and outer matched quotes from Feishu reply drafts", () => {
    const parsedSingleLine = parseFeishuDraftSuggestion(
      [
        "黎星刚刚（19:22）发来飞书私聊",
        "- **稳妥版**：草稿（按实际改「开了 / 还没开」）：「开了，平时跑 Gemini 和 Codex 居多。」",
        "- **简短版**：建议回复：「开了，日常主用 Gemini～」",
      ].join("\n"),
    );
    expect(parsedSingleLine).toEqual({
      targetLabel: null,
      steady: "开了，平时跑 Gemini 和 Codex 居多。",
      short: "开了，日常主用 Gemini～",
    });

    const parsedMultiline = parseFeishuDraftSuggestion(
      [
        "稳妥版：",
        "> 参考草稿（可微调）：“还没正式提测，跑完真机就同步你。”",
        "简短版：",
        '> 回复文案："还没哈，跑完就推～"',
      ].join("\n"),
    );
    expect(parsedMultiline).toEqual({
      targetLabel: null,
      steady: "还没正式提测，跑完真机就同步你。",
      short: "还没哈，跑完就推～",
    });
  });

  it("enables background relay rail only on primary manager threads inside the Ze Dot project", () => {
    const zeDotByRoot = { title: "Workspace", workspaceRoot: "/Users/chengze/.ze-code-dot" };
    const zeDotByTitle = { title: "Ze Dot", workspaceRoot: "/tmp/custom-dot" };
    const normalProject = {
      title: "ze-code",
      workspaceRoot: "/Users/chengze/StudioProjects/ze-code",
    };
    const androidProject = {
      title: "emochi-android",
      workspaceRoot: "/Users/chengze/StudioProjects/emochi-android",
    };

    // Allowed: pinned or manager-titled thread inside Ze Dot project.
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotByRoot,
        thread: { title: "工作台", pinnedAt: "2026-12-01T00:00:00.000Z" },
      }),
    ).toBe(true);
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotByTitle,
        thread: { title: "总管 · 工作与雷达中心", pinnedAt: null },
      }),
    ).toBe(true);

    // Disallowed: non-manager scheduled/radar threads inside Ze Dot.
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotByRoot,
        thread: { title: "Ze Dot Event Radar", pinnedAt: null },
      }),
    ).toBe(false);
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: true,
        project: zeDotByRoot,
        thread: { title: "总管 · 子代理", pinnedAt: "2026-12-01T00:00:00.000Z" },
      }),
    ).toBe(false);

    // Disallowed: any other project, even when pinned or titled with 总管.
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: normalProject,
        thread: { title: "总管派活测试", pinnedAt: "2026-12-01T00:00:00.000Z" },
      }),
    ).toBe(false);
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: androidProject,
        thread: { title: "PR #1969", pinnedAt: null },
      }),
    ).toBe(false);
  });

  it("does not attach a post-steer human reply to an earlier background relay item sharing the same runId", () => {
    const sharedRunId = RunId.make("run-shared-steer");
    const withPreSteerReply = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: [
        userEntry("bg-1", "PR #1976 · 构建通过", {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: ThreadId.make("thread-pr-1976"),
          runId: sharedRunId,
          createdAt: "2026-12-07T20:00:00.000Z",
        }),
        assistantEntry("asst-bg-ack", "总管已登记 PR #1976 绿灯。", {
          runId: sharedRunId,
          createdAt: "2026-12-07T20:00:02.000Z",
        }),
        userEntry("human-steer", "顺便查一下晚间发版时间", {
          runId: sharedRunId,
          createdAt: "2026-12-07T20:00:05.000Z",
        }),
        assistantEntry("asst-human-answer", "晚间发版时间定在 21:00。", {
          runId: sharedRunId,
          createdAt: "2026-12-07T20:00:08.000Z",
        }),
      ],
      newArrivalIds: new Set(),
    });
    expect(withPreSteerReply.activeItems[0]?.replySummary).toBe("总管已登记 PR #1976 绿灯。");

    const withoutPreSteerReply = deriveBackgroundRelayFeed({
      environmentId: ENV_ID,
      timelineEntries: [
        userEntry("bg-2", "PR #1980 · 单测跑完", {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: ThreadId.make("thread-pr-1980"),
          runId: sharedRunId,
          createdAt: "2026-12-07T20:01:00.000Z",
        }),
        userEntry("human-steer-2", "帮我总结一下今天进展", {
          runId: sharedRunId,
          createdAt: "2026-12-07T20:01:02.000Z",
        }),
        assistantEntry("asst-human-answer-2", "今天完成了 3 个 PR。", {
          runId: sharedRunId,
          createdAt: "2026-12-07T20:01:05.000Z",
        }),
      ],
      newArrivalIds: new Set(),
    });
    expect(withoutPreSteerReply.activeItems[0]?.replySummary).toBeNull();
  });
});
