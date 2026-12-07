import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../../session-logic";
import {
  buildFeishuDirectSendInstruction,
  buildPendingDecisionInstruction,
  clearBackgroundRelayNewArrivals,
  createInitialBackgroundRelayVisitState,
  deriveBackgroundRelayFeed,
  parseFeishuDraftSuggestion,
  reconcileBackgroundRelayVisitState,
} from "./backgroundRelay.logic";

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

  it("derives newest-first feed with feishu, pending decision, subthread, and manager replies", () => {
    const subRunId = RunId.make("run-sub-1");
    const conflictRunId = RunId.make("run-conflict-1");
    const feishuRunId = RunId.make("run-feishu-1");

    const entries: TimelineEntry[] = [
      userEntry("human-1", "聊点正事"),
      assistantEntry("asst-human-1", "好的"),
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
        "bg-feishu",
        "飞书雷达同步：李欣然私聊追问提测进度\n稳妥版：还没正式提测，跑完真机就推。\n简短版：还没哈，跑完真机就提测～",
        {
          createdBy: "agent",
          creationSource: "server",
          runId: feishuRunId,
          createdAt: "2026-12-07T10:03:00.000Z",
        },
      ),
    ];

    const feed = deriveBackgroundRelayFeed({
      timelineEntries: entries,
      newArrivalIds: new Set([MessageId.make("bg-feishu")]),
    });

    expect(feed.map((item) => [item.id, item.tagKind, item.category, item.isNew])).toEqual([
      [MessageId.make("bg-feishu"), "feishu", "action", true],
      [MessageId.make("bg-conflict"), "action", "action", false],
      [MessageId.make("bg-sub"), "subthread", "relay", false],
    ]);
    expect(feed[0]?.feishuDraft).toEqual({
      targetLabel: null,
      steady: "还没正式提测，跑完真机就推。",
      short: "还没哈，跑完真机就提测～",
    });
    expect(feed[1]?.pendingAction).toEqual({ kind: "resolve-conflict" });
    expect(feed[2]?.replySummary).toBe("总管已更新台账，出终态再提醒你。");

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
});
