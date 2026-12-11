import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { EnvironmentId, IssueTrackerKind, ProjectId, type IssueState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyOptimisticLinearStateOverrides,
  beginOptimisticIssueState,
  linearTeamStatesKey,
  optimisticIssueStateKey,
  reconcileOptimisticIssueStateOverrides,
  rollbackOptimisticIssueState,
  settleOptimisticIssueStateSuccess,
  type OptimisticIssueStateOverride,
} from "./linearOptimisticState.logic";

const ENV = EnvironmentId.make("local");
const LINEAR = IssueTrackerKind.make("linear");

const STATE_TODO: IssueState = { category: "open", name: "Todo", workflowType: "unstarted" };
const STATE_PROGRESS: IssueState = {
  category: "open",
  name: "In Progress",
  workflowType: "started",
};
const STATE_BACKLOG: IssueState = { category: "open", name: "Backlog", workflowType: "backlog" };
const STATE_DONE: IssueState = {
  category: "closed",
  name: "Done",
  closeReason: "completed",
  workflowType: "completed",
};

function makeEntry(overrides: Partial<EnvironmentIssueEntry> = {}): EnvironmentIssueEntry {
  const key = overrides.key ?? "APP-101";
  return {
    environmentId: ENV,
    tracker: LINEAR,
    host: "linear.app",
    scope: "APP",
    key,
    displayKey: key,
    title: `Issue ${key}`,
    url: `https://linear.app/acme/issue/${key}`,
    projectId: ProjectId.make("project-1"),
    projectTitle: "demo-app",
    state: STATE_PROGRESS,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-02T00:00:00.000Z",
    closedAt: null,
    author: null,
    assignees: [],
    labels: [],
    commentCount: 0,
    priority: 2,
    ...overrides,
  };
}

describe("linearOptimisticState.logic", () => {
  it("normalizes team cache keys case-insensitively", () => {
    expect(linearTeamStatesKey(ENV, { host: "Linear.APP", scope: "App" })).toBe(
      linearTeamStatesKey(ENV, { host: "linear.app", scope: "app" }),
    );
  });

  it("moves entries immediately across Active, Backlog, and Completed sections while maintaining priority order", () => {
    const activeHigh = makeEntry({ key: "APP-1", priority: 2, state: STATE_PROGRESS });
    const activeLow = makeEntry({ key: "APP-2", priority: 4, state: STATE_TODO });
    const backlogUrgent = makeEntry({ key: "APP-3", priority: 1, state: STATE_BACKLOG });
    const completedMed = makeEntry({ key: "APP-4", priority: 3, state: STATE_DONE });

    let overrides: ReadonlyMap<string, OptimisticIssueStateOverride> = new Map();
    // Active -> Backlog
    overrides = beginOptimisticIssueState(
      overrides,
      optimisticIssueStateKey(ENV, activeHigh),
      STATE_BACKLOG,
      1,
      activeHigh,
    );
    // Backlog -> Active (Urgent should sort above activeLow)
    overrides = beginOptimisticIssueState(
      overrides,
      optimisticIssueStateKey(ENV, backlogUrgent),
      STATE_PROGRESS,
      2,
      backlogUrgent,
    );
    // Active -> Completed
    overrides = beginOptimisticIssueState(
      overrides,
      optimisticIssueStateKey(ENV, activeLow),
      STATE_DONE,
      3,
      activeLow,
    );
    // Completed -> Active
    overrides = beginOptimisticIssueState(
      overrides,
      optimisticIssueStateKey(ENV, completedMed),
      STATE_TODO,
      4,
      completedMed,
    );

    const applied = applyOptimisticLinearStateOverrides({
      active: [activeHigh, activeLow],
      backlog: [backlogUrgent],
      completed: [completedMed],
      overrides,
    });

    expect(applied.active.map((row) => [row.key, row.state.name])).toEqual([
      ["APP-3", "In Progress"],
      ["APP-4", "Todo"],
    ]);
    expect(applied.backlog.map((row) => [row.key, row.state.name])).toEqual([["APP-1", "Backlog"]]);
    expect(applied.completed.map((row) => [row.key, row.state.name])).toEqual([["APP-2", "Done"]]);
  });

  it("converges settled overrides once refreshed server lists match and avoids flicker before refresh arrives", () => {
    const entry = makeEntry({ key: "APP-10", state: STATE_PROGRESS });
    const key = optimisticIssueStateKey(ENV, entry);

    let overrides = beginOptimisticIssueState(new Map(), key, STATE_BACKLOG, 1, entry);
    // Still pending: never pruned even if server happened to match.
    expect(
      reconcileOptimisticIssueStateOverrides(overrides, [{ ...entry, state: STATE_BACKLOG }], [], {
        hasOpenList: true,
        hasClosedList: false,
      }).has(key),
    ).toBe(true);

    // Mutation succeeds, but open list still holds the stale pre-refresh state: keep override to avoid flicker.
    overrides = settleOptimisticIssueStateSuccess(overrides, key, 1, 1_000);
    expect(
      reconcileOptimisticIssueStateOverrides(overrides, [entry], [], {
        hasOpenList: true,
        hasClosedList: false,
        nowMs: 1_500,
      }).has(key),
    ).toBe(true);

    // Refreshed open list arrives with the new state: override converges and is pruned.
    const converged = reconcileOptimisticIssueStateOverrides(
      overrides,
      [{ ...entry, state: STATE_BACKLOG }],
      [],
      { hasOpenList: true, hasClosedList: false, nowMs: 2_000 },
    );
    expect(converged.size).toBe(0);
  });

  it("drops settled open->closed override once open list removes the entry while Completed is collapsed", () => {
    const entry = makeEntry({ key: "APP-20", state: STATE_PROGRESS });
    const key = optimisticIssueStateKey(ENV, entry);

    let overrides = beginOptimisticIssueState(new Map(), key, STATE_DONE, 1, entry);
    overrides = settleOptimisticIssueStateSuccess(overrides, key, 1, 1_000);

    // Before open list refreshes (entry still present with old state): keep override.
    expect(
      reconcileOptimisticIssueStateOverrides(overrides, [entry], [], {
        hasOpenList: true,
        hasClosedList: false,
        nowMs: 1_500,
      }).has(key),
    ).toBe(true);

    // After open list refreshes (entry gone because it is now closed) and Completed is not loaded: prune.
    expect(
      reconcileOptimisticIssueStateOverrides(overrides, [], [], {
        hasOpenList: true,
        hasClosedList: false,
        nowMs: 2_000,
      }).size,
    ).toBe(0);
  });

  it("rolls back failed writes and ignores stale tokens when a newer write superseded them", () => {
    const entry = makeEntry({ key: "APP-30", state: STATE_TODO });
    const key = optimisticIssueStateKey(ENV, entry);

    const first = beginOptimisticIssueState(new Map(), key, STATE_PROGRESS, 1, entry);
    const rolledBack = rollbackOptimisticIssueState(first, key, 1);
    expect(rolledBack.size).toBe(0);

    const superseded = beginOptimisticIssueState(first, key, STATE_DONE, 2, entry);
    // Token 1 failing must not roll back token 2.
    const afterStaleRollback = rollbackOptimisticIssueState(superseded, key, 1);
    expect(afterStaleRollback.get(key)?.state.name).toBe("Done");
    expect(afterStaleRollback.get(key)?.token).toBe(2);

    // Token 2 failing rolls back cleanly.
    expect(rollbackOptimisticIssueState(afterStaleRollback, key, 2).size).toBe(0);
  });
});
