import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export const THREAD_MUTE_STORAGE_KEY = "t3code:muted-threads:v1";

interface ThreadMutePersistedState {
  readonly mutedThreadKeys: ReadonlyArray<string>;
}

interface ThreadMuteStoreState extends ThreadMutePersistedState {
  readonly setMuted: (ref: ScopedThreadRef, muted: boolean) => void;
  readonly toggleMuted: (ref: ScopedThreadRef) => boolean;
  readonly removeThread: (ref: ScopedThreadRef) => void;
  readonly pruneEnvironmentThreads: (
    environmentId: EnvironmentId,
    retainedThreadIds: ReadonlySet<ThreadId>,
  ) => void;
}

function normalizeMutedThreadKeys(raw: unknown): ReadonlyArray<string> {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed.length === 0 || parseScopedThreadKey(trimmed) === null) continue;
    unique.add(trimmed);
  }
  return [...unique];
}

export const useThreadMuteStore = create<ThreadMuteStoreState>()(
  persist(
    (set, get) => ({
      mutedThreadKeys: [],
      setMuted: (ref, muted) => {
        const key = scopedThreadKey(ref);
        set((state) => {
          const exists = state.mutedThreadKeys.includes(key);
          if (muted) {
            if (exists) return state;
            return { mutedThreadKeys: [...state.mutedThreadKeys, key] };
          }
          if (!exists) return state;
          return {
            mutedThreadKeys: state.mutedThreadKeys.filter((candidate) => candidate !== key),
          };
        });
      },
      toggleMuted: (ref) => {
        const nextMuted = !get().mutedThreadKeys.includes(scopedThreadKey(ref));
        get().setMuted(ref, nextMuted);
        return nextMuted;
      },
      removeThread: (ref) => {
        get().setMuted(ref, false);
      },
      pruneEnvironmentThreads: (environmentId, retainedThreadIds) => {
        set((state) => {
          let changed = false;
          const nextKeys = state.mutedThreadKeys.filter((key) => {
            const parsed = parseScopedThreadKey(key);
            if (!parsed) {
              changed = true;
              return false;
            }
            if (parsed.environmentId !== environmentId) return true;
            if (retainedThreadIds.has(parsed.threadId)) return true;
            changed = true;
            return false;
          });
          return changed ? { mutedThreadKeys: nextKeys } : state;
        });
      },
    }),
    {
      name: THREAD_MUTE_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state): ThreadMutePersistedState => ({
        mutedThreadKeys: state.mutedThreadKeys,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<ThreadMutePersistedState> | undefined;
        return {
          ...currentState,
          mutedThreadKeys: normalizeMutedThreadKeys(persisted?.mutedThreadKeys),
        };
      },
    },
  ),
);

export function isThreadMuted(ref: ScopedThreadRef): boolean {
  return useThreadMuteStore.getState().mutedThreadKeys.includes(scopedThreadKey(ref));
}

export function setThreadMuted(ref: ScopedThreadRef, muted: boolean): void {
  useThreadMuteStore.getState().setMuted(ref, muted);
}

export function toggleThreadMuted(ref: ScopedThreadRef): boolean {
  return useThreadMuteStore.getState().toggleMuted(ref);
}

export function removeMutedThread(ref: ScopedThreadRef): void {
  useThreadMuteStore.getState().removeThread(ref);
}

export function useIsThreadMuted(ref: ScopedThreadRef | null): boolean {
  const key = ref ? scopedThreadKey(ref) : null;
  return useThreadMuteStore((state) =>
    key === null ? false : state.mutedThreadKeys.includes(key),
  );
}
