import type { MessageId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resolveStorage } from "./lib/storage";

export interface ManagerTask {
  readonly id: string;
  readonly threadKey: string;
  readonly title: string;
  readonly at: number;
  readonly runId?: string;
  readonly messageId?: MessageId;
  readonly card?: "feishu" | "pr";
  readonly active: boolean;
  readonly unread: boolean;
  readonly archived?: boolean;
}

interface Snapshot {
  readonly threadKey: string;
  readonly source: "messages" | "cards";
}

interface UnreadState {
  readonly tasks: readonly ManagerTask[];
  observe: (items: readonly ManagerTask[], snapshot?: Snapshot) => void;
  read: (threadKey: string, id: string) => void;
  archive: (threadKey: string, id: string) => void;
}

function mergeTasks(
  previous: readonly ManagerTask[],
  items: readonly ManagerTask[],
  snapshot?: Snapshot,
) {
  if (!previous.length && !items.length) return previous;
  const map = new Map(previous.map((task) => [JSON.stringify([task.threadKey, task.id]), task]));
  for (const item of items) {
    const key = JSON.stringify([item.threadKey, item.id]);
    const old = map.get(key);
    if (old && item.messageId && old.messageId && old.at > item.at) continue;
    // Read and dismissal apply to one answer, not the decision or task that produced it.
    const newResult =
      !item.active && Boolean(item.messageId) && (old?.active || item.messageId !== old?.messageId);
    const next = {
      ...old,
      ...item,
      title: item.title.slice(0, 100),
      at: Math.max(old?.at ?? 0, item.at),
      active: item.card && old?.messageId ? old.active : item.active,
      unread: !newResult && old && !old.active ? old.unread : item.unread,
    };
    if (newResult) delete next.archived;
    if (
      old &&
      old.title === next.title &&
      old.active === next.active &&
      old.messageId === next.messageId &&
      old.card === next.card &&
      old.unread === next.unread
    )
      continue;
    map.set(key, next);
  }
  if (snapshot) {
    const ids = new Set(items.map((item) => item.id));
    for (const [key, item] of map) {
      if (item.threadKey !== snapshot.threadKey || ids.has(item.id)) continue;
      if (snapshot.source === "messages") {
        if (item.active && !item.card && !item.archived) map.delete(key);
        continue;
      }
      if (!item.card) continue;
      if (item.messageId) {
        const { card: _, ...result } = item;
        map.set(key, result);
      } else map.delete(key);
    }
  }
  const tasks = [...map.values()];
  if (tasks.length === previous.length && tasks.every((task, i) => previous[i] === task))
    return previous;
  return tasks.sort((a, b) => b.at - a.at);
}

export const useUnreadStore = create<UnreadState>()(
  persist(
    (set, get) => ({
      tasks: [],
      observe: (items, snapshot) => {
        const previous = get().tasks;
        const tasks = mergeTasks(previous, items, snapshot);
        if (tasks !== previous) set({ tasks });
      },
      read: (threadKey, id) =>
        set((state) => ({
          tasks: state.tasks.map((task) =>
            task.threadKey === threadKey && task.id === id ? { ...task, unread: false } : task,
          ),
        })),
      archive: (threadKey, id) =>
        set((state) => ({
          tasks: state.tasks.map((task) =>
            task.threadKey === threadKey && task.id === id
              ? { ...task, archived: true, unread: false }
              : task,
          ),
        })),
    }),
    {
      name: "t3code:manager-unread:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
      ),
    },
  ),
);

export function dockUnreadCount(tasks: readonly ManagerTask[], enabled: (key: string) => boolean) {
  return tasks.reduce(
    (count, task) => count + Number(!task.archived && task.unread && enabled(task.threadKey)),
    0,
  );
}
