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
