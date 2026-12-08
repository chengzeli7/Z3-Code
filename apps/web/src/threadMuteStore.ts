import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export const THREAD_MUTE_STORAGE_KEY = "t3code:muted-threads:v1";

interface ThreadMutePersistedState {
  readonly mutedThreadKeys: ReadonlyArray<string>;
}

interface ThreadMuteStoreState extends ThreadMutePersistedState {
  readonly setMuted: (ref: ScopedThreadRef, muted: boolean) => void;
  readonly removeThread: (ref: ScopedThreadRef) => void;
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
      removeThread: (ref) => {
        get().setMuted(ref, false);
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

export function removeMutedThread(ref: ScopedThreadRef): void {
  useThreadMuteStore.getState().removeThread(ref);
}

export function useIsThreadMuted(ref: ScopedThreadRef | null): boolean {
  const key = ref ? scopedThreadKey(ref) : null;
  return useThreadMuteStore((state) =>
    key === null ? false : state.mutedThreadKeys.includes(key),
  );
}
