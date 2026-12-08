import type { IssueListState } from "@t3tools/contracts";

/**
 * Which personal slice of Linear issues to show:
 * - `"assigned"`: issues assigned to the viewer (default)
 * - `"authored"`: issues created by the viewer
 * - `"all"`: all issues involving the viewer (assigned, created, or subscribed)
 */
export type LinearMyIssuesScope = "assigned" | "authored" | "all";

/**
 * What the Linear issues page remembers between visits; the selection in the URL is not part of it.
 * `who` and `status` rather than `involvement` and `state`: the router merges every route's
 * search into one type for `navigate`, and sharing the pull-request page's key names would widen
 * its own literal unions with this page's values.
 */
export interface IssueListPreferences {
  readonly who: LinearMyIssuesScope;
  readonly status: IssueListState;
  readonly q?: string | undefined;
}

const DEFAULT_ISSUE_LIST_PREFERENCES = {
  who: "assigned",
  status: "open",
} as const satisfies IssueListPreferences;

const STORAGE_KEY = "t3.linearIssues.preferences";

const TEXT_MAX = 200;
const filterTextGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function normalizeIssueListWho(who: unknown): LinearMyIssuesScope {
  return who === "authored" || who === "all" ? who : "assigned";
}

export function normalizeIssueListState(status: unknown): IssueListState {
  return status === "closed" || status === "all" ? status : "open";
}

export function boundIssueFilterText(value: string): string {
  if (value.length <= TEXT_MAX) return value;
  // Cut between grapheme clusters so a flag or joined emoji is never left half drawn.
  let end = 0;
  for (const { index, segment } of filterTextGraphemes.segment(value)) {
    if (index + segment.length > TEXT_MAX) break;
    end = index + segment.length;
  }
  return value.slice(0, end);
}

type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

function storage(): PreferenceStorage | undefined {
  return typeof window === "undefined" ? undefined : window.localStorage;
}

export function readIssueListPreferences(): IssueListPreferences {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_ISSUE_LIST_PREFERENCES;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return DEFAULT_ISSUE_LIST_PREFERENCES;
    }
    const record = parsed as Record<string, unknown>;
    return {
      who: normalizeIssueListWho(record.who),
      status: normalizeIssueListState(record.status),
    };
  } catch {
    return DEFAULT_ISSUE_LIST_PREFERENCES;
  }
}

export function writeIssueListPreferences(preferences: IssueListPreferences): void {
  try {
    storage()?.setItem(
      STORAGE_KEY,
      JSON.stringify({
        who: normalizeIssueListWho(preferences.who),
        status: normalizeIssueListState(preferences.status),
      }),
    );
  } catch {
    // Storage can be full or forbidden; the page still works with defaults.
  }
}
