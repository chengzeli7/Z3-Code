import { MessageId } from "@t3tools/contracts";
import { it, expect, vi } from "vite-plus/test";
import { act, render, fakeTimers, stubGlobal } from "../../../test/render";
import { dockUnreadCount, useUnreadStore } from "../../unreadStore";
import { ManagerTaskPills } from "./ManagerTaskPills";
import { UnreadEnd } from "./UnreadEnd";
import "~/index.css";

const threadKey = "env:manager";
const task = (id: string) => ({
  id,
  threadKey,
  title: "Task " + id,
  messageId: MessageId.make(id),
  at: Number(id),
  active: false,
  unread: true,
});
it("renders one row of five and an overflow, keeps read results, and archives explicitly", async () => {
  useUnreadStore.setState({ tasks: [] });
  const open = vi.fn();
  await using _screen = await render(
    <div style={{ width: 720 }}>
      <ManagerTaskPills threadKey={threadKey} onOpen={open} />
    </div>,
  );
  const row = () => document.querySelector("[data-manager-tasks]");
  expect(row()).toBeNull();
  const tasks = Array.from({ length: 7 }, (_, index) => task(String(index)));
  await act(async () => useUnreadStore.getState().observe(tasks));
  expect(row()?.querySelectorAll("[data-task-id]")).toHaveLength(5);
  expect(row()?.textContent).toContain("+2");
  expect(row()?.getBoundingClientRect().height).toBeLessThanOrEqual(36);
  await act(async () =>
    row()?.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]')?.click(),
  );
  await vi.waitFor(() => expect(document.querySelector('[data-task-id="0"]')).not.toBeNull());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[data-task-id="0"] button')?.click(),
  );
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ messageId: "0" }));
  const pill = () => document.querySelector('[data-task-id="6"]');
  await act(async () => pill()?.querySelector("button")?.click());
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ messageId: "6" }));
  await act(async () => useUnreadStore.getState().read(threadKey, "6"));
  expect(pill()).not.toBeNull();
  expect(pill()?.querySelector("[data-task-unread]")).toBeNull();
  await act(async () => pill()?.querySelectorAll("button")[1]?.click());
  expect(pill()).toBeNull();
  await act(async () => useUnreadStore.getState().observe(tasks));
  expect(row()?.textContent).toContain("+1");
  expect(pill()).toBeNull();
  await act(async () => {
    useUnreadStore.setState({ tasks: [] });
  });
  expect(row()).toBeNull();
});

it("decrements four independent unread ends, preserving the pending decision", async () => {
  const tasks = [
    task("1"),
    task("2"),
    task("3"),
    {
      id: "card",
      threadKey,
      title: "Decision",
      at: 4,
      card: "feishu" as const,
      unread: true,
      active: false,
    },
  ];
  useUnreadStore.setState({ tasks });
  using _timers = fakeTimers();
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const ends = new Map<string, (visible: boolean) => void>();
  using _observer = stubGlobal(
    "IntersectionObserver",
    class {
      constructor(readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        ends.set(target.getAttribute("data-unread-end")!, (visible) =>
          this.callback(
            [
              {
                target,
                isIntersecting: visible,
                intersectionRatio: Number(visible),
              } as IntersectionObserverEntry,
            ],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      takeRecords() {
        return [];
      }
      disconnect() {}
    },
  );
  await using _screen = await render(
    <>
      {["1", "2", "3"].map((id) => (
        <UnreadEnd key={id} threadKey={threadKey} messageId={id} />
      ))}
      <UnreadEnd threadKey={threadKey} cardId="card" />
    </>,
  );
  const count = () => dockUnreadCount(useUnreadStore.getState().tasks, () => true);
  vi.advanceTimersByTime(2000);
  expect(count()).toBe(4);
  expect(ends.size).toBe(4);
  ends.get("1")!(true);
  vi.advanceTimersByTime(799);
  ends.get("1")!(false);
  vi.advanceTimersByTime(800);
  expect(count()).toBe(4);
  for (const [index, id] of ["2", "1", "3", "card"].entries()) {
    ends.get(id)!(true);
    vi.advanceTimersByTime(799);
    expect(count()).toBe(4 - index);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(count()).toBe(3 - index);
  }
  expect(useUnreadStore.getState().tasks.at(-1)).toMatchObject({ card: "feishu", unread: false });
  useUnreadStore.setState({ tasks: [] });
});

it("waits for a long reply's actual end above the composer and persists the read", async () => {
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  useUnreadStore.setState({ tasks: [task("1"), task("2")] });
  await using screen = await render(
    <div className="messages-timeline-scroll" style={{ height: 100, overflowY: "scroll" }}>
      <div style={{ height: 240 }}>Long reply</div>
      <UnreadEnd threadKey={threadKey} messageId="2" bottomInset={48} />
      <div style={{ height: 60 }}>Next reply</div>
      <UnreadEnd threadKey={threadKey} messageId="1" bottomInset={48} />
      <div style={{ height: 48 }} />
    </div>,
  );
  const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
  viewport.scrollTop = 210;
  const end = screen.container.querySelector('[data-unread-end="1"]')!;
  expect(end.getBoundingClientRect().top).toBeGreaterThan(
    viewport.getBoundingClientRect().bottom - 48,
  );
  // Both ends intersect the viewport, but only the first clears the composer.
  await vi.waitFor(() => expect(useUnreadStore.getState().tasks[1]?.unread).toBe(false), {
    timeout: 2500,
  });
  expect(useUnreadStore.getState().tasks[0]?.unread).toBe(true);
  viewport.scrollTop = viewport.scrollHeight;
  await vi.waitFor(() => expect(useUnreadStore.getState().tasks[0]?.unread).toBe(false), {
    timeout: 2500,
  });
  expect(window.localStorage.getItem("t3code:manager-unread:v1")).toContain('"unread":false');
  useUnreadStore.setState({ tasks: [] });
});

it("shows a fresh unread dot for a completed dismissed task and a read decision's answer", async () => {
  const state = useUnreadStore.getState();
  const active = { ...task("1"), active: true, unread: false };
  const decision = {
    threadKey,
    id: "2",
    title: "Decision",
    at: 2,
    card: "pr" as const,
    active: false,
    unread: true,
  };
  useUnreadStore.setState({ tasks: [active, decision] });
  state.read(threadKey, decision.id);
  try {
    await using screen = await render(<ManagerTaskPills threadKey={threadKey} onOpen={vi.fn()} />);
    const dots = () => screen.container.querySelectorAll("[data-task-unread]");
    const dismiss = screen.container.querySelectorAll<HTMLButtonElement>(
      '[data-task-id="1"] button',
    )[1]!;
    await act(async () => dismiss.click());
    expect(screen.container.querySelector('[data-task-id="1"]')).toBeNull();
    expect(dots()).toHaveLength(0);
    await act(async () => state.observe([task("1"), task("2")]));
    expect(dots()).toHaveLength(2);
    expect(dockUnreadCount(useUnreadStore.getState().tasks, () => true)).toBe(2);
  } finally {
    useUnreadStore.setState({ tasks: [] });
  }
});
