const GUAGUA_CONTROL_PROJECT_DIR_NAMES = new Set([".z3-code-dot", ".ze-code-dot"]);
const GUAGUA_CONTROL_PROJECT_TITLES = new Set(["Z3 Dot", "Ze Dot"]);

export type GuaguaProjectLike = {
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
  readonly title?: string | null | undefined;
  readonly pinnedAt?: GuaguaTimestampLike;
  readonly archivedAt?: GuaguaTimestampLike;
  readonly lineage?:
    | { readonly relationshipToParent?: string | null | undefined }
    | null
    | undefined;
  /** Client runtime shells wrap raw creation metadata under `source`. */
  readonly source?: GuaguaThreadOriginFields | null | undefined;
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
 * Identifies the pinned primary Guagua / manager thread inside the Z3 Dot (or legacy Ze Dot)
 * control project. Unpinned ops/scheduled threads and subagent children are excluded.
 */
export function isGuaguaManagerThread(input: {
  readonly project: GuaguaProjectLike | null | undefined;
  readonly thread: GuaguaThreadLike | null | undefined;
}): boolean {
  if (!isGuaguaControlProject(input.project)) return false;
  if (input.thread == null) return false;
  if (input.thread.lineage?.relationshipToParent === "subagent") return false;
  if (!hasTimestampValue(input.thread.pinnedAt)) {
    return false;
  }
  const title = input.thread.title ?? "";
  return title.includes("呱呱") || title.includes("总管");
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
}): boolean {
  if (!isGuaguaControlProject(input.project)) return false;
  if (input.thread == null) return false;
  if (hasTimestampValue(input.thread.archivedAt)) return false;
  if (input.thread.lineage?.relationshipToParent === "subagent") return false;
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
