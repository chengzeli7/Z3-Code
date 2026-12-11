import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { issueEntryKey } from "@t3tools/client-runtime/state/issues";
import type { EnvironmentId, IssueState, ProjectId } from "@t3tools/contracts";

import { classifyLinearIssueSection, compareLinearIssues } from "./issuesSearch.logic";

const DEFAULT_LINEAR_HOST = "linear.app";
const SETTLED_OVERRIDE_MAX_AGE_MS = 30_000;

export interface OptimisticIssueStateTarget {
  readonly projectId: ProjectId;
  readonly host?: string | undefined;
  readonly scope: string;
  readonly key: string;
}

export interface OptimisticIssueStateOverride {
  /** Monotonic write token so an older settlement never clobbers or rolls back a newer pick. */
  readonly token: number;
  readonly state: IssueState;
  readonly entrySnapshot?: EnvironmentIssueEntry | undefined;
  /** True while the mutation RPC is in flight; false once the server accepted and refresh is syncing. */
  readonly pending: boolean;
  /** Epoch ms when the mutation succeeded, used to bound stale overrides on filtered views. */
  readonly settledAt?: number | undefined;
}

export function optimisticIssueStateKey(
  environmentId: EnvironmentId,
  target: OptimisticIssueStateTarget,
): string {
  return `${environmentId}\u0000${issueEntryKey({
    projectId: target.projectId,
    host: target.host ?? DEFAULT_LINEAR_HOST,
    scope: target.scope,
    key: target.key,
  })}`;
}

export function linearTeamStatesKey(
  environmentId: EnvironmentId,
  scope: { readonly host?: string | undefined; readonly scope: string },
): string {
  return `${environmentId}\u0000${(scope.host ?? DEFAULT_LINEAR_HOST).toLowerCase()}\u0000${scope.scope.toLowerCase()}`;
}

export function beginOptimisticIssueState(
  overrides: ReadonlyMap<string, OptimisticIssueStateOverride>,
  key: string,
  state: IssueState,
  token: number,
  entrySnapshot?: EnvironmentIssueEntry,
): ReadonlyMap<string, OptimisticIssueStateOverride> {
  const next = new Map(overrides);
  const existing = overrides.get(key);
  next.set(key, {
    token,
    state,
    entrySnapshot: entrySnapshot ?? existing?.entrySnapshot,
    pending: true,
  });
  return next;
}

export function settleOptimisticIssueStateSuccess(
  overrides: ReadonlyMap<string, OptimisticIssueStateOverride>,
  key: string,
  token: number,
  nowMs: number = Date.now(),
): ReadonlyMap<string, OptimisticIssueStateOverride> {
  const current = overrides.get(key);
  if (current === undefined || current.token !== token) return overrides;
  const next = new Map(overrides);
  next.set(key, {
    ...current,
    pending: false,
    settledAt: nowMs,
  });
  return next;
}

export function rollbackOptimisticIssueState(
  overrides: ReadonlyMap<string, OptimisticIssueStateOverride>,
  key: string,
  token: number,
): ReadonlyMap<string, OptimisticIssueStateOverride> {
  const current = overrides.get(key);
  if (current === undefined || current.token !== token) return overrides;
  const next = new Map(overrides);
  next.delete(key);
  return next;
}

/**
 * Applies optimistic state overrides across Active, Backlog, and Completed pools, immediately
 * moving items across sections (Active <-> Backlog <-> Completed) while preserving Linear's
 * Priority + Updated sorting.
 */
export function applyOptimisticLinearStateOverrides(input: {
  readonly active: ReadonlyArray<EnvironmentIssueEntry>;
  readonly backlog: ReadonlyArray<EnvironmentIssueEntry>;
  readonly completed: ReadonlyArray<EnvironmentIssueEntry>;
  readonly overrides: ReadonlyMap<string, OptimisticIssueStateOverride>;
}): {
  readonly active: ReadonlyArray<EnvironmentIssueEntry>;
  readonly backlog: ReadonlyArray<EnvironmentIssueEntry>;
  readonly completed: ReadonlyArray<EnvironmentIssueEntry>;
} {
  if (input.overrides.size === 0) {
    return {
      active: input.active,
      backlog: input.backlog,
      completed: input.completed,
    };
  }

  const byKey = new Map<string, EnvironmentIssueEntry>();
  const ingest = (rows: ReadonlyArray<EnvironmentIssueEntry>) => {
    for (const row of rows) {
      const key = optimisticIssueStateKey(row.environmentId, row);
      if (!byKey.has(key)) byKey.set(key, row);
    }
  };
  ingest(input.active);
  ingest(input.backlog);
  ingest(input.completed);

  for (const [key, override] of input.overrides) {
    const existing = byKey.get(key);
    if (existing !== undefined) {
      byKey.set(key, { ...existing, state: override.state });
    } else if (override.entrySnapshot !== undefined) {
      byKey.set(key, { ...override.entrySnapshot, state: override.state });
    }
  }

  const active: EnvironmentIssueEntry[] = [];
  const backlog: EnvironmentIssueEntry[] = [];
  const completed: EnvironmentIssueEntry[] = [];
  for (const entry of byKey.values()) {
    const section = classifyLinearIssueSection(entry);
    if (section === "completed") completed.push(entry);
    else if (section === "backlog") backlog.push(entry);
    else active.push(entry);
  }

  active.sort(compareLinearIssues);
  backlog.sort(compareLinearIssues);
  completed.sort(compareLinearIssues);

  return { active, backlog, completed };
}

/**
 * Drops settled optimistic overrides once the server's refreshed list data reflects the new state,
 * keeping pending writes and in-flight refreshes flicker-free.
 */
export function reconcileOptimisticIssueStateOverrides(
  overrides: ReadonlyMap<string, OptimisticIssueStateOverride>,
  openServerEntries: ReadonlyArray<EnvironmentIssueEntry>,
  closedServerEntries: ReadonlyArray<EnvironmentIssueEntry>,
  options: {
    readonly hasOpenList: boolean;
    readonly hasClosedList: boolean;
    readonly nowMs?: number;
  },
): ReadonlyMap<string, OptimisticIssueStateOverride> {
  if (overrides.size === 0) return overrides;

  const nowMs = options.nowMs ?? Date.now();
  const serverByKey = new Map<string, EnvironmentIssueEntry>();
  for (const entry of openServerEntries) {
    serverByKey.set(optimisticIssueStateKey(entry.environmentId, entry), entry);
  }
  for (const entry of closedServerEntries) {
    const key = optimisticIssueStateKey(entry.environmentId, entry);
    if (!serverByKey.has(key)) serverByKey.set(key, entry);
  }

  let changed = false;
  const next = new Map(overrides);
  for (const [key, override] of overrides) {
    if (override.pending) continue;
    const serverEntry = serverByKey.get(key);
    if (serverEntry !== undefined) {
      if (serverEntry.state.name === override.state.name) {
        next.delete(key);
        changed = true;
      }
      continue;
    }
    if (override.state.category === "closed" && options.hasOpenList && !options.hasClosedList) {
      next.delete(key);
      changed = true;
      continue;
    }
    if (
      override.settledAt !== undefined &&
      nowMs - override.settledAt >= SETTLED_OVERRIDE_MAX_AGE_MS
    ) {
      next.delete(key);
      changed = true;
    }
  }

  return changed ? next : overrides;
}
