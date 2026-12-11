import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { issueEntryKey, type IssueListTarget } from "@t3tools/client-runtime/state/issues";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  IssueInvolvement,
  IssueListCursors,
  IssueListEntry,
  IssueListInput,
  IssueListResult,
  IssueListState,
  IssuePriority,
  IssueScopeRef,
  IssueTrackerSummary,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";

import {
  boundIssueFilterText,
  normalizeIssueListState,
  normalizeIssueListWho,
  type LinearMyIssuesScope,
} from "./issueListPreferences";
import type { IssuesSearch } from "./IssuesPage";

const LINEAR_TRACKER_KIND = "linear";
const LINEAR_TRACKER_HOST = "linear.app";

const BACKLOG_STATE_PATTERN = /\bbacklog\b|待排期/i;
const STARTED_STATE_PATTERN =
  /\b(?:progress|doing|active|review|test|testing|qa)\b|进行中|评审|测试/i;
const CLOSED_WORKFLOW_TYPES = new Set(["completed", "canceled", "duplicate"]);

type LinearIssueSectionKind = "active" | "backlog" | "completed";

export type LinearPageViewState =
  | "unsupported"
  | "loading"
  | "error"
  | "no-team"
  | "unconfigured"
  | "ready";

export interface LinearContinuationTarget {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly input: IssueListInput;
  readonly cursors: IssueListCursors;
}

export interface LinearScopeTarget extends IssueScopeRef {
  readonly environmentId: EnvironmentId;
  readonly host: string;
}

export interface MergedLinearIssues {
  readonly tracker: IssueTrackerSummary | null;
  readonly active: ReadonlyArray<EnvironmentIssueEntry>;
  readonly backlog: ReadonlyArray<EnvironmentIssueEntry>;
  readonly completed: ReadonlyArray<EnvironmentIssueEntry>;
  readonly scopes: ReadonlyArray<LinearScopeTarget>;
  readonly linearEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly nonLinearEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly errors: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectTitle: string;
    readonly message: string;
  }>;
  readonly continuations: ReadonlyArray<LinearContinuationTarget>;
}

export interface LinearQuickFilters {
  readonly onlyStarted: boolean;
  readonly highPriorityOnly: boolean;
  readonly linkedOnly: boolean;
  readonly scope: string | null;
}

export const EMPTY_LINEAR_QUICK_FILTERS: LinearQuickFilters = {
  onlyStarted: false,
  highPriorityOnly: false,
  linkedOnly: false,
  scope: null,
};

export interface IssueLinkedThreadSummary {
  readonly count: number;
  readonly primaryThread: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
  };
  readonly hasPullRequest: boolean;
}

// The router reads a bare `key=42` as a number.
const bounded = (value: unknown): string | undefined => {
  const text = typeof value === "number" ? String(value) : value;
  const trimmed = typeof text === "string" ? text.trim() : "";
  return trimmed ? boundIssueFilterText(trimmed) || undefined : undefined;
};

// Every optional key is an own key, even when undefined: the router lays these over the parent
// route's unvalidated search, where a key left out would keep its raw value.
export const issuesSearchFromUrl = (raw: Record<string, unknown>): IssuesSearch => ({
  who: normalizeIssueListWho(raw.who),
  status: normalizeIssueListState(raw.status),
  q: bounded(raw.q),
  selectedEnvironmentId: bounded(raw.selectedEnvironmentId) as EnvironmentId | undefined,
  selectedProjectId: bounded(raw.selectedProjectId) as ProjectId | undefined,
  selectedHost: bounded(raw.selectedHost),
  tracker: bounded(raw.tracker),
  scope: bounded(raw.scope),
  key: bounded(raw.key),
});

function involvementsForScope(who: LinearMyIssuesScope): ReadonlyArray<IssueInvolvement> {
  switch (who) {
    case "assigned":
      return ["assigned"];
    case "authored":
      return ["authored"];
    case "all":
      // Union of the viewer's own slices — never `involvement: "all"`, which pulls unrelated team issues.
      return ["assigned", "authored", "mentioned"];
  }
}

export interface LinearEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  readonly issuesSupported: boolean;
  /**
   * Explicit server-reported Linear credential presence.
   * `true` = Linear is configured, `false` = not configured, `undefined` = older server.
   */
  readonly linearConfigured?: boolean | undefined;
  /** Connection phase; omitted in legacy test fixtures where environments are assumed connected. */
  readonly connectionPhase?: EnvironmentConnectionPhase | undefined;
}

export interface SelectedLinearEnvironments {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  /** True when at least one capable environment that might host Linear is still connecting. */
  readonly anyConnecting: boolean;
  /** True when every capable environment explicitly reports that Linear is not configured. */
  readonly allExplicitlyUnconfigured: boolean;
}

const CONNECTING_PHASES: ReadonlySet<EnvironmentConnectionPhase> = new Set([
  "available",
  "connecting",
]);

/**
 * Selects reachable environments eligible for Linear queries: skips `linearConfigured === false`
 * and non-connected remotes, while falling back to runtime discovery on older servers.
 */
export function selectLinearEnvironmentCandidates(
  candidates: ReadonlyArray<LinearEnvironmentCandidate>,
  knownLinearEnvIds: ReadonlySet<EnvironmentId>,
  knownNonLinearEnvIds: ReadonlySet<EnvironmentId>,
): SelectedLinearEnvironments {
  const capable = candidates.filter((candidate) => candidate.issuesSupported);
  const reachable = capable.filter(
    (candidate) =>
      candidate.connectionPhase === undefined || candidate.connectionPhase === "connected",
  );
  const eligible = reachable.filter((candidate) => candidate.linearConfigured !== false);
  const hasKnownLinear = eligible.some(
    (candidate) =>
      candidate.linearConfigured === true || knownLinearEnvIds.has(candidate.environmentId),
  );
  const environmentIds = (
    hasKnownLinear
      ? eligible.filter(
          (candidate) =>
            candidate.linearConfigured === true ||
            !knownNonLinearEnvIds.has(candidate.environmentId),
        )
      : eligible
  ).map((candidate) => candidate.environmentId);

  const anyConnecting = capable.some(
    (candidate) =>
      candidate.linearConfigured !== false &&
      candidate.connectionPhase !== undefined &&
      CONNECTING_PHASES.has(candidate.connectionPhase),
  );
  const allExplicitlyUnconfigured =
    capable.length > 0 &&
    environmentIds.length === 0 &&
    !anyConnecting &&
    capable.every((candidate) => candidate.linearConfigured === false);

  return {
    environmentIds,
    anyConnecting,
    allExplicitlyUnconfigured,
  };
}

/**
 * Skips environments already proven not to have Linear bound once at least one Linear environment
 * is known, avoiding wasted remote RPCs on tab switches, searches, and lazy Completed loads.
 */
export function selectLinearEnvironmentIds(
  capableEnvironmentIds: ReadonlyArray<EnvironmentId>,
  knownLinearEnvIds: ReadonlySet<EnvironmentId>,
  knownNonLinearEnvIds: ReadonlySet<EnvironmentId>,
): ReadonlyArray<EnvironmentId> {
  return selectLinearEnvironmentCandidates(
    capableEnvironmentIds.map((environmentId) => ({ environmentId, issuesSupported: true })),
    knownLinearEnvIds,
    knownNonLinearEnvIds,
  ).environmentIds;
}

/**
 * Builds Linear-only list targets locked to `linear.app` so the server skips every GitHub/GitLab
 * repository and never fetches unrelated team-wide issues.
 */
export function linearIssueListTargets(
  environmentIds: ReadonlyArray<EnvironmentId>,
  options: {
    readonly who: LinearMyIssuesScope;
    readonly state: IssueListState;
    readonly query?: string | undefined;
    readonly limit: number;
  },
): ReadonlyArray<IssueListTarget> {
  const query = options.query?.trim();
  const involvements = involvementsForScope(options.who);
  return environmentIds.flatMap((environmentId) =>
    involvements.map((involvement) => ({
      environmentId,
      input: {
        host: LINEAR_TRACKER_HOST,
        state: options.state,
        involvement,
        limit: options.limit,
        ...(query ? { query } : {}),
      } satisfies IssueListInput,
    })),
  );
}

/**
 * Decides what top-level state the Linear page should show.
 * Never shows "no-team" or "unconfigured" while any environment is still pending and no
 * configured Linear tracker has answered yet.
 */
export function resolveLinearPageViewState(input: {
  readonly issuesSupported: boolean;
  readonly environmentsReady?: boolean;
  readonly linearTracker: IssueTrackerSummary | null;
  readonly isPending: boolean;
  readonly answersCount: number;
  readonly error: string | null;
  readonly anyConnecting?: boolean;
  readonly allExplicitlyUnconfigured?: boolean;
}): LinearPageViewState {
  if (!input.issuesSupported) {
    return input.environmentsReady === false ? "loading" : "unsupported";
  }
  if (input.linearTracker !== null) {
    if (input.linearTracker.configured) return "ready";
    return input.isPending ? "loading" : "unconfigured";
  }
  if (input.isPending || input.environmentsReady === false || input.anyConnecting === true) {
    return "loading";
  }
  if (input.allExplicitlyUnconfigured === true) {
    return "unconfigured";
  }
  if (input.answersCount === 0 && input.error !== null) {
    return "error";
  }
  return "no-team";
}

/** Linear priority rank: Urgent (1) -> High (2) -> Medium (3) -> Low (4) -> None (0 / unknown). */
function linearPriorityRank(priority: IssuePriority | undefined): number {
  switch (priority) {
    case 1:
      return 0;
    case 2:
      return 1;
    case 3:
      return 2;
    case 4:
      return 3;
    default:
      return 4;
  }
}

export function classifyLinearIssueSection(
  entry: Pick<EnvironmentIssueEntry, "state">,
): LinearIssueSectionKind {
  const workflowType = entry.state.workflowType;
  if (
    entry.state.category === "closed" ||
    (workflowType !== undefined && CLOSED_WORKFLOW_TYPES.has(workflowType))
  ) {
    return "completed";
  }
  if (
    workflowType === "backlog" ||
    (workflowType === undefined && BACKLOG_STATE_PATTERN.test(entry.state.name))
  ) {
    return "backlog";
  }
  return "active";
}

export function isLinearIssueStarted(entry: Pick<EnvironmentIssueEntry, "state">): boolean {
  if (entry.state.category === "closed") return false;
  if (entry.state.workflowType === "started") return true;
  if (entry.state.workflowType !== undefined) return false;
  return STARTED_STATE_PATTERN.test(entry.state.name);
}

export function isLinearHighPriority(priority: IssuePriority | undefined): boolean {
  return priority === 1 || priority === 2;
}

export function compareLinearIssues(
  left: Pick<EnvironmentIssueEntry, "priority" | "updatedAt" | "displayKey">,
  right: Pick<EnvironmentIssueEntry, "priority" | "updatedAt" | "displayKey">,
): number {
  const priorityDiff = linearPriorityRank(left.priority) - linearPriorityRank(right.priority);
  if (priorityDiff !== 0) return priorityDiff;
  const leftTime = Date.parse(left.updatedAt);
  const rightTime = Date.parse(right.updatedAt);
  const safeLeft = Number.isNaN(leftTime) ? Number.NEGATIVE_INFINITY : leftTime;
  const safeRight = Number.isNaN(rightTime) ? Number.NEGATIVE_INFINITY : rightTime;
  if (safeLeft !== safeRight) return safeRight - safeLeft;
  return left.displayKey.localeCompare(right.displayKey);
}

function linearCursorsOnly(cursors: IssueListCursors): IssueListCursors {
  return Object.fromEntries(
    Object.entries(cursors).filter(([key]) =>
      key.toLowerCase().startsWith(`${LINEAR_TRACKER_HOST} `),
    ),
  );
}

function linearTargetKey(target: IssueListTarget): string {
  return JSON.stringify([target.environmentId, target.input]);
}

function resolveTargetForAnswer(
  targets: ReadonlyArray<IssueListTarget>,
  environmentId: EnvironmentId,
  occurrenceIndex: number,
): IssueListTarget | undefined {
  let seen = 0;
  for (const target of targets) {
    if (target.environmentId !== environmentId) continue;
    if (seen === occurrenceIndex) return target;
    seen += 1;
  }
  return undefined;
}

/**
 * Merges one or more Linear-locked answers (plus any loaded continuation pages) into Linear's
 * three My Issues sections: Active, Backlog, and Completed, each sorted by Priority then Updated.
 */
export function mergeLinearIssueAnswers(
  targets: ReadonlyArray<IssueListTarget>,
  answers: ReadonlyArray<readonly [EnvironmentId, IssueListResult]>,
  extraPages: ReadonlyMap<
    string,
    {
      readonly entries: ReadonlyArray<EnvironmentIssueEntry>;
      readonly nextCursors: IssueListCursors;
    }
  >,
  query: string,
  targetAnswers?: ReadonlyArray<readonly [IssueListTarget, IssueListResult]>,
): MergedLinearIssues {
  const needle = query.trim().toLowerCase();
  let tracker: IssueTrackerSummary | null = null;
  const byKey = new Map<string, EnvironmentIssueEntry>();
  const scopesByKey = new Map<string, LinearScopeTarget>();
  const linearEnvironmentIds = new Set<EnvironmentId>();
  const nonLinearEnvironmentIds = new Set<EnvironmentId>();
  const errors: Array<{
    readonly environmentId: EnvironmentId;
    readonly projectTitle: string;
    readonly message: string;
  }> = [];
  const seenErrors = new Set<string>();
  const continuations: LinearContinuationTarget[] = [];

  const envOccurrence = new Map<EnvironmentId, number>();
  const pairs: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly answer: IssueListResult;
    readonly target: IssueListTarget | undefined;
  }> =
    targetAnswers !== undefined
      ? targetAnswers.map(([target, answer]) => ({
          environmentId: target.environmentId,
          answer,
          target,
        }))
      : answers.map(([environmentId, answer]) => {
          const occurrence = envOccurrence.get(environmentId) ?? 0;
          envOccurrence.set(environmentId, occurrence + 1);
          return {
            environmentId,
            answer,
            target: resolveTargetForAnswer(targets, environmentId, occurrence),
          };
        });

  const recordScope = (scope: LinearScopeTarget) => {
    const scopeKey = `${scope.environmentId}\u0000${scope.host.toLowerCase()}\u0000${scope.scope.toLowerCase()}`;
    if (!scopesByKey.has(scopeKey)) scopesByKey.set(scopeKey, scope);
  };

  for (const { environmentId, answer, target } of pairs) {
    const linearTracker = answer.trackers.find(
      (candidate) => candidate.tracker === LINEAR_TRACKER_KIND,
    );
    if (linearTracker !== undefined) {
      linearEnvironmentIds.add(environmentId);
      nonLinearEnvironmentIds.delete(environmentId);
      if (tracker === null || (!tracker.configured && linearTracker.configured)) {
        tracker = linearTracker;
      }
    } else if (!linearEnvironmentIds.has(environmentId)) {
      nonLinearEnvironmentIds.add(environmentId);
    }

    for (const scope of answer.scopes ?? []) {
      if (scope.tracker !== LINEAR_TRACKER_KIND) continue;
      recordScope({
        ...scope,
        host: scope.host ?? LINEAR_TRACKER_HOST,
        environmentId,
      });
    }

    const canSearchRemotely = linearTracker?.capabilities?.search === true;
    const addEntry = (entry: EnvironmentIssueEntry) => {
      if (entry.tracker !== LINEAR_TRACKER_KIND) return;
      recordScope({
        environmentId: entry.environmentId,
        projectId: entry.projectId,
        tracker: entry.tracker,
        host: entry.host,
        scope: entry.scope,
      });
      if (
        needle.length > 0 &&
        !canSearchRemotely &&
        !entry.title.toLowerCase().includes(needle) &&
        !entry.displayKey.toLowerCase().includes(needle)
      ) {
        return;
      }
      const dedupeKey = `${entry.environmentId}\u0000${issueEntryKey(entry)}`;
      if (!byKey.has(dedupeKey)) {
        byKey.set(dedupeKey, entry);
      }
    };

    for (const entry of answer.entries) {
      addEntry({ ...entry, environmentId });
    }

    if (target) {
      const targetKey = linearTargetKey(target);
      const extra = extraPages.get(targetKey);
      if (extra) {
        for (const entry of extra.entries) {
          addEntry(entry);
        }
      }
      const cursors = linearCursorsOnly(extra ? extra.nextCursors : answer.nextCursors);
      if (Object.keys(cursors).length > 0) {
        continuations.push({
          key: targetKey,
          environmentId,
          input: target.input,
          cursors,
        });
      }
    }

    for (const error of answer.errors) {
      const errorKey = `${environmentId}\u0000${error.projectTitle}\u0000${error.message}`;
      if (seenErrors.has(errorKey)) continue;
      seenErrors.add(errorKey);
      errors.push({ environmentId, projectTitle: error.projectTitle, message: error.message });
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

  const scopes = [...scopesByKey.values()].sort((a, b) => a.scope.localeCompare(b.scope));

  return {
    tracker,
    active,
    backlog,
    completed,
    scopes,
    linearEnvironmentIds,
    nonLinearEnvironmentIds,
    errors,
    continuations,
  };
}

/** Stable lookup key matching a thread's `ThreadIssueLink` against a list row in the same environment. */
export function issueThreadLookupKey(input: {
  readonly environmentId: EnvironmentId;
  readonly tracker: string;
  readonly host?: string | undefined;
  readonly scope: string;
  readonly key: string;
}): string {
  return [
    input.environmentId,
    input.tracker.toLowerCase(),
    (input.host ?? LINEAR_TRACKER_HOST).toLowerCase(),
    input.scope.toLowerCase(),
    input.key.toLowerCase(),
  ].join("\u0000");
}

function threadUpdatedAtMs(thread: Pick<EnvironmentThreadShell, "updatedAt">): number {
  const value = thread.updatedAt as unknown;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof value === "object" && value !== null && "epochMillis" in value) {
    const epoch = (value as { readonly epochMillis?: unknown }).epochMillis;
    return typeof epoch === "number" ? epoch : 0;
  }
  return 0;
}

/** Indexes visible Z3 Code threads by linked Linear issue without issuing any RPC calls. */
export function indexThreadsByIssue(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyMap<string, IssueLinkedThreadSummary> {
  const grouped = new Map<string, Array<EnvironmentThreadShell>>();
  for (const thread of threads) {
    if (thread.archivedAt !== null || !thread.issues?.length) continue;
    for (const issue of thread.issues) {
      if (issue.tracker !== LINEAR_TRACKER_KIND) continue;
      const lookup = issueThreadLookupKey({
        environmentId: thread.environmentId,
        tracker: issue.tracker,
        host: issue.host,
        scope: issue.scope,
        key: issue.key,
      });
      const existing = grouped.get(lookup);
      if (existing === undefined) grouped.set(lookup, [thread]);
      else if (!existing.some((candidate) => candidate.id === thread.id)) existing.push(thread);
    }
  }
  const index = new Map<string, IssueLinkedThreadSummary>();
  for (const [lookup, matches] of grouped) {
    matches.sort((a, b) => threadUpdatedAtMs(b) - threadUpdatedAtMs(a));
    const primary = matches[0];
    if (primary === undefined) continue;
    const hasPullRequest = matches.some(
      (candidate) =>
        candidate.linkedPullRequest != null ||
        candidate.branchPullRequest != null ||
        (candidate.pullRequests?.length ?? 0) > 0,
    );
    index.set(lookup, {
      count: matches.length,
      primaryThread: {
        environmentId: primary.environmentId,
        threadId: primary.id,
        title: primary.title,
      },
      hasPullRequest,
    });
  }
  return index;
}

export function hasActiveLinearQuickFilters(filters: LinearQuickFilters): boolean {
  return (
    filters.onlyStarted || filters.highPriorityOnly || filters.linkedOnly || filters.scope !== null
  );
}

export function applyLinearQuickFilters(
  rows: ReadonlyArray<EnvironmentIssueEntry>,
  filters: LinearQuickFilters,
  threadsByIssue: ReadonlyMap<string, IssueLinkedThreadSummary>,
): ReadonlyArray<EnvironmentIssueEntry> {
  if (!hasActiveLinearQuickFilters(filters)) return rows;
  const scopeLower = filters.scope?.toLowerCase() ?? null;
  return rows.filter((row) => {
    if (filters.onlyStarted && !isLinearIssueStarted(row)) return false;
    if (filters.highPriorityOnly && !isLinearHighPriority(row.priority)) return false;
    if (scopeLower !== null && row.scope.toLowerCase() !== scopeLower) return false;
    if (filters.linkedOnly && !threadsByIssue.has(issueThreadLookupKey(row))) return false;
    return true;
  });
}

export function stepLinearSelectionIndex(
  count: number,
  currentIndex: number,
  direction: 1 | -1,
): number {
  if (count <= 0) return -1;
  if (currentIndex < 0) return direction > 0 ? 0 : count - 1;
  return Math.max(0, Math.min(count - 1, currentIndex + direction));
}

export function buildLinearIssueThreadPrompt(
  issue: Pick<IssueListEntry, "displayKey" | "title" | "url">,
): string {
  return `${issue.displayKey}: ${issue.title}\n${issue.url}\n\n`;
}
