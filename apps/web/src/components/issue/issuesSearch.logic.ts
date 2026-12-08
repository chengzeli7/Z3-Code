import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { issueEntryKey, type IssueListTarget } from "@t3tools/client-runtime/state/issues";
import type {
  EnvironmentId,
  IssueInvolvement,
  IssueListCursors,
  IssueListInput,
  IssueListResult,
  IssueListState,
  IssuePriority,
  IssueTrackerSummary,
  ProjectId,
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
const CLOSED_WORKFLOW_TYPES = new Set(["completed", "canceled", "duplicate"]);

export type LinearIssueSectionKind = "active" | "backlog" | "completed";

export interface LinearContinuationTarget {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly input: IssueListInput;
  readonly cursors: IssueListCursors;
}

export interface MergedLinearIssues {
  readonly tracker: IssueTrackerSummary | null;
  readonly active: ReadonlyArray<EnvironmentIssueEntry>;
  readonly backlog: ReadonlyArray<EnvironmentIssueEntry>;
  readonly completed: ReadonlyArray<EnvironmentIssueEntry>;
  readonly errors: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectTitle: string;
    readonly message: string;
  }>;
  readonly continuations: ReadonlyArray<LinearContinuationTarget>;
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
): MergedLinearIssues {
  const needle = query.trim().toLowerCase();
  let tracker: IssueTrackerSummary | null = null;
  const byKey = new Map<string, EnvironmentIssueEntry>();
  const errors: Array<{
    readonly environmentId: EnvironmentId;
    readonly projectTitle: string;
    readonly message: string;
  }> = [];
  const seenErrors = new Set<string>();
  const continuations: LinearContinuationTarget[] = [];

  for (let index = 0; index < answers.length; index += 1) {
    const answerPair = answers[index];
    if (!answerPair) continue;
    const [environmentId, answer] = answerPair;
    const target = targets[index];

    const linearTracker = answer.trackers.find(
      (candidate) => candidate.tracker === LINEAR_TRACKER_KIND,
    );
    if (linearTracker !== undefined) {
      if (tracker === null || (!tracker.configured && linearTracker.configured)) {
        tracker = linearTracker;
      }
    }

    const canSearchRemotely = linearTracker?.capabilities?.search === true;
    const addEntry = (entry: EnvironmentIssueEntry) => {
      if (entry.tracker !== LINEAR_TRACKER_KIND) return;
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

  return { tracker, active, backlog, completed, errors, continuations };
}
