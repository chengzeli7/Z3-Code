import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ThreadId,
  type IssueListEntry,
  type IssueListResult,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  applyLinearQuickFilters,
  classifyLinearIssueSection,
  compareLinearIssues,
  EMPTY_LINEAR_QUICK_FILTERS,
  indexThreadsByIssue,
  issuesSearchFromUrl,
  linearIssueListTargets,
  mergeLinearIssueAnswers,
  resolveLinearPageViewState,
  selectLinearEnvironmentCandidates,
  selectLinearEnvironmentIds,
  stepLinearSelectionIndex,
} from "./issuesSearch.logic";

const env = EnvironmentId.make("laptop");
const LINEAR = IssueTrackerKind.make("linear");
const GITHUB = IssueTrackerKind.make("github");

function makeEntry(overrides: Partial<IssueListEntry> = {}): IssueListEntry {
  return {
    tracker: LINEAR,
    host: "linear.app",
    scope: "APP",
    key: "APP-100",
    displayKey: "APP-100",
    title: "Fix crash",
    url: "https://linear.app/acme/issue/APP-100",
    projectId: ProjectId.make("demo-app"),
    projectTitle: "demo-app",
    state: { category: "open", name: "In Progress", workflowType: "started" },
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-02T00:00:00.000Z",
    closedAt: null,
    author: null,
    assignees: [],
    labels: [],
    commentCount: 0,
    ...overrides,
  };
}

describe("issuesSearchFromUrl", () => {
  it("defaults to assigned + open and normalizes unknown values", () => {
    expect(issuesSearchFromUrl({})).toMatchObject({ who: "assigned", status: "open" });
    expect(issuesSearchFromUrl({ who: "mentioned", status: "invalid" })).toMatchObject({
      who: "assigned",
      status: "open",
    });
    expect(issuesSearchFromUrl({ who: "authored", status: "closed", q: "APP-7" })).toMatchObject({
      who: "authored",
      status: "closed",
      q: "APP-7",
    });
  });
});

describe("linearIssueListTargets", () => {
  it("locks every request to linear.app and never queries team-wide involvement: all", () => {
    expect(linearIssueListTargets([env], { who: "assigned", state: "open", limit: 100 })).toEqual([
      {
        environmentId: env,
        input: { host: "linear.app", state: "open", involvement: "assigned", limit: 100 },
      },
    ]);

    expect(
      linearIssueListTargets([env], { who: "all", state: "open", query: "crash", limit: 100 }),
    ).toEqual([
      {
        environmentId: env,
        input: {
          host: "linear.app",
          state: "open",
          involvement: "assigned",
          limit: 100,
          query: "crash",
        },
      },
      {
        environmentId: env,
        input: {
          host: "linear.app",
          state: "open",
          involvement: "authored",
          limit: 100,
          query: "crash",
        },
      },
      {
        environmentId: env,
        input: {
          host: "linear.app",
          state: "open",
          involvement: "mentioned",
          limit: 100,
          query: "crash",
        },
      },
    ]);
  });
});

describe("Linear grouping and priority sorting", () => {
  it("classifies active, backlog, and completed states via workflowType or name fallback", () => {
    expect(
      classifyLinearIssueSection(
        makeEntry({ state: { category: "open", name: "In Review", workflowType: "started" } }),
      ),
    ).toBe("active");
    expect(
      classifyLinearIssueSection(
        makeEntry({ state: { category: "open", name: "Todo", workflowType: "unstarted" } }),
      ),
    ).toBe("active");
    expect(
      classifyLinearIssueSection(
        makeEntry({ state: { category: "open", name: "Backlog", workflowType: "backlog" } }),
      ),
    ).toBe("backlog");
    expect(
      classifyLinearIssueSection(makeEntry({ state: { category: "open", name: "Backlog" } })),
    ).toBe("backlog");
    expect(
      classifyLinearIssueSection(
        makeEntry({ state: { category: "closed", name: "Done", closeReason: "completed" } }),
      ),
    ).toBe("completed");
  });

  it("sorts Urgent -> High -> Medium -> Low -> None and breaks ties by updatedAt desc", () => {
    const rows = [
      makeEntry({ displayKey: "APP-1", priority: 0, updatedAt: "2026-10-09T00:00:00.000Z" }),
      makeEntry({ displayKey: "APP-2", priority: 4, updatedAt: "2026-10-08T00:00:00.000Z" }),
      makeEntry({ displayKey: "APP-3", priority: 2, updatedAt: "2026-10-05T00:00:00.000Z" }),
      makeEntry({ displayKey: "APP-4", priority: 2, updatedAt: "2026-10-07T00:00:00.000Z" }),
      makeEntry({ displayKey: "APP-5", priority: 1, updatedAt: "2026-10-01T00:00:00.000Z" }),
      makeEntry({ displayKey: "APP-6", priority: 3, updatedAt: "2026-10-06T00:00:00.000Z" }),
      makeEntry({ displayKey: "APP-7", updatedAt: "2026-10-10T00:00:00.000Z" }),
    ];
    expect(rows.toSorted(compareLinearIssues).map((row) => row.displayKey)).toEqual([
      "APP-5",
      "APP-4",
      "APP-3",
      "APP-6",
      "APP-2",
      "APP-7",
      "APP-1",
    ]);
  });

  it("filters out GitHub tracker entries and merges personal slices without duplicates", () => {
    const targets = linearIssueListTargets([env], { who: "all", state: "open", limit: 100 });
    const shared = makeEntry({ key: "APP-10", displayKey: "APP-10", priority: 1 });
    const backlogItem = makeEntry({
      key: "APP-20",
      displayKey: "APP-20",
      url: "https://linear.app/acme/issue/APP-20",
      state: { category: "open", name: "Backlog", workflowType: "backlog" },
      priority: 3,
    });
    const githubNoise = makeEntry({
      tracker: GITHUB,
      host: "github.com",
      scope: "owner/repo",
      key: "99",
      displayKey: "#99",
      url: "https://github.com/owner/repo/issues/99",
    });

    const page = (entries: ReadonlyArray<IssueListEntry>): IssueListResult => ({
      viewers: {},
      trackers: [
        {
          tracker: GITHUB,
          host: "github.com",
          projectCount: 3,
          configured: true,
          capabilities: null,
          detail: null,
        },
        {
          tracker: LINEAR,
          host: "linear.app",
          projectCount: 1,
          configured: true,
          capabilities: null,
          detail: null,
        },
      ],
      entries,
      errors: [],
      nextCursors: { "github.com owner/repo": "gh-cur", "linear.app app": "lin-cur" },
    });

    const merged = mergeLinearIssueAnswers(
      targets,
      [
        [env, page([shared, githubNoise])],
        [env, page([shared, backlogItem])],
      ],
      new Map(),
      "",
    );
    expect(merged.tracker?.tracker).toBe(LINEAR);
    expect(merged.active.map((row) => row.displayKey)).toEqual(["APP-10"]);
    expect(merged.backlog.map((row) => row.displayKey)).toEqual(["APP-20"]);
    expect(merged.continuations.map((item) => item.cursors)).toEqual([
      { "linear.app app": "lin-cur" },
      { "linear.app app": "lin-cur" },
    ]);
  });

  it("never resolves to no-team while any environment is still pending", () => {
    expect(
      resolveLinearPageViewState({
        issuesSupported: true,
        environmentsReady: true,
        linearTracker: null,
        isPending: true,
        answersCount: 1,
        error: null,
      }),
    ).toBe("loading");

    expect(
      resolveLinearPageViewState({
        issuesSupported: true,
        environmentsReady: true,
        linearTracker: {
          tracker: LINEAR,
          host: "linear.app",
          projectCount: 1,
          capabilities: null,
          configured: true,
          detail: null,
        },
        isPending: true,
        answersCount: 1,
        error: null,
      }),
    ).toBe("ready");

    expect(
      resolveLinearPageViewState({
        issuesSupported: true,
        environmentsReady: true,
        linearTracker: null,
        isPending: false,
        answersCount: 2,
        error: null,
      }),
    ).toBe("no-team");
  });

  it("prunes proven non-Linear environments once a Linear environment is known", () => {
    const local = EnvironmentId.make("local");
    const air = EnvironmentId.make("air");
    expect(selectLinearEnvironmentIds([air, local], new Set([local]), new Set([air]))).toEqual([
      local,
    ]);
    expect(selectLinearEnvironmentIds([air, local], new Set(), new Set([air]))).toEqual([
      air,
      local,
    ]);
  });

  it("skips environments without Linear configured or not connected, while keeping backward compatibility for older servers", () => {
    const local = EnvironmentId.make("local");
    const air = EnvironmentId.make("air");
    const legacy = EnvironmentId.make("legacy");

    expect(
      selectLinearEnvironmentCandidates(
        [
          {
            environmentId: local,
            issuesSupported: true,
            linearConfigured: true,
            connectionPhase: "connected",
          },
          {
            environmentId: air,
            issuesSupported: true,
            linearConfigured: false,
            connectionPhase: "connected",
          },
        ],
        new Set(),
        new Set(),
      ),
    ).toEqual({
      environmentIds: [local],
      anyConnecting: false,
      allExplicitlyUnconfigured: false,
    });

    // Sleeping / reconnecting / offline remote machines are skipped even if older server omits linearConfigured.
    expect(
      selectLinearEnvironmentCandidates(
        [
          {
            environmentId: local,
            issuesSupported: true,
            linearConfigured: true,
            connectionPhase: "connected",
          },
          {
            environmentId: air,
            issuesSupported: true,
            linearConfigured: undefined,
            connectionPhase: "reconnecting",
          },
          {
            environmentId: legacy,
            issuesSupported: true,
            linearConfigured: undefined,
            connectionPhase: "offline",
          },
        ],
        new Set(),
        new Set(),
      ),
    ).toEqual({
      environmentIds: [local],
      anyConnecting: false,
      allExplicitlyUnconfigured: false,
    });

    // Connected older server (linearConfigured omitted) remains queryable until proven non-Linear.
    expect(
      selectLinearEnvironmentCandidates(
        [
          {
            environmentId: local,
            issuesSupported: true,
            linearConfigured: true,
            connectionPhase: "connected",
          },
          {
            environmentId: legacy,
            issuesSupported: true,
            linearConfigured: undefined,
            connectionPhase: "connected",
          },
        ],
        new Set(),
        new Set(),
      ),
    ).toEqual({
      environmentIds: [local, legacy],
      anyConnecting: false,
      allExplicitlyUnconfigured: false,
    });

    // When all capable environments explicitly report linearConfigured === false, resolve to unconfigured immediately.
    const noneConfigured = selectLinearEnvironmentCandidates(
      [
        {
          environmentId: local,
          issuesSupported: true,
          linearConfigured: false,
          connectionPhase: "connected",
        },
        {
          environmentId: air,
          issuesSupported: true,
          linearConfigured: false,
          connectionPhase: "connected",
        },
      ],
      new Set(),
      new Set(),
    );
    expect(noneConfigured).toEqual({
      environmentIds: [],
      anyConnecting: false,
      allExplicitlyUnconfigured: true,
    });
    expect(
      resolveLinearPageViewState({
        issuesSupported: true,
        environmentsReady: true,
        linearTracker: null,
        isPending: false,
        answersCount: 0,
        error: null,
        anyConnecting: noneConfigured.anyConnecting,
        allExplicitlyUnconfigured: noneConfigured.allExplicitlyUnconfigured,
      }),
    ).toBe("unconfigured");

    // While a Linear-capable environment is still connecting, stay in loading rather than flashing no-team.
    const connecting = selectLinearEnvironmentCandidates(
      [
        {
          environmentId: local,
          issuesSupported: true,
          linearConfigured: true,
          connectionPhase: "connecting",
        },
      ],
      new Set(),
      new Set(),
    );
    expect(connecting.anyConnecting).toBe(true);
    expect(
      resolveLinearPageViewState({
        issuesSupported: true,
        environmentsReady: true,
        linearTracker: null,
        isPending: false,
        answersCount: 0,
        error: null,
        anyConnecting: connecting.anyConnecting,
        allExplicitlyUnconfigured: connecting.allExplicitlyUnconfigured,
      }),
    ).toBe("loading");
  });

  it("filters by started, high priority, team scope, and linked threads, and steps selection", () => {
    const urgentStarted = {
      ...makeEntry({
        key: "APP-1",
        displayKey: "APP-1",
        scope: "APP",
        priority: 1,
        state: { category: "open", name: "In Progress", workflowType: "started" },
      }),
      environmentId: env,
    };
    const lowTodo = {
      ...makeEntry({
        key: "WEB-2",
        displayKey: "WEB-2",
        scope: "WEB",
        priority: 4,
        state: { category: "open", name: "Todo", workflowType: "unstarted" },
      }),
      environmentId: env,
    };
    const linkedThread = {
      environmentId: env,
      id: ThreadId.make("thread-1"),
      title: "Fix APP-1",
      archivedAt: null,
      updatedAt: "2026-10-05T00:00:00.000Z",
      issues: [
        {
          projectId: ProjectId.make("demo-app"),
          tracker: LINEAR,
          host: "linear.app",
          scope: "APP",
          key: "APP-1",
          url: "https://linear.app/acme/issue/APP-1",
          displayKey: "APP-1",
          title: "Fix crash",
          source: "manual",
        },
      ],
      linkedPullRequest: { repository: "acme/app", number: 42 },
    } as unknown as EnvironmentThreadShell;

    const threadIndex = indexThreadsByIssue([linkedThread]);
    expect(
      applyLinearQuickFilters(
        [urgentStarted, lowTodo],
        {
          ...EMPTY_LINEAR_QUICK_FILTERS,
          onlyStarted: true,
          highPriorityOnly: true,
          linkedOnly: true,
          scope: "APP",
        },
        threadIndex,
      ).map((row) => row.displayKey),
    ).toEqual(["APP-1"]);

    expect(stepLinearSelectionIndex(3, -1, 1)).toBe(0);
    expect(stepLinearSelectionIndex(3, 0, 1)).toBe(1);
    expect(stepLinearSelectionIndex(3, 2, 1)).toBe(2);
    expect(stepLinearSelectionIndex(3, 0, -1)).toBe(0);
  });
});
