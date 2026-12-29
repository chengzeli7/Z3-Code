import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { GuaguaBringToChatInput } from "./components/chat/guaguaCardQuote";
import { resolveStorage } from "./lib/storage";

export const GUAGUA_RAIL_STORAGE_KEY = "t3code:guagua-rail-ui:v1";

const MAX_DRAFTS = 60;
const MAX_DISMISSED_ORPHANS = 200;
const MAX_RECENT_RECEIPTS = 5;

export type GuaguaExecutionOutcome = "done" | "shadow" | "rework" | "blocked";

export interface GuaguaTrackedSubmission {
  readonly key: string;
  readonly runId: string;
  readonly questionName: string;
  readonly code: string;
  readonly cardKind:
    | "feishu"
    | "pr"
    | "handoff"
    | "shadow_exit"
    | "brief"
    | "linear"
    | "alert"
    | "other";
  readonly title: string;
  readonly choice: string;
  readonly shadowMode: boolean;
  readonly instantDismiss: boolean;
  readonly submittedAt: string;
}

export interface GuaguaExecutionReceipt {
  readonly questionName?: string;
  readonly id: string;
  readonly runId: string;
  readonly code: string;
  readonly title: string;
  readonly outcome: GuaguaExecutionOutcome;
  readonly summary: string;
  readonly completedAt: string;
  readonly hasAlertHint?: boolean;
}

export interface GuaguaCardExitCommand {
  readonly id: number;
  readonly environmentId: string;
  readonly key: string;
  readonly action: "exit" | "cancel";
}

let nextCardExitCommandId = 1;

interface GuaguaRailPersistedState {
  readonly discussions: Readonly<Record<string, string>>;
  readonly draftsByKey: Readonly<Record<string, string>>;
  /** Maps `${environmentId}:${threadId}` -> dismissed `updatedAt` ISO string. */
  readonly dismissedOrphansByKey: Readonly<Record<string, string>>;
}

interface GuaguaRailStoreState extends GuaguaRailPersistedState {
  readonly pendingByEnv: Readonly<Record<string, ReadonlyArray<GuaguaTrackedSubmission>>>;
  readonly recentReceiptsByEnv: Readonly<Record<string, ReadonlyArray<GuaguaExecutionReceipt>>>;
  readonly activeBannerByEnv: Readonly<Record<string, GuaguaExecutionReceipt | null>>;
  readonly quotedCardByThreadKey: Readonly<Record<string, GuaguaBringToChatInput | null>>;
  readonly sectionRequest: { threadKey: string; section: "working" | "decision" } | null;
  readonly cardExitCommand: GuaguaCardExitCommand | null;
  readonly setDiscussion: (key: string, active: boolean) => void;
  readonly setDraft: (key: string, value: string) => void;
  readonly clearDraftsForQuestion: (prefix: string) => void;
  readonly dismissOrphan: (key: string, updatedAt: string) => void;
  readonly dismissOrphans: (
    entries: ReadonlyArray<{ readonly key: string; readonly updatedAt: string }>,
  ) => void;
  readonly removeOrphanKey: (key: string) => void;
  readonly trackSubmission: (environmentId: string, submission: GuaguaTrackedSubmission) => void;
  readonly completeSubmissions: (
    environmentId: string,
    completed: ReadonlyArray<{ readonly key: string; readonly receipt: GuaguaExecutionReceipt }>,
    superseded?: ReadonlySet<string>,
  ) => void;
  readonly clearBannerReceipt: (environmentId: string, receiptId?: string) => void;
  readonly setQuotedCard: (threadKey: string, card: GuaguaBringToChatInput | null) => void;
  readonly clearQuotedCard: (threadKey: string) => void;
  readonly requestCardExit: (environmentId: string, key: string) => void;
  readonly cancelCardExit: (environmentId: string, key: string) => void;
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
      discussions: {},
      setDiscussion: (key, active) =>
        set((state) => {
          const next = Object.entries(state.discussions).filter(([id]) => key !== id);
          if (active) next.push([key, "active"]);
          return { discussions: Object.fromEntries(next.slice(-100)) };
        }),
      draftsByKey: {},
      dismissedOrphansByKey: {},
      pendingByEnv: {},
      recentReceiptsByEnv: {},
      activeBannerByEnv: {},
      quotedCardByThreadKey: {},
      sectionRequest: null,
      cardExitCommand: null,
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
      dismissOrphans: (items) => {
        if (items.length === 0) return;
        set((state) => {
          const updates = new Map<string, string>();
          for (const item of items) {
            if (item.key.trim().length === 0) continue;
            if (state.dismissedOrphansByKey[item.key] !== item.updatedAt) {
              updates.set(item.key, item.updatedAt);
            }
          }
          if (updates.size === 0) return state;
          const entries = Object.entries(state.dismissedOrphansByKey).filter(
            ([k]) => !updates.has(k),
          );
          for (const entry of updates) {
            entries.push(entry);
          }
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
      trackSubmission: (environmentId, submission) => {
        set((state) => {
          const existing = state.pendingByEnv[environmentId] ?? [];
          const filtered = existing.filter((item) => item.key !== submission.key);
          return {
            pendingByEnv: {
              ...state.pendingByEnv,
              [environmentId]: [...filtered, submission],
            },
          };
        });
      },
      completeSubmissions: (environmentId, completed, superseded) => {
        if (completed.length === 0 && !superseded?.size) return;
        set((state) => {
          const completedKeys = new Set(completed.map((entry) => entry.key));
          const currentPending = state.pendingByEnv[environmentId] ?? [];
          const nextPending = currentPending.filter(
            (item) => !completedKeys.has(item.key) && !superseded?.has(item.key),
          );
          const pendingByEnv = { ...state.pendingByEnv, [environmentId]: nextPending };
          // Retiring an old question must not replace the current banner or add a receipt.
          if (!completed.length) return { pendingByEnv };
          const currentReceipts = state.recentReceiptsByEnv[environmentId] ?? [];
          const existingIds = new Set(completed.map((entry) => entry.receipt.id));
          const nextReceipts = [
            ...completed.map((entry) => entry.receipt),
            ...currentReceipts.filter((receipt) => !existingIds.has(receipt.id)),
          ].slice(0, MAX_RECENT_RECEIPTS);
          const latestReceipt = completed.at(-1)?.receipt ?? null;
          return {
            pendingByEnv,
            recentReceiptsByEnv: {
              ...state.recentReceiptsByEnv,
              [environmentId]: nextReceipts,
            },
            activeBannerByEnv: {
              ...state.activeBannerByEnv,
              [environmentId]: latestReceipt,
            },
          };
        });
      },
      clearBannerReceipt: (environmentId, receiptId) => {
        set((state) => {
          const current = state.activeBannerByEnv[environmentId] ?? null;
          if (current === null) return state;
          if (receiptId !== undefined && current.id !== receiptId) return state;
          return {
            activeBannerByEnv: {
              ...state.activeBannerByEnv,
              [environmentId]: null,
            },
          };
        });
      },
      setQuotedCard: (threadKey, card) => {
        if (threadKey.trim().length === 0) return;
        set((state) => {
          if (card === null) {
            if (!(threadKey in state.quotedCardByThreadKey)) return state;
            const next = { ...state.quotedCardByThreadKey };
            delete next[threadKey];
            return { quotedCardByThreadKey: next };
          }
          return {
            quotedCardByThreadKey: {
              ...state.quotedCardByThreadKey,
              [threadKey]: card,
            },
          };
        });
      },
      clearQuotedCard: (threadKey) => {
        if (threadKey.trim().length === 0) return;
        set((state) => {
          if (!(threadKey in state.quotedCardByThreadKey)) return state;
          const next = { ...state.quotedCardByThreadKey };
          delete next[threadKey];
          return { quotedCardByThreadKey: next };
        });
      },
      requestCardExit: (environmentId, key) => {
        if (environmentId.trim().length === 0 || key.trim().length === 0) return;
        set({
          cardExitCommand: {
            id: nextCardExitCommandId++,
            environmentId,
            key,
            action: "exit",
          },
        });
      },
      cancelCardExit: (environmentId, key) => {
        if (environmentId.trim().length === 0 || key.trim().length === 0) return;
        set({
          cardExitCommand: {
            id: nextCardExitCommandId++,
            environmentId,
            key,
            action: "cancel",
          },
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
        discussions: state.discussions,
        draftsByKey: state.draftsByKey,
        dismissedOrphansByKey: state.dismissedOrphansByKey,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<GuaguaRailPersistedState> | undefined;
        return {
          ...currentState,
          discussions: normalizeStringRecord(persisted?.discussions, 100),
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
  const store = useGuaguaRailStore.getState();
  store.removeOrphanKey(threadKey);
  store.clearQuotedCard(threadKey);
}
