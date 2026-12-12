const GUAGUA_CONTROL_PROJECT_DIR_NAMES = new Set([".z3-code-dot", ".ze-code-dot"]);
const GUAGUA_CONTROL_PROJECT_TITLES = new Set(["Z3 Dot", "Ze Dot"]);

export type GuaguaProjectLike = {
  readonly id?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
};

export type GuaguaTimestampLike =
  | string
  | Date
  | { readonly epochMilliseconds: number }
  | { readonly epochMillis: number }
  | null
  | undefined;

export type GuaguaThreadOriginFields = {
  readonly createdBy?: string | null | undefined;
  readonly creationSource?: string | null | undefined;
  readonly originScheduledTaskId?: string | null | undefined;
  readonly workflowRun?: unknown;
};

export type GuaguaThreadLike = GuaguaThreadOriginFields & {
  readonly id?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly pinnedAt?: GuaguaTimestampLike;
  readonly archivedAt?: GuaguaTimestampLike;
  readonly settledOverride?: string | null | undefined;
  readonly settledAt?: GuaguaTimestampLike;
  readonly handoff?: { readonly state?: string | null | undefined } | null | undefined;
  readonly delegatedFrom?: unknown;
  readonly lineage?:
    | { readonly relationshipToParent?: string | null | undefined }
    | null
    | undefined;
  /** Client runtime shells wrap raw creation metadata under `source`. */
  readonly source?: GuaguaThreadOriginFields | null | undefined;
};

/**
 * Authoritative manager role identity resolved from stable project and thread IDs
 * (for example `<workspaceRoot>/state/main_thread.json`).
 */
export type GuaguaManagerIdentity = {
  readonly projectId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
};

export type ThreadPullRequestLinkEligibility =
  | { readonly eligible: true }
  | { readonly eligible: false; readonly reason: "guagua-manager" };

export type ThreadPullRequestWatchIneligibilityReason =
  | "provider-native-subagent"
  | "guagua-manager"
  | "subagent"
  | "moved"
  | "departing"
  | "archived"
  | "settled";

export type ThreadPullRequestWatchEligibility =
  | { readonly eligible: true }
  | {
      readonly eligible: false;
      readonly reason: ThreadPullRequestWatchIneligibilityReason;
      /** False only for transient `departing`, where an active watch waits for handoff outcome. */
      readonly endsWatch: boolean;
    };

const USER_CHAT_CREATION_SOURCES = new Set(["web", "desktop", "cli"]);

function isUserCreatedGuaguaChatThread(thread: GuaguaThreadLike): boolean {
  const originScheduledTaskId =
    thread.originScheduledTaskId ?? thread.source?.originScheduledTaskId ?? null;
  if (typeof originScheduledTaskId === "string" && originScheduledTaskId.trim().length > 0) {
    return false;
  }
  const workflowRun = thread.workflowRun ?? thread.source?.workflowRun ?? null;
  if (workflowRun != null) {
    return false;
  }
  const createdBy = thread.createdBy ?? thread.source?.createdBy ?? null;
  if (createdBy !== "user") {
    return false;
  }
  const creationSource = thread.creationSource ?? thread.source?.creationSource ?? null;
  return creationSource == null || USER_CHAT_CREATION_SOURCES.has(creationSource);
}

function hasTimestampValue(value: GuaguaTimestampLike): boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  if (typeof value === "object") {
    if ("epochMilliseconds" in value) return Number.isFinite(value.epochMilliseconds);
    if ("epochMillis" in value) return Number.isFinite(value.epochMillis);
  }
  return false;
}

function workspaceRootBasename(workspaceRoot: string | null | undefined): string | null {
  if (typeof workspaceRoot !== "string") return null;
  const trimmed = workspaceRoot.trim().replace(/[\\/]+$/, "");
  if (trimmed.length === 0) return null;
  const lastSeparator = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const basename = lastSeparator === -1 ? trimmed : trimmed.slice(lastSeparator + 1);
  return basename.length > 0 ? basename : null;
}

export function isGuaguaControlProject(project: GuaguaProjectLike | null | undefined): boolean {
  if (project == null) return false;
  const basename = workspaceRootBasename(project.workspaceRoot);
  if (basename !== null && GUAGUA_CONTROL_PROJECT_DIR_NAMES.has(basename)) {
    return true;
  }
  const title = project.title?.trim();
  return title !== undefined && GUAGUA_CONTROL_PROJECT_TITLES.has(title);
}

/**
 * Identifies any delegated child thread: local subagents as well as cross-machine delegated
 * threads carrying `delegatedFrom` (whose local `lineage.relationshipToParent` is null).
 * Normal user forks (`relationshipToParent === "fork"`, `delegatedFrom == null`) return false.
 */
export function isDelegatedThread(
  thread: Pick<GuaguaThreadLike, "lineage" | "delegatedFrom"> | null | undefined,
): boolean {
  if (thread == null) return false;
  return thread.lineage?.relationshipToParent === "subagent" || thread.delegatedFrom != null;
}

function trimmedNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Identifies the pinned primary Guagua / manager thread inside the Z3 Dot (or legacy Ze Dot)
 * control project. Stable project and thread IDs (`managerIdentity`) take precedence over title
 * keywords; title matching is kept only as initial/legacy compatibility fallback when no stable
 * manager thread ID is active. Unpinned ops/scheduled threads and delegated children are excluded.
 */
export function isGuaguaManagerThread(input: {
  readonly project: GuaguaProjectLike | null | undefined;
  readonly thread: GuaguaThreadLike | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
}): boolean {
  if (input.thread == null) return false;
  if (isDelegatedThread(input.thread)) return false;
  if (!hasTimestampValue(input.thread.pinnedAt)) {
    return false;
  }
  const stableProjectId = trimmedNonEmpty(input.managerIdentity?.projectId);
  const stableThreadId = trimmedNonEmpty(input.managerIdentity?.threadId);
  const threadProjectId =
    trimmedNonEmpty(input.thread.projectId) ??
    trimmedNonEmpty(input.project?.id) ??
    trimmedNonEmpty(input.project?.projectId);
  const isControlProject =
    isGuaguaControlProject(input.project) ||
    (stableProjectId !== null && threadProjectId !== null && threadProjectId === stableProjectId);
  if (!isControlProject) return false;
  if (stableThreadId !== null) {
    if (
      stableProjectId !== null &&
      threadProjectId !== null &&
      threadProjectId !== stableProjectId
    ) {
      return false;
    }
    return trimmedNonEmpty(input.thread.id) === stableThreadId;
  }
  const title = input.thread.title ?? "";
  return title.includes("呱呱") || title.includes("总管");
}

/**
 * Unified eligibility check for linking or syncing pull requests onto a thread.
 */
export function evaluateThreadPullRequestLinkEligibility(input: {
  readonly project: GuaguaProjectLike | null | undefined;
  readonly thread: GuaguaThreadLike | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
}): ThreadPullRequestLinkEligibility {
  if (isGuaguaManagerThread(input)) {
    return { eligible: false, reason: "guagua-manager" };
  }
  return { eligible: true };
}

/**
 * Unified eligibility check for starting, holding, sweeping, or waking on pull request watches.
 * Shared across watch start, thread identity mutations (pin/rename), reactor sweeps, and final
 * wake dispatch. Explicit unwatch (`watching: false`) remains allowed regardless of eligibility.
 */
export function evaluateThreadPullRequestWatchEligibility(input: {
  readonly project: GuaguaProjectLike | null | undefined;
  readonly thread: GuaguaThreadLike | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
}): ThreadPullRequestWatchEligibility {
  const { thread } = input;
  if (thread == null) {
    return { eligible: true };
  }
  const creationSource = thread.creationSource ?? thread.source?.creationSource ?? null;
  if (thread.lineage?.relationshipToParent === "subagent" && creationSource === "provider") {
    return { eligible: false, reason: "provider-native-subagent", endsWatch: true };
  }
  if (isGuaguaManagerThread(input)) {
    return { eligible: false, reason: "guagua-manager", endsWatch: true };
  }
  if (isDelegatedThread(thread)) {
    return { eligible: false, reason: "subagent", endsWatch: true };
  }
  if (thread.handoff?.state === "departed") {
    return { eligible: false, reason: "moved", endsWatch: true };
  }
  if (thread.handoff?.state === "departing") {
    return { eligible: false, reason: "departing", endsWatch: false };
  }
  if (hasTimestampValue(thread.archivedAt)) {
    return { eligible: false, reason: "archived", endsWatch: true };
  }
  if (thread.settledOverride === "settled" || hasTimestampValue(thread.settledAt)) {
    return { eligible: false, reason: "settled", endsWatch: true };
  }
  return { eligible: true };
}

/**
 * Identifies non-primary background/ops threads inside the Z3 Dot control project that should be
 * hidden from the main sidebar thread list and surfaced silently in the Guagua ops-log popover.
 */
export function isGuaguaOpsThread(input: {
  readonly project: GuaguaProjectLike | null | undefined;
  readonly thread: GuaguaThreadLike | null | undefined;
  readonly primaryManagerThreadKey?: string | null | undefined;
  readonly threadKey?: string | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
}): boolean {
  if (!isGuaguaControlProject(input.project)) return false;
  if (input.thread == null) return false;
  if (hasTimestampValue(input.thread.archivedAt)) return false;
  if (isDelegatedThread(input.thread)) return false;
  if (
    input.primaryManagerThreadKey != null &&
    input.threadKey != null &&
    input.threadKey === input.primaryManagerThreadKey
  ) {
    return false;
  }
  if (input.primaryManagerThreadKey == null && isGuaguaManagerThread(input)) {
    return false;
  }
  if (isUserCreatedGuaguaChatThread(input.thread)) {
    return false;
  }
  return true;
}
