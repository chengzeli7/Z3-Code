import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import appCss from "../../index.css?inline";
import { render } from "../../../test/render";
import type { BackgroundRelayHandledReason } from "../../backgroundRelayStore";
import {
  ACTIVE_RELAY_RENDER_LIMIT,
  ARCHIVE_RELAY_RENDER_LIMIT,
  BackgroundRelayRail,
} from "./BackgroundRelayRail";
import type {
  BackgroundRelayArchivedItem,
  BackgroundRelayFeedCounts,
  BackgroundRelayFeedItem,
} from "./backgroundRelay.logic";

const ENV_ID = EnvironmentId.make("env-rail-test");
const CHILD_THREAD_ID = ThreadId.make("thread-pr-1976");

function makeActiveItems(): ReadonlyArray<BackgroundRelayFeedItem> {
  return [
    {
      id: MessageId.make("bg-feishu-1"),
      runId: RunId.make("run-feishu"),
      createdAt: "2026-12-07T08:55:00.000Z",
      queued: false,
      attribution: "t3code",
      inferredTitle: "李欣然私聊 · 提测进度",
      tagKind: "feishu",
      tab: "feishu",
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
      stackedHistory: [],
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
      tab: "action",
      summary: "撞了 4 个文件，预检完毕，待拍板授权解冲突。",
      fullText: "撞了 4 个文件，预检完毕，待拍板授权解冲突。\n重叠文件：A.kt, B.kt",
      replySummary: null,
      replyFullText: null,
      replyStreaming: false,
      feishuDraft: null,
      pendingAction: { kind: "resolve-conflict" },
      stackedHistory: [],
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
      tab: "subthread",
      summary: "shard 4 mock 已修并推 c6d836513b，远端 CI 重跑中。",
      fullText: "shard 4 mock 已修并推 c6d836513b，远端 CI 重跑中。\n详情：spotless + 单测全过。",
      replySummary: "总管已更新台账，出终态再提醒你。",
      replyFullText: "总管已更新台账，出终态再提醒你。",
      replyStreaming: false,
      feishuDraft: null,
      pendingAction: null,
      stackedHistory: [
        {
          id: MessageId.make("bg-sub-old-2"),
          createdAt: "2026-12-07T08:30:00.000Z",
          summary: "已复现 shard 4 mock 失败，正在修复。",
        },
        {
          id: MessageId.make("bg-sub-old-1"),
          createdAt: "2026-12-07T08:20:00.000Z",
          summary: "开始排查 PR #1976 CI 红灯。",
        },
      ],
      isNew: false,
    },
  ];
}

function makeArchivedItems(): ReadonlyArray<BackgroundRelayArchivedItem> {
  return [
    {
      id: MessageId.make("arch-dismissed"),
      createdAt: "2026-12-07T08:15:00.000Z",
      attribution: "agent",
      inferredTitle: "PR #1955",
      tagKind: "subthread",
      tab: "subthread",
      summary: "PR #1955 CI 已全绿。",
      reason: "dismissed",
      restorable: true,
    },
    {
      id: MessageId.make("arch-handoff"),
      createdAt: "2026-12-07T08:00:00.000Z",
      attribution: "t3code",
      inferredTitle: "系统内部 · 换脑交接",
      tagKind: "radar",
      tab: "subthread",
      summary: "上一班主线换脑交接摘要。",
      reason: "system-handoff",
      restorable: false,
    },
  ];
}

function countItems(items: ReadonlyArray<BackgroundRelayFeedItem>): BackgroundRelayFeedCounts {
  return {
    all: items.length,
    action: items.filter((item) => item.tab === "action").length,
    feishu: items.filter((item) => item.tab === "feishu").length,
    subthread: items.filter((item) => item.tab === "subthread").length,
  };
}

describe("BackgroundRelayRail", () => {
  it("supports 4 mutually exclusive tabs, Feishu confirm, dismiss, clear read, stacked history, and archive undo", async () => {
    const onExecuteAction = vi.fn<
      (
        _messageId: MessageId,
        _instruction: string,
        _reason: Extract<BackgroundRelayHandledReason, "feishu-sent" | "action-sent">,
      ) => Promise<boolean>
    >(async () => true);
    const onOpenThread = vi.fn();
    const onDismissItem = vi.fn();
    const onClearReadSubthreads = vi.fn();
    const onRestoreArchived = vi.fn();
    const activeItems = makeActiveItems();
    const archivedItems = makeArchivedItems();

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        activeItems={activeItems}
        archivedItems={archivedItems}
        counts={countItems(activeItems)}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canExecuteAction
        onToggleCollapsed={vi.fn()}
        onClearNewArrivals={vi.fn()}
        onDismissItem={onDismissItem}
        onClearReadSubthreads={onClearReadSubthreads}
        onRestoreArchived={onRestoreArchived}
        onOpenThread={onOpenThread}
        onExecuteAction={onExecuteAction}
      />,
    );

    // Header count pill reflects active count and warning state when action > 0.
    const countPill = screen.container.querySelector<HTMLElement>(
      "[data-background-relay-count-pill]",
    );
    expect(countPill?.textContent).toBe("3");
    expect(countPill?.dataset.hasAction).toBe("true");

    // 4 mutually exclusive tabs: All (3), Needs decision (1), Feishu (1), Subthreads (1).
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(3);
    await userEvent.click(screen.getByRole("tab", { name: /^Needs decision/ }));
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(1);
    await userEvent.click(screen.getByRole("tab", { name: /^Feishu/ }));
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(1);
    await userEvent.click(screen.getByRole("tab", { name: /^Subthreads/ }));
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(1);
    await userEvent.click(screen.getByRole("tab", { name: /^All/ }));
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(3);

    // Clear read dispatches ONLY active subthread IDs (never touches action or feishu).
    const clearReadButton = screen.container.querySelector<HTMLButtonElement>(
      "[data-background-relay-clear-read]",
    );
    expect(clearReadButton?.disabled).toBe(false);
    await userEvent.click(clearReadButton!);
    expect(onClearReadSubthreads).toHaveBeenCalledWith([MessageId.make("bg-sub-1")]);

    // Single-item ✓ dismiss triggers onDismissItem.
    const dismissButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-background-relay-dismiss="bg-conflict-1"]',
    );
    expect(dismissButton).not.toBeNull();
    await userEvent.click(dismissButton!);
    expect(onDismissItem).toHaveBeenCalledWith(MessageId.make("bg-conflict-1"));

    // Collapsible same-source stacked history expands on click.
    const stackToggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-background-relay-stack-toggle="bg-sub-1"]',
    );
    expect(stackToggle?.textContent).toContain("2");
    await userEvent.click(stackToggle!);
    expect(screen.container.textContent).toContain("已复现 shard 4 mock 失败");

    // Switch Feishu draft tone from Steady to Short and confirm two-step send.
    const textarea = screen.getByRole("textbox", { name: "Feishu reply draft" });
    await expect.element(textarea).toHaveValue("还没正式提测，跑完真机就同步你。");
    await userEvent.click(screen.getByRole("button", { name: "Short" }));
    await expect.element(textarea).toHaveValue("还没哈，跑完真机就提测～");

    await userEvent.click(screen.getByRole("button", { name: "Send to Feishu" }));
    expect(onExecuteAction).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Send to 李欣然?" }));
    expect(onExecuteAction).toHaveBeenCalledTimes(1);
    expect(onExecuteAction.mock.calls[0]?.[0]).toBe(MessageId.make("bg-feishu-1"));
    expect(onExecuteAction.mock.calls[0]?.[1]).toContain("还没哈，跑完真机就提测～");
    expect(onExecuteAction.mock.calls[0]?.[2]).toBe("feishu-sent");

    // Bottom archive starts collapsed, expands on click, and Undo restores restorable items only.
    expect(screen.container.querySelector("[data-background-relay-archive-list]")).toBeNull();
    const archiveToggle = screen.container.querySelector<HTMLButtonElement>(
      "[data-background-relay-archive-toggle]",
    );
    await userEvent.click(archiveToggle!);
    expect(screen.container.querySelectorAll("[data-background-relay-archive-item]")).toHaveLength(
      2,
    );
    const undoButtons = screen.container.querySelectorAll<HTMLButtonElement>(
      "[data-background-relay-restore]",
    );
    expect(undoButtons).toHaveLength(1);
    await userEvent.click(undoButtons[0]!);
    expect(onRestoreArchived).toHaveBeenCalledWith(MessageId.make("arch-dismissed"));

    // Open thread jumps to sender thread.
    const openThreadBtn = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("Open thread"));
    expect(openThreadBtn).toBeDefined();
    await userEvent.click(openThreadBtn!);
    expect(onOpenThread).toHaveBeenCalledWith(CHILD_THREAD_ID, ENV_ID);
  });

  it("caps initial active and archived renders and loads more on demand", async () => {
    const manyActive: BackgroundRelayFeedItem[] = Array.from(
      { length: ACTIVE_RELAY_RENDER_LIMIT + 4 },
      (_, index) => ({
        id: MessageId.make(`active-${index}`),
        runId: null,
        createdAt: "2026-12-07T08:42:00.000Z",
        queued: false,
        attribution: "agent",
        inferredTitle: `PR #${2000 + index}`,
        tagKind: "subthread",
        tab: "subthread",
        summary: `子线程更新 ${index}`,
        fullText: `子线程更新 ${index}`,
        replySummary: null,
        replyFullText: null,
        replyStreaming: false,
        feishuDraft: null,
        pendingAction: null,
        stackedHistory: [],
        isNew: false,
      }),
    );
    const manyArchived: BackgroundRelayArchivedItem[] = Array.from(
      { length: ARCHIVE_RELAY_RENDER_LIMIT + 3 },
      (_, index) => ({
        id: MessageId.make(`arch-${index}`),
        createdAt: "2026-12-07T08:00:00.000Z",
        attribution: "agent",
        inferredTitle: `PR #${1800 + index}`,
        tagKind: "subthread",
        tab: "subthread",
        summary: `归档项 ${index}`,
        reason: "cleared-read",
        restorable: true,
      }),
    );

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        activeItems={manyActive}
        archivedItems={manyArchived}
        counts={countItems(manyActive)}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canExecuteAction
        onToggleCollapsed={vi.fn()}
        onClearNewArrivals={vi.fn()}
        onDismissItem={vi.fn()}
        onClearReadSubthreads={vi.fn()}
        onRestoreArchived={vi.fn()}
        onOpenThread={vi.fn()}
        onExecuteAction={vi.fn(async () => true)}
      />,
    );

    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(
      ACTIVE_RELAY_RENDER_LIMIT,
    );
    const loadMoreActive = screen.container.querySelector<HTMLButtonElement>(
      '[data-background-relay-load-more="active"]',
    );
    expect(loadMoreActive?.textContent).toContain("4");
    await userEvent.click(loadMoreActive!);
    expect(screen.container.querySelectorAll("[data-background-relay-item]")).toHaveLength(
      ACTIVE_RELAY_RENDER_LIMIT + 4,
    );

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>("[data-background-relay-archive-toggle]")!,
    );
    expect(screen.container.querySelectorAll("[data-background-relay-archive-item]")).toHaveLength(
      ARCHIVE_RELAY_RENDER_LIMIT,
    );
    const loadMoreArchive = screen.container.querySelector<HTMLButtonElement>(
      '[data-background-relay-load-more="archive"]',
    );
    expect(loadMoreArchive?.textContent).toContain("3");
    await userEvent.click(loadMoreArchive!);
    expect(screen.container.querySelectorAll("[data-background-relay-archive-item]")).toHaveLength(
      ARCHIVE_RELAY_RENDER_LIMIT + 3,
    );
  });

  it("sizes naturally to content in inline and popover modes with min/max height bounds", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());

    const singleItem = [makeActiveItems()[2]!];
    const archivedItems = makeArchivedItems();

    // 1) Inline mode with 1 item inside an 800px maxHeight right-gutter stack wraps tightly (no dark empty void).
    await using shortInline = await render(
      <div className="flex w-84 flex-col gap-2.5" style={{ maxHeight: 800 }}>
        <BackgroundRelayRail
          environmentId={ENV_ID}
          activeItems={singleItem}
          archivedItems={[]}
          counts={countItems(singleItem)}
          timestampFormat="24-hour"
          mode="inline"
          collapsed={false}
          canExecuteAction
          onToggleCollapsed={vi.fn()}
          onClearNewArrivals={vi.fn()}
          onDismissItem={vi.fn()}
          onClearReadSubthreads={vi.fn()}
          onRestoreArchived={vi.fn()}
          onOpenThread={vi.fn()}
          onExecuteAction={vi.fn(async () => true)}
        />
      </div>,
    );
    const shortCard = shortInline.container.querySelector<HTMLElement>(
      "[data-background-relay-rail]",
    )!;
    const shortHeight = shortCard.getBoundingClientRect().height;
    expect(shortHeight).toBeGreaterThan(140);
    expect(shortHeight).toBeLessThan(360);

    // 2) Inline mode with many items respects a constrained 420px maxHeight parent and scrolls internally without clipping archive bar.
    const manyItems: BackgroundRelayFeedItem[] = Array.from({ length: 18 }, (_, index) => ({
      ...singleItem[0]!,
      id: MessageId.make(`tall-${index}`),
      stackedHistory: [],
      summary: `第 ${index + 1} 条后台子线程播报摘要内容`,
    }));
    await using tallInline = await render(
      <div className="flex w-84 flex-col gap-2.5" style={{ maxHeight: 420 }}>
        <BackgroundRelayRail
          environmentId={ENV_ID}
          activeItems={manyItems}
          archivedItems={archivedItems}
          counts={countItems(manyItems)}
          timestampFormat="24-hour"
          mode="inline"
          collapsed={false}
          canExecuteAction
          onToggleCollapsed={vi.fn()}
          onClearNewArrivals={vi.fn()}
          onDismissItem={vi.fn()}
          onClearReadSubthreads={vi.fn()}
          onRestoreArchived={vi.fn()}
          onOpenThread={vi.fn()}
          onExecuteAction={vi.fn(async () => true)}
        />
      </div>,
    );
    const tallCard = tallInline.container.querySelector<HTMLElement>(
      "[data-background-relay-rail]",
    )!;
    const scrollArea = tallInline.container.querySelector<HTMLElement>(
      "[data-background-relay-scroll]",
    )!;
    const archiveBar = tallInline.container.querySelector<HTMLElement>(
      "[data-background-relay-archive]",
    )!;
    expect(tallCard.getBoundingClientRect().height).toBeLessThanOrEqual(421);
    expect(scrollArea.scrollHeight).toBeGreaterThan(scrollArea.clientHeight);
    expect(archiveBar.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      tallCard.getBoundingClientRect().bottom + 1,
    );

    // 3) Inline mode inside a tall 900px parent still obeys its 38rem (~608px) cap.
    await using cappedInline = await render(
      <div className="flex w-84 flex-col gap-2.5" style={{ maxHeight: 900 }}>
        <BackgroundRelayRail
          environmentId={ENV_ID}
          activeItems={manyItems}
          archivedItems={archivedItems}
          counts={countItems(manyItems)}
          timestampFormat="24-hour"
          mode="inline"
          collapsed={false}
          canExecuteAction
          onToggleCollapsed={vi.fn()}
          onClearNewArrivals={vi.fn()}
          onDismissItem={vi.fn()}
          onClearReadSubthreads={vi.fn()}
          onRestoreArchived={vi.fn()}
          onOpenThread={vi.fn()}
          onExecuteAction={vi.fn(async () => true)}
        />
      </div>,
    );
    const cappedCard = cappedInline.container.querySelector<HTMLElement>(
      "[data-background-relay-rail]",
    )!;
    expect(cappedCard.getBoundingClientRect().height).toBeLessThanOrEqual(610);

    // 4) Popover mode enforces sensible min-height on empty state and wraps without over-expanding.
    await using emptyPopover = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        activeItems={[]}
        archivedItems={[]}
        counts={{ all: 0, action: 0, feishu: 0, subthread: 0 }}
        timestampFormat="24-hour"
        mode="popover"
        collapsed={false}
        canExecuteAction
        onToggleCollapsed={vi.fn()}
        onClosePopover={vi.fn()}
        onClearNewArrivals={vi.fn()}
        onDismissItem={vi.fn()}
        onClearReadSubthreads={vi.fn()}
        onRestoreArchived={vi.fn()}
        onOpenThread={vi.fn()}
        onExecuteAction={vi.fn(async () => true)}
      />,
    );
    const popoverCard = emptyPopover.container.querySelector<HTMLElement>(
      "[data-background-relay-rail]",
    )!;
    const popoverHeight = popoverCard.getBoundingClientRect().height;
    expect(popoverHeight).toBeGreaterThanOrEqual(160);
    expect(popoverHeight).toBeLessThan(300);
  });
});
