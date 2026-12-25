import "~/index.css";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, RunId } from "@t3tools/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { render } from "../../../test/render";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import {
  ask,
  command,
  live,
  reply,
  running,
  settled,
  steer,
  visibleItems,
  type Item,
} from "./guaguaChatFlow.fixtures";
import { MessagesTimeline } from "./MessagesTimeline";

type Props = ComponentProps<typeof MessagesTimeline>;

function managerChat(viewportWidth: number) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, chatAvatarsEnabled: true });
  const restore = () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    delete document.documentElement.dataset.chatWidth;
  };
  return page.viewport(viewportWidth, 720).then(() => ({ [Symbol.dispose]: restore }));
}

/** The manager column at a given width, with the rail beside it when asked. */
function harness(width: number, rail = false) {
  const listRef = createRef<LegendListRef | null>();
  const ui = (items: readonly Item[], overrides: Partial<Props> = {}) => {
    const latestRun = overrides.latestRun ?? running;
    const isWorking = latestRun?.status === "running";
    return (
      <div
        data-manager-chat=""
        className="relative flex bg-background text-foreground"
        style={{ width, height: 640 }}
      >
        <div data-test-column="" className="relative min-w-0 flex-1">
          <MessagesTimeline
            listRef={listRef}
            turnDiffSummaries={[]}
            runs={[]}
            routeThreadKey="environment-local:manager"
            onOpenThread={() => {}}
            supportsConversationRollback={false}
            onRevertToTurnCount={() => {}}
            isRevertingCheckpoint={false}
            onImageExpand={() => {}}
            activeThreadEnvironmentId={EnvironmentId.make("environment-local")}
            markdownCwd={undefined}
            resolvedTheme="light"
            timestampFormat="locale"
            workspaceRoot={undefined}
            anchorMessageId={null}
            onAnchorReady={() => {}}
            onAnchorSizeChanged={() => {}}
            contentInsetEndAdjustment={0}
            emptyPlaceholderInset={0}
            liveFollowEnabled
            onIsAtEndChange={() => {}}
            managerTasks={[]}
            hideBackgroundRelayTurns
            hideMinimap
            isWorking={isWorking}
            runningRunId={isWorking ? live : null}
            latestRun={latestRun}
            activeTurnStartedAt={isWorking ? running.startedAt : null}
            timelineEntries={deriveTimelineEntriesFromVisibleTurnItems({
              visibleTurnItems: visibleItems(items),
              optimisticMessages: [],
            })}
            {...overrides}
          />
        </div>
        {rail ? <aside data-manager-activity="" className="bg-card" /> : null}
      </div>
    );
  };
  return { listRef, ui };
}

const text = (item: Item, value: string) => ({ ...item, text: value }) as Item;
const box = (element: Element) => element.getBoundingClientRect();
const row = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
const wait = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-timeline-row-kind="thinking"]');
const shown = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
    .filter((element) => element.checkVisibility())
    .sort((a, b) => box(a).top - box(b).top)
    .map((element) => element.dataset.messageId ?? element.dataset.timelineRowKind);

it("holds the place of the next answer between two quick questions, without moving sideways", async () => {
  using _chat = await managerChat(1280);
  const { ui } = harness(1000);
  const q1 = text(ask("q1", 1), "这些不会自动更新吗？");
  const q2 = (state: "committed" | "pending" | "read") =>
    text(steer("q2", 3, state), "是我们今天优化的那几项");
  const a1 = (streaming: boolean) => text(reply("a1", 4, streaming), "会的，合入以后自动生效。");
  const tool = command("t1", 2);
  await using screen = await render(ui([q1, tool]), { locale: "zh" });
  const root = screen.container;
  await vi.waitFor(() => expect(shown(root)).toEqual(["q1", "thinking"]));

  for (const state of ["committed", "pending"] as const) {
    await screen.rerender(ui([q1, tool, q2(state)]));
    await vi.waitFor(() => expect(shown(root)).toEqual(["q1", "thinking", "q2"]));
  }
  const avatar = wait(root)!.querySelector("[data-guagua-avatar]")!;
  await vi.waitFor(() => expect(avatar.checkVisibility()).toBe(true));
  // The list clips its rows, so the avatar has to fit inside its own.
  expect(box(avatar).height).toBe(40);
  expect(box(avatar).top).toBeGreaterThanOrEqual(box(wait(root)!).top);
  expect(box(avatar).bottom).toBeLessThan(box(wait(root)!).bottom);
  const waiting = {
    avatar: box(avatar),
    bubble: box(root.querySelector("[data-manager-thinking]")!),
  };
  const label = root.querySelector("[data-manager-unread]")!;
  expect(label.textContent).toBe("待读");
  const labelStyle = getComputedStyle(label);
  expect([labelStyle.animationDelay, labelStyle.animationFillMode]).toEqual(["0.8s", "both"]);
  expect(box(label).bottom).toBeLessThanOrEqual(box(row(root, "q2")).bottom);
  await vi.waitFor(() =>
    expect(
      getComputedStyle(row(root, "q2").querySelector("[data-user-message-bubble]")!).opacity,
    ).toBe("0.7"),
  );
  await vi.waitFor(() => expect(getComputedStyle(label).opacity).toBe("1"), { timeout: 3000 });
  expect(root.querySelector('[aria-label*="取消"]')).toBeNull();

  await screen.rerender(ui([q1, tool, q2("pending"), a1(true)]));
  await vi.waitFor(() => expect(shown(root)).toEqual(["q1", "a1", "q2"]));
  const landed = row(root, "a1");
  expect(box(landed.querySelector("[data-guagua-avatar]")!).left).toBe(waiting.avatar.left);
  expect(box(landed.querySelector("[data-guagua-avatar]")!).top).toBeCloseTo(waiting.avatar.top, 0);
  expect(box(landed.querySelector("[data-thread-find-text]")!).left).toBe(waiting.bubble.left);

  await screen.rerender(ui([q1, tool, a1(false), q2("read")]));
  await vi.waitFor(() => expect(shown(root)).toEqual(["q1", "a1", "q2", "thinking"]));
  expect(root.querySelector("[data-manager-unread]")).toBeNull();
  await screen.rerender(
    ui([q1, tool, a1(false), q2("read"), text(reply("a2", 6), "对，三项都在里面。")], {
      latestRun: settled("completed"),
    }),
  );
  await vi.waitFor(() => expect(shown(root)).toEqual(["q1", "a1", "q2", "a2"]));
  for (const id of ["a1", "a2"]) {
    expect(row(root, id).querySelector('[aria-label="复制消息"]')).toBeTruthy();
  }
});

it("leaves the reading position alone while steers arrive and are answered", async () => {
  using _chat = await managerChat(1280);
  const { listRef, ui } = harness(1000);
  const old = RunId.make("old");
  const past = Array.from({ length: 40 }, (_, index) =>
    index % 2 ? reply("p" + index, 1, false, old) : ask("p" + index, 1, old),
  );
  const head = [...past, ask("q1", 1), command("t1", 2)];
  await using screen = await render(ui(head));
  const scroller = await vi.waitFor(() => {
    const node = listRef.current!.getScrollableNode()!;
    expect(node.scrollTop).toBeGreaterThan(400);
    return node as HTMLElement;
  });
  scroller.scrollTop = 200;
  await vi.waitFor(() => expect(listRef.current!.getState().isFollowingEnd).toBe(false));
  const anchor = [...scroller.querySelectorAll<HTMLElement>("[data-message-id]")].find(
    (element) => box(element).top > box(scroller).top + 40,
  )!;
  // Newly mounted rows are still replacing their estimated heights.
  let previousTop: number | undefined;
  const top = await vi.waitFor(() => {
    const last = previousTop;
    previousTop = box(anchor).top;
    expect(previousTop).toBe(last);
    return previousTop;
  });
  const tail = [
    [steer("q2", 3, "pending"), steer("q3", 4, "committed")],
    [steer("q2", 3, "pending"), steer("q3", 4, "pending"), reply("a1", 5, true)],
    [reply("a1", 5), steer("q2", 3, "read"), steer("q3", 4, "pending")],
  ];
  for (const items of tail) {
    await screen.rerender(ui([...head, ...items]));
    await vi.waitFor(() =>
      expect(listRef.current!.getState().data.map((entry) => entry.id)).toContain("q3"),
    );
    expect(box(anchor).top).toBe(top);
  }
});

const TABLE = `| 模块 | 负责人 | 状态 | 说明 |
| --- | --- | --- | --- |
| 登录 | 李承泽 | 等待审查 | 已经合入主干，等下一次例行发版后再确认线上表现 |
| 支付 | 王小明 | 开发中 | 接口联调完成，正在补自动化测试和异常场景 |`;

it("keeps short Chinese cells on one line and scrolls the table when the lane is narrower", async () => {
  using _chat = await managerChat(1280);
  const items = [ask("q1", 1), text(reply("a1", 2), TABLE)];
  const lineCount = (cell: Element) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
  };
  for (const width of [900, 330]) {
    await using screen = await render(
      harness(width).ui(items, { latestRun: settled("completed") }),
      { locale: "zh" },
    );
    const table = await vi.waitFor(() => {
      const element = screen.container.querySelector("table");
      expect(element).toBeTruthy();
      return element!;
    });
    for (const line of table.querySelectorAll("tr")) {
      for (const cell of [...line.children].slice(0, 3)) expect(lineCount(cell)).toBe(1);
    }
    const lane = row(screen.container, "a1").closest(".chat-content-lane")!;
    const bubble = table.closest("[data-thread-find-text]")!;
    expect(box(bubble).width).toBeCloseTo(box(lane).width - 8, 0);
    let scroller: Element | null = table;
    while (scroller && getComputedStyle(scroller).overflowX !== "scroll") {
      scroller = scroller.parentElement;
      if (scroller === bubble) scroller = null;
    }
    if (width === 900) {
      expect(box(lane).width).toBe(640);
      expect(box(table).width).toBeLessThanOrEqual(box(bubble).width);
    } else {
      expect(box(table).width).toBeGreaterThan(box(bubble).width);
      expect(scroller!.scrollWidth).toBeGreaterThan(scroller!.clientWidth);
    }
  }
});

it.each([
  [780, "absolute"],
  [864, "absolute"],
  [1119, "absolute"],
  [1120, "static"],
  [1240, "static"],
] as const)("keeps the 640px column beside or under the rail at %ipx", async (width, position) => {
  using _chat = await managerChat(1300);
  const { ui } = harness(width, true);
  await using screen = await render(
    ui([ask("q1", 1), reply("a1", 2)], { latestRun: settled("completed") }),
  );
  const root = screen.container;
  await vi.waitFor(() => expect(row(root, "a1")).toBeTruthy());
  expect(getComputedStyle(root.querySelector("[data-manager-activity]")!).position).toBe(position);
  expect(box(row(root, "a1").closest(".chat-content-lane")!).width).toBe(640);
  await vi.waitFor(() =>
    expect(row(root, "a1").querySelector("[data-guagua-avatar]")!.checkVisibility()).toBe(true),
  );
});

it("follows the chat width setting", async () => {
  using _chat = await managerChat(1300);
  const { ui } = harness(1280);
  await using screen = await render(ui([ask("q1", 1)]));
  const lane = () => box(row(screen.container, "q1").closest(".chat-content-lane")!).width;
  await vi.waitFor(() => expect(lane()).toBe(640));
  document.documentElement.dataset.chatWidth = "wide";
  await vi.waitFor(() => expect(lane()).toBe(1152));
  document.documentElement.dataset.chatWidth = "full";
  await vi.waitFor(() => expect(lane()).toBeGreaterThan(1200));
});

it("reports history loading, failure and gaps without moving the messages", async () => {
  using _chat = await managerChat(1280);
  const { ui } = harness(1000);
  const onLoadEarlier = vi.fn();
  const onLoadGap = vi.fn(async () => {});
  const items = [ask("q1", 1), reply("a1", 2)];
  const controls = (loading: boolean, error: string | null) => ({
    latestRun: settled("completed"),
    historyControls: {
      hasMoreHistory: true,
      loading,
      error,
      onLoadEarlier,
      onLoadGap,
      gaps: [{ seamItemId: "item:a1", ordinal: 2, runId: live }] as never,
    },
  });
  await using screen = await render(ui(items, controls(true, null)), { locale: "zh" });
  const root = screen.container;
  await expect
    .element(screen.getByRole("progressbar", { name: "正在加载更早的消息" }))
    .toBeVisible();
  const top = box(row(root, "q1")).top;
  await screen.rerender(ui(items, controls(false, "raw provider text")));
  await expect.element(screen.getByText("更早的消息没加载出来")).toBeVisible();
  expect(root.textContent).not.toContain("raw provider text");
  expect(box(row(root, "q1")).top).toBe(top);
  await screen.getByRole("button", { name: "重试" }).click();
  expect(onLoadEarlier).toHaveBeenCalled();
});

it("says which message was left unfinished", async () => {
  using _chat = await managerChat(1280);
  const { ui } = harness(1000);
  await using screen = await render(
    ui([ask("q1", 1), text(reply("a1", 2), "先看一下")], { latestRun: settled("interrupted") }),
    { locale: "zh" },
  );
  await expect.element(screen.getByText("这条没答完")).toBeVisible();
  expect(shown(screen.container)).toEqual(["q1", "a1", "manager-unfinished"]);
  expect(screen.container.textContent).toContain("已停止");
});

it("moves an unread image message as one piece and crops a long screenshot", async () => {
  using _chat = await managerChat(1280);
  const canvas = document.createElement("canvas");
  canvas.width = 300;
  canvas.height = 2400;
  canvas.getContext("2d")!.fillRect(0, 0, 300, 2400);
  const image = {
    type: "image" as const,
    id: "shot",
    name: "long.png",
    mimeType: "image/png",
    sizeBytes: 10,
    previewUrl: canvas.toDataURL(),
  };
  const { ui } = harness(1000);
  const entries = (items: Item[]) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: visibleItems(items),
      optimisticMessages: [],
    }).map((entry) =>
      entry.kind === "message" && entry.message.id === "q2"
        ? { ...entry, message: { ...entry.message, attachments: [image as never] } }
        : entry,
    );
  const head = [ask("q1", 1), command("t1", 2), steer("q2", 3, "pending")];
  await using screen = await render(ui([], { timelineEntries: entries(head) }), { locale: "zh" });
  const root = screen.container;
  await vi.waitFor(() => expect(shown(root)).toEqual(["q1", "thinking", "q2"]));
  await expect.element(screen.getByText("长图")).toBeVisible();
  const img = root.querySelector<HTMLImageElement>('img[alt="long.png"]')!;
  expect([box(img).width, box(img).height]).toEqual([180, 320]);
  expect(getComputedStyle(img).objectPosition).toBe("50% 0%");
  const src = img.src;
  await screen.rerender(ui([], { timelineEntries: entries([...head, reply("a1", 4, true)]) }));
  await vi.waitFor(() => expect(shown(root)).toEqual(["q1", "a1", "q2"]));
  expect(root.querySelector<HTMLImageElement>('img[alt="long.png"]')!.src).toBe(src);
});
