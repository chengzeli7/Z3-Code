import {
  isGuaguaControlProject,
  isGuaguaManagerThread,
  isGuaguaOpsThread,
  type GuaguaManagerIdentity,
  type GuaguaProjectLike,
  type GuaguaThreadLike,
} from "@t3tools/shared/guaguaManagerThread";

export interface GuaguaSidebarThreadLike extends GuaguaThreadLike {
  readonly id: string;
  readonly environmentId: string;
  readonly projectId: string;
  readonly updatedAt: string;
}

export function guaguaSidebarThreadKey(thread: {
  readonly environmentId: string;
  readonly id: string;
}): string {
  return `${thread.environmentId}:${thread.id}`;
}

export function resolveGuaguaSidebarPartition<TThread extends GuaguaSidebarThreadLike>(input: {
  readonly threads: ReadonlyArray<TThread>;
  readonly projectByKey: ReadonlyMap<string, GuaguaProjectLike>;
  readonly preferredEnvironmentId?: string | null | undefined;
  readonly includeOpsThreads?: boolean | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
  readonly managerIdentityByEnvironmentId?:
    | ReadonlyMap<string, GuaguaManagerIdentity | null>
    | undefined;
}): {
  readonly primaryGuaguaThread: TThread | null;
  readonly opsThreads: ReadonlyArray<TThread>;
  readonly mainListThreads: ReadonlyArray<TThread>;
} {
  let primaryGuaguaThread: TThread | null = null;
  let primaryIsPreferredEnv = false;

  for (const thread of input.threads) {
    if (thread.archivedAt != null) continue;
    const project = input.projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    const managerIdentity =
      input.managerIdentityByEnvironmentId?.get(thread.environmentId) ??
      input.managerIdentity ??
      null;
    if (!isGuaguaManagerThread({ project, thread, managerIdentity })) continue;
    const isPreferred =
      input.preferredEnvironmentId != null && thread.environmentId === input.preferredEnvironmentId;
    if (primaryGuaguaThread === null) {
      primaryGuaguaThread = thread;
      primaryIsPreferredEnv = isPreferred;
      continue;
    }
    if (isPreferred && !primaryIsPreferredEnv) {
      primaryGuaguaThread = thread;
      primaryIsPreferredEnv = true;
      continue;
    }
    if (isPreferred === primaryIsPreferredEnv && thread.updatedAt > primaryGuaguaThread.updatedAt) {
      primaryGuaguaThread = thread;
    }
  }

  if (primaryGuaguaThread === null) {
    return {
      primaryGuaguaThread: null,
      opsThreads: [],
      mainListThreads: input.threads,
    };
  }

  const collectOps = input.includeOpsThreads !== false;
  const primaryKey = guaguaSidebarThreadKey(primaryGuaguaThread);
  const opsThreads: Array<TThread> = [];
  const mainListThreads: Array<TThread> = [];

  for (const thread of input.threads) {
    const key = guaguaSidebarThreadKey(thread);
    if (key === primaryKey) continue;
    const project = input.projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    if (
      isGuaguaOpsThread({
        project,
        thread,
        primaryManagerThreadKey: primaryKey,
        threadKey: key,
      })
    ) {
      if (collectOps) opsThreads.push(thread);
      continue;
    }
    mainListThreads.push(thread);
  }

  if (collectOps && opsThreads.length > 1) {
    opsThreads.sort((left, right) =>
      right.updatedAt > left.updatedAt ? 1 : right.updatedAt < left.updatedAt ? -1 : 0,
    );
  }

  return {
    primaryGuaguaThread,
    opsThreads,
    mainListThreads,
  };
}

export function isGuaguaControlProjectGroup(
  project: GuaguaProjectLike | null | undefined,
): boolean {
  return isGuaguaControlProject(project);
}

export function isGuaguaShortcutEvent(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "code" | "key">,
  platform: string,
): boolean {
  const isMac = /mac/i.test(platform);
  const modMatch = isMac
    ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    : event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  if (!modMatch) return false;
  return event.code === "Digit0" || event.key === "0";
}

export function guaguaShortcutLabel(platform: string): string {
  return /mac/i.test(platform) ? "⌘0" : "Ctrl+0";
}
