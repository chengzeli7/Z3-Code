import type { MessageId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export const BACKGROUND_RELAY_STORAGE_KEY = "t3code:background-relay-handled:v1";

const MAX_PERSISTED_THREADS = 50;
const MAX_ENTRIES_PER_THREAD = 200;

export type BackgroundRelayHandledReason =
  | "dismissed"
  | "cleared-read"
  | "action-sent"
  | "feishu-sent";

export interface BackgroundRelayHandledEntry {
  readonly id: MessageId;
  readonly reason: BackgroundRelayHandledReason;
}

interface BackgroundRelayPersistedState {
  readonly handledByThreadKey: Readonly<Record<string, ReadonlyArray<BackgroundRelayHandledEntry>>>;
}

interface BackgroundRelayStoreState extends BackgroundRelayPersistedState {
  readonly markHandled: (
    threadKey: string,
    ids: ReadonlyArray<MessageId>,
    reason: BackgroundRelayHandledReason,
  ) => void;
  readonly restoreItem: (threadKey: string, id: MessageId) => void;
  readonly removeThread: (threadKey: string) => void;
}

const VALID_REASONS = new Set<string>(["dismissed", "cleared-read", "action-sent", "feishu-sent"]);

const EMPTY_HANDLED_ENTRIES: ReadonlyArray<BackgroundRelayHandledEntry> = [];

function normalizeEntries(raw: unknown): ReadonlyArray<BackgroundRelayHandledEntry> {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const normalized: BackgroundRelayHandledEntry[] = [];
  for (const candidate of raw) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const record = candidate as { id?: unknown; reason?: unknown };
    if (typeof record.id !== "string" || record.id.trim().length === 0) continue;
    if (typeof record.reason !== "string" || !VALID_REASONS.has(record.reason)) continue;
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    normalized.push({
      id: record.id as MessageId,
      reason: record.reason as BackgroundRelayHandledReason,
    });
  }
  return normalized.slice(-MAX_ENTRIES_PER_THREAD);
}

function normalizeHandledByThreadKey(
  raw: unknown,
): Readonly<Record<string, ReadonlyArray<BackgroundRelayHandledEntry>>> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const entries = Object.entries(raw as Record<string, unknown>);
  const normalized: Record<string, ReadonlyArray<BackgroundRelayHandledEntry>> = {};
  for (const [threadKey, value] of entries.slice(-MAX_PERSISTED_THREADS)) {
    if (threadKey.trim().length === 0) continue;
    const list = normalizeEntries(value);
    if (list.length > 0) {
      normalized[threadKey] = list;
    }
  }
  return normalized;
}

export const useBackgroundRelayStore = create<BackgroundRelayStoreState>()(
  persist(
    (set) => ({
      handledByThreadKey: {},
      markHandled: (threadKey, ids, reason) => {
        if (threadKey.trim().length === 0 || ids.length === 0) return;
        set((state) => {
          const current = state.handledByThreadKey[threadKey] ?? EMPTY_HANDLED_ENTRIES;
          const byId = new Map<MessageId, BackgroundRelayHandledEntry>();
          for (const entry of current) {
            byId.set(entry.id, entry);
          }
          let changed = false;
          for (const id of ids) {
            const existing = byId.get(id);
            if (existing?.reason === reason) continue;
            byId.delete(id);
            byId.set(id, { id, reason });
            changed = true;
          }
          if (!changed) return state;
          const nextEntries = [...byId.values()].slice(-MAX_ENTRIES_PER_THREAD);
          const nextMap: Record<string, ReadonlyArray<BackgroundRelayHandledEntry>> = {};
          const keys = Object.keys(state.handledByThreadKey).filter((key) => key !== threadKey);
          for (const key of keys.slice(-(MAX_PERSISTED_THREADS - 1))) {
            const existing = state.handledByThreadKey[key];
            if (existing) nextMap[key] = existing;
          }
          nextMap[threadKey] = nextEntries;
          return { handledByThreadKey: nextMap };
        });
      },
      restoreItem: (threadKey, id) => {
        set((state) => {
          const current = state.handledByThreadKey[threadKey];
          if (!current || !current.some((entry) => entry.id === id)) return state;
          const remaining = current.filter((entry) => entry.id !== id);
          const nextMap = { ...state.handledByThreadKey };
          if (remaining.length === 0) {
            delete nextMap[threadKey];
          } else {
            nextMap[threadKey] = remaining;
          }
          return { handledByThreadKey: nextMap };
        });
      },
      removeThread: (threadKey) => {
        set((state) => {
          if (!(threadKey in state.handledByThreadKey)) return state;
          const nextMap = { ...state.handledByThreadKey };
          delete nextMap[threadKey];
          return { handledByThreadKey: nextMap };
        });
      },
    }),
    {
      name: BACKGROUND_RELAY_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state): BackgroundRelayPersistedState => ({
        handledByThreadKey: state.handledByThreadKey,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<BackgroundRelayPersistedState> | undefined;
        return {
          ...currentState,
          handledByThreadKey: normalizeHandledByThreadKey(persisted?.handledByThreadKey),
        };
      },
    },
  ),
);

export function useBackgroundRelayHandledEntries(
  threadKey: string | null,
): ReadonlyArray<BackgroundRelayHandledEntry> {
  return useBackgroundRelayStore((state) =>
    threadKey === null
      ? EMPTY_HANDLED_ENTRIES
      : (state.handledByThreadKey[threadKey] ?? EMPTY_HANDLED_ENTRIES),
  );
}

export function markBackgroundRelayHandled(
  threadKey: string,
  ids: ReadonlyArray<MessageId>,
  reason: BackgroundRelayHandledReason,
): void {
  useBackgroundRelayStore.getState().markHandled(threadKey, ids, reason);
}

export function restoreBackgroundRelayHandled(threadKey: string, id: MessageId): void {
  useBackgroundRelayStore.getState().restoreItem(threadKey, id);
}

export function removeBackgroundRelayThreadState(threadKey: string): void {
  useBackgroundRelayStore.getState().removeThread(threadKey);
}
