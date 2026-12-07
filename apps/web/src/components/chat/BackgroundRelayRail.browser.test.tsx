import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { BackgroundRelayRail } from "./BackgroundRelayRail";
import type { BackgroundRelayFeedItem } from "./backgroundRelay.logic";

const ENV_ID = EnvironmentId.make("env-rail-test");
const CHILD_THREAD_ID = ThreadId.make("thread-pr-1976");

function makeFeedItems(): ReadonlyArray<BackgroundRelayFeedItem> {
  return [
    {
      id: MessageId.make("bg-feishu-1"),
      runId: RunId.make("run-feishu"),
      createdAt: "2026-12-07T08:55:00.000Z",
      queued: false,
      attribution: "t3code",
      inferredTitle: "李欣然私聊 · 提测进度",
      tagKind: "feishu",
      category: "action",
      summary: "追问生图档位 V2 提测情况。",
      fullText: "追问生图档位 V2 提测情况。\n稳妥版：还没正式提测。\n简短版：还没哈～",
      replySummary: null,
      replyFullText: null,
      replyStreaming: false,
      feishuDraft: {
        targetLabel: "李欣然",
        steady: "还没正式提测，跑完真机就同步你。",
        short: "还没哈，跑完真机就提测～",
      },
      pendingAction: null,
      isNew: true,
    },
    {
      id: MessageId.make("bg-conflict-1"),
      runId: RunId.make("run-conflict"),
      createdAt: "2026-12-07T08:50:00.000Z",
      queued: false,
      attribution: "agent",
      senderThreadId: CHILD_THREAD_ID,
      inferredTitle: "PR #1969 · 冲突预检",
      tagKind: "action",
      category: "action",
      summary: "撞了 4 个文件，预检完毕，待拍板授权解冲突。",
      fullText: "撞了 4 个文件，预检完毕，待拍板授权解冲突。\n重叠文件：A.kt, B.kt",
      replySummary: null,
      replyFullText: null,
      replyStreaming: false,
      feishuDraft: null,
      pendingAction: { kind: "resolve-conflict" },
      isNew: false,
    },
    {
      id: MessageId.make("bg-sub-1"),
      runId: RunId.make("run-sub"),
      createdAt: "2026-12-07T08:42:00.000Z",
      queued: false,
      attribution: "agent",
      senderThreadId: CHILD_THREAD_ID,
      inferredTitle: "PR #1976 · APP-17827",
      tagKind: "subthread",
      category: "relay",
      summary: "shard 4 mock 已修并推 c6d836513b，远端 CI 重跑中。",
      fullText: "shard 4 mock 已修并推 c6d836513b，远端 CI 重跑中。\n详情：spotless + 单测全过。",
      replySummary: "总管已更新台账，出终态再提醒你。",
      replyFullText: "总管已更新台账，出终态再提醒你。",
      replyStreaming: false,
      feishuDraft: null,
      pendingAction: null,
      isNew: false,
    },
  ];
}

describe("BackgroundRelayRail", () => {
  it("filters tabs, toggles Feishu draft tones, and requires two-step confirm before dispatching", async () => {
    const onExecuteAction = vi.fn<
      (_messageId: MessageId, _instruction: string) => Promise<boolean>
    >(async () => true);
    const onOpenThread = vi.fn();
    const items = makeFeedItems();

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        items={items}
        completedIds={new Set()}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canExecuteAction
        onToggleCollapsed={vi.fn()}
        onClearNewArrivals={vi.fn()}
        onOpenThread={onOpenThread}
        onExecuteAction={onExecuteAction}
      />,
    );

    // Filter tabs switch cleanly between All, Needs decision, and Subthreads.
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(3);
    await userEvent.click(screen.getByRole("tab", { name: /^Subthreads/ }));
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(1);
    await userEvent.click(screen.getByRole("tab", { name: /^All/ }));
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(3);

    // Switch Feishu draft tone from Steady to Short and edit text.
    const textarea = screen.getByRole("textbox", { name: "Feishu reply draft" });
    await expect.element(textarea).toHaveValue("还没正式提测，跑完真机就同步你。");
    await userEvent.click(screen.getByRole("button", { name: "Short" }));
    await expect.element(textarea).toHaveValue("还没哈，跑完真机就提测～");

    // Two-step confirmation: first click arms without dispatching; second click dispatches.
    const sendButton = screen.getByRole("button", { name: "Send to Feishu" });
    await userEvent.click(sendButton);
    expect(onExecuteAction).not.toHaveBeenCalled();
    const confirmButton = screen.getByRole("button", { name: "Send to 李欣然?" });
    await expect.element(confirmButton).toBeVisible();
    await userEvent.click(confirmButton);
    expect(onExecuteAction).toHaveBeenCalledTimes(1);
    expect(onExecuteAction.mock.calls[0]?.[0]).toBe(MessageId.make("bg-feishu-1"));
    expect(onExecuteAction.mock.calls[0]?.[1]).toContain("还没哈，跑完真机就提测～");

    // Open thread jumps to sender thread.
    const openButtons = screen.container.querySelectorAll<HTMLButtonElement>("button");
    const openThreadBtn = Array.from(openButtons).find((btn) =>
      btn.textContent?.includes("Open thread"),
    );
    expect(openThreadBtn).toBeDefined();
    await userEvent.click(openThreadBtn!);
    expect(onOpenThread).toHaveBeenCalledWith(CHILD_THREAD_ID, ENV_ID);
  });
});
