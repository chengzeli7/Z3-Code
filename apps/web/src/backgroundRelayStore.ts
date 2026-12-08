import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export const GUAGUA_RAIL_STORAGE_KEY = "t3code:guagua-rail-ui:v1";

const MAX_DRAFTS = 60;
const MAX_DISMISSED_ORPHANS = 200;

interface GuaguaRailPersistedState {
  readonly draftsByKey: Readonly<Record<string, string>>;
  /** Maps `${environmentId}:${threadId}` -> dismissed `updatedAt` ISO string. */
  readonly dismissedOrphansByKey: Readonly<Record<string, string>>;
}

interface GuaguaRailStoreState extends GuaguaRailPersistedState {
  readonly setDraft: (key: string, value: string) => void;
  readonly clearDraftsForQuestion: (prefix: string) => void;
  readonly dismissOrphan: (key: string, updatedAt: string) => void;
  readonly removeOrphanKey: (key: string) => void;
}

function normalizeStringRecord(raw: unknown, maxEntries: number): Readonly<Record<string, string>> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(-maxEntries)) {
    if (key.trim().length === 0 || typeof value !== "string") continue;
    result[key] = value;
  }
  return result;
}

export function guaguaDraftKey(input: {
  readonly environmentId: string;
  readonly runId: string;
  readonly questionName: string;
  readonly tone: "steady" | "short";
}): string {
  return `${input.environmentId}:${input.runId}:${input.questionName}:${input.tone}`;
}

export function guaguaDraftQuestionPrefix(input: {
  readonly environmentId: string;
  readonly runId: string;
  readonly questionName: string;
}): string {
  return `${input.environmentId}:${input.runId}:${input.questionName}:`;
}

export function guaguaOrphanKey(environmentId: string, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

export const useGuaguaRailStore = create<GuaguaRailStoreState>()(
  persist(
    (set) => ({
      draftsByKey: {},
      dismissedOrphansByKey: {},
      setDraft: (key, value) => {
        if (key.trim().length === 0) return;
        set((state) => {
          if (state.draftsByKey[key] === value) return state;
          const entries = Object.entries(state.draftsByKey).filter(([k]) => k !== key);
          entries.push([key, value]);
          return { draftsByKey: Object.fromEntries(entries.slice(-MAX_DRAFTS)) };
        });
      },
      clearDraftsForQuestion: (prefix) => {
        if (prefix.trim().length === 0) return;
        set((state) => {
          const entries = Object.entries(state.draftsByKey);
          const remaining = entries.filter(([k]) => !k.startsWith(prefix));
          if (remaining.length === entries.length) return state;
          return { draftsByKey: Object.fromEntries(remaining) };
        });
      },
      dismissOrphan: (key, updatedAt) => {
        if (key.trim().length === 0) return;
        set((state) => {
          if (state.dismissedOrphansByKey[key] === updatedAt) return state;
          const entries = Object.entries(state.dismissedOrphansByKey).filter(([k]) => k !== key);
          entries.push([key, updatedAt]);
          return {
            dismissedOrphansByKey: Object.fromEntries(entries.slice(-MAX_DISMISSED_ORPHANS)),
          };
        });
      },
      removeOrphanKey: (key) => {
        set((state) => {
          if (!(key in state.dismissedOrphansByKey)) return state;
          const next = { ...state.dismissedOrphansByKey };
          delete next[key];
          return { dismissedOrphansByKey: next };
        });
      },
    }),
    {
      name: GUAGUA_RAIL_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state): GuaguaRailPersistedState => ({
        draftsByKey: state.draftsByKey,
        dismissedOrphansByKey: state.dismissedOrphansByKey,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<GuaguaRailPersistedState> | undefined;
        return {
          ...currentState,
          draftsByKey: normalizeStringRecord(persisted?.draftsByKey, MAX_DRAFTS),
          dismissedOrphansByKey: normalizeStringRecord(
            persisted?.dismissedOrphansByKey,
            MAX_DISMISSED_ORPHANS,
          ),
        };
      },
    },
  ),
);

export function removeBackgroundRelayThreadState(threadKey: string): void {
  useGuaguaRailStore.getState().removeOrphanKey(threadKey);
}
