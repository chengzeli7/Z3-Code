import type { RunId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "t3code:long-thread-handoff-dismissed:v1";

interface DismissalRecord {
  readonly milestone: number | null;
  readonly readyRunId: RunId | null;
}

const EMPTY_DISMISSAL: DismissalRecord = { milestone: null, readyRunId: null };

let cache: Readonly<Record<string, DismissalRecord>> | null = null;
const listeners = new Set<() => void>();

function readStore(): Readonly<Record<string, DismissalRecord>> {
  if (cache !== null) return cache;
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) {
      cache = {};
      return cache;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      cache = {};
      return cache;
    }
    const next: Record<string, DismissalRecord> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      const milestone =
        typeof record.milestone === "number" && Number.isFinite(record.milestone)
          ? record.milestone
          : null;
      const readyRunId =
        typeof record.readyRunId === "string" && record.readyRunId.length > 0
          ? (record.readyRunId as RunId)
          : null;
      if (milestone !== null || readyRunId !== null) {
        next[key] = { milestone, readyRunId };
      }
    }
    cache = next;
    return cache;
  } catch {
    cache = {};
    return cache;
  }
}

function writeStore(next: Readonly<Record<string, DismissalRecord>>): void {
  cache = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / privacy mode failures; in-memory state still works for this session.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissLongThreadHandoffMilestone(threadKey: string, milestone: number): void {
  const current = readStore();
  const existing = current[threadKey] ?? EMPTY_DISMISSAL;
  if (existing.milestone !== null && existing.milestone >= milestone) return;
  writeStore({
    ...current,
    [threadKey]: { ...existing, milestone },
  });
}

export function dismissLongThreadHandoffReadyRun(threadKey: string, runId: RunId): void {
  const current = readStore();
  const existing = current[threadKey] ?? EMPTY_DISMISSAL;
  if (existing.readyRunId === runId) return;
  writeStore({
    ...current,
    [threadKey]: { ...existing, readyRunId: runId },
  });
}

export function useLongThreadHandoffDismissal(threadKey: string | null): DismissalRecord {
  return useSyncExternalStore(
    subscribe,
    () => (threadKey === null ? EMPTY_DISMISSAL : (readStore()[threadKey] ?? EMPTY_DISMISSAL)),
    () => EMPTY_DISMISSAL,
  );
}

export function resetLongThreadHandoffDismissalsForTests(): void {
  cache = {};
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Ignore in environments without localStorage.
  }
  for (const listener of listeners) listener();
}
