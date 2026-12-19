import { MessageId } from "@t3tools/contracts";
import { it, expect, beforeEach } from "vite-plus/test";
import { useUnreadStore, dockUnreadCount, type ManagerTask } from "./unreadStore";

const threadKey = "one:manager";
const result: ManagerTask = {
  id: "run:decision",
  threadKey,
  title: "Result",
  messageId: MessageId.make("answer"),
  active: false,
  unread: true,
  at: 2,
};
const card: ManagerTask = {
  id: result.id,
  threadKey,
  title: "Review",
  card: "pr",
  active: false,
  unread: true,
  at: 1,
};
const count = () => dockUnreadCount(useUnreadStore.getState().tasks, (key) => key === threadKey);
beforeEach(() => {
  useUnreadStore.setState({ tasks: [] });
});

it("merges result and decision in either order without reopening a read or dismissed result", () => {
  for (const entries of [
    [card, result],
    [result, card],
  ]) {
    useUnreadStore.setState({ tasks: [] });
    const state = useUnreadStore.getState();
    state.observe(entries);
    expect(count()).toBe(1);
    expect(useUnreadStore.getState().tasks[0]).toMatchObject({ card: "pr", messageId: "answer" });
    state.read(threadKey, card.id);
    state.archive(threadKey, card.id);
    state.observe([{ ...result, title: "Revised" }, card]);
    expect(count()).toBe(0);
    expect(useUnreadStore.getState().tasks[0]).toMatchObject({ card: "pr", archived: true });
    state.observe([], { threadKey, source: "cards" });
    expect(useUnreadStore.getState().tasks[0]?.card).toBeUndefined();
  }
});

it("promotes active work once and isolates scopes, cancellation, muting and paging", () => {
  const state = useUnreadStore.getState();
  const active = { ...result, at: 1, active: true, unread: false };
  state.observe([active, { ...active, id: "cancelled" }, { ...result, threadKey: "two:manager" }]);
  expect(count()).toBe(0);
  state.observe([result], { threadKey, source: "messages" });
  expect(count()).toBe(1);
  state.observe([], { threadKey, source: "messages" });
  expect(count()).toBe(1);
  expect(useUnreadStore.getState().tasks).toHaveLength(2);
  expect(dockUnreadCount(useUnreadStore.getState().tasks, () => false)).toBe(0);
});

it("clears archived unread results from the Dock, including legacy archived snapshots", () => {
  const state = useUnreadStore.getState();
  state.observe([result, { ...result, id: "other" }]);
  expect(count()).toBe(2);
  state.archive(threadKey, result.id);
  expect(count()).toBe(1);
  expect(useUnreadStore.getState().tasks[0]).toMatchObject({ archived: true, unread: false });
  expect(dockUnreadCount([{ ...result, archived: true }], () => true)).toBe(0);
});

it("restores dismissed active work on completion even when the message id stays the same", () => {
  const state = useUnreadStore.getState();
  const active = { ...result, active: true, unread: false, at: 1 };
  state.observe([active]);
  state.archive(threadKey, active.id);
  state.observe([active]);
  expect(useUnreadStore.getState().tasks[0]?.archived).toBe(true);
  state.observe([result]);
  expect(useUnreadStore.getState().tasks[0]?.archived).toBeUndefined();
  expect(count()).toBe(1);
});

it("counts a new answer to a read decision once per message and honors muted updates", () => {
  const state = useUnreadStore.getState();
  state.observe([card]);
  state.read(threadKey, card.id);
  state.observe([result, card]);
  expect(count()).toBe(1);
  state.read(threadKey, result.id);
  state.observe([result]);
  expect(count()).toBe(0);
  state.archive(threadKey, result.id);
  const updated = { ...result, messageId: MessageId.make("updated"), at: 3 };
  state.observe([updated, result]);
  expect(useUnreadStore.getState().tasks[0]?.archived).toBeUndefined();
  expect(count()).toBe(1);
  state.observe([{ ...result, messageId: MessageId.make("muted"), at: 4, unread: false }]);
  expect(count()).toBe(0);
});
