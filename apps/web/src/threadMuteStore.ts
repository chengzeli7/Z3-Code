import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScheduledTaskId, ScopedThreadRef } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import {
  isDelegatedThread,
  isGuaguaManagerThread,
  type GuaguaManagerIdentity,
  type GuaguaProjectLike,
  type GuaguaThreadLike,
  type GuaguaThreadOriginFields,
} from "@t3tools/shared/guaguaManagerThread";

import {
  getClientSettings,
  persistClientSettingsUpdate,
  useClientSettings,
} from "./hooks/useSettings";

const UNMUTED_OVERRIDE_PREFIX = "!unmuted:";

export type ThreadMuteThreadLike = GuaguaThreadLike & {
  readonly originScheduledTaskId?: ScheduledTaskId | undefined;
  readonly lineage?:
    | {
        readonly relationshipToParent?: string | null | undefined;
        readonly workflowStep?: boolean | null | undefined;
      }
    | null
    | undefined;
  readonly source?:
    | (GuaguaThreadOriginFields & {
        readonly originScheduledTaskId?: ScheduledTaskId | undefined;
      })
    | null
    | undefined;
};

export interface ThreadMuteContext {
  readonly thread?: ThreadMuteThreadLike | null | undefined;
  readonly project?: GuaguaProjectLike | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
  readonly originScheduledTaskId?: ScheduledTaskId | undefined;
  readonly boundScheduledTaskIds?: ReadonlyArray<ScheduledTaskId> | null | undefined;
  readonly defaultMuted?: boolean | undefined;
}

export type ThreadMuteOptions = ScheduledTaskId | ThreadMuteContext | undefined;

export interface ResolvedThreadMuteOptions {
  readonly originScheduledTaskId: ScheduledTaskId | undefined;
  readonly boundScheduledTaskIds?: ReadonlyArray<ScheduledTaskId> | undefined;
  readonly defaultMuted: boolean;
}

function trimmedNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function collectScheduledTaskIds(
  originScheduledTaskId: ScheduledTaskId | undefined,
  boundScheduledTaskIds: ReadonlyArray<ScheduledTaskId> | null | undefined,
): ReadonlyArray<ScheduledTaskId> {
  const result: Array<ScheduledTaskId> = [];
  if (typeof originScheduledTaskId === "string" && originScheduledTaskId.trim().length > 0) {
    result.push(originScheduledTaskId);
  }
  if (boundScheduledTaskIds != null) {
    for (const taskId of boundScheduledTaskIds) {
      if (typeof taskId === "string" && taskId.trim().length > 0 && !result.includes(taskId)) {
        result.push(taskId);
      }
    }
  }
  return result;
}

function isWorkflowThread(thread: ThreadMuteThreadLike): boolean {
  const workflowRun = thread.workflowRun ?? thread.source?.workflowRun ?? null;
  if (workflowRun != null) return true;
  if (thread.lineage?.workflowStep === true) return true;
  const threadId = trimmedNonEmpty(thread.id);
  return threadId !== null && threadId.startsWith("workflow:");
}

function isMcpPrefixedThread(thread: ThreadMuteThreadLike): boolean {
  const threadId = trimmedNonEmpty(thread.id);
  return threadId !== null && threadId.startsWith("mcp:");
}

function scheduledTaskMuteKey(environmentId: EnvironmentId, taskId: ScheduledTaskId): string {
  return JSON.stringify([environmentId, taskId]);
}

function unmutedOverrideKey(key: string): string {
  return `${UNMUTED_OVERRIDE_PREFIX}${key}`;
}

function isExemptManagerThread(input: {
  readonly thread: ThreadMuteThreadLike | null | undefined;
  readonly project?: GuaguaProjectLike | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
}): boolean {
  const { thread, project, managerIdentity } = input;
  if (thread == null || isDelegatedThread(thread) || isWorkflowThread(thread)) return false;

  const stableThreadId = trimmedNonEmpty(managerIdentity?.threadId);
  const stableProjectId = trimmedNonEmpty(managerIdentity?.projectId);
  const threadId = trimmedNonEmpty(thread.id);
  const threadProjectId =
    trimmedNonEmpty(thread.projectId) ??
    trimmedNonEmpty(project?.id) ??
    trimmedNonEmpty(project?.projectId);

  // Authoritative manager main console identity (from state/main_thread.json) is always exempt,
  // even when launched via `mcp:launch:...` or transiently unpinned.
  if (stableThreadId !== null && threadId === stableThreadId) {
    if (
      stableProjectId === null ||
      threadProjectId === null ||
      threadProjectId === stableProjectId
    ) {
      return true;
    }
  }

  return isGuaguaManagerThread({ project: project ?? null, thread, managerIdentity });
}

/** Default-mutes background/agent/system/MCP/scheduled/workflow threads while exempting user chats and the manager console. */
export function shouldDefaultMuteThread(input: {
  readonly thread: ThreadMuteThreadLike | null | undefined;
  readonly project?: GuaguaProjectLike | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
  readonly boundScheduledTaskIds?: ReadonlyArray<ScheduledTaskId> | null | undefined;
}): boolean {
  const { thread } = input;
  if (thread == null) return false;
  if (isExemptManagerThread(input)) return false;

  const scheduledTaskIds = collectScheduledTaskIds(
    thread.originScheduledTaskId ?? thread.source?.originScheduledTaskId,
    input.boundScheduledTaskIds,
  );
  if (scheduledTaskIds.length > 0) {
    return true;
  }
  if (isDelegatedThread(thread)) {
    return true;
  }
  if (isWorkflowThread(thread)) {
    return true;
  }
  if (isMcpPrefixedThread(thread)) {
    return true;
  }
  const createdBy = thread.createdBy ?? thread.source?.createdBy ?? null;
  if (createdBy === "agent" || createdBy === "system") {
    return true;
  }
  const creationSource = thread.creationSource ?? thread.source?.creationSource ?? null;
  if (creationSource === "mcp" || creationSource === "provider" || creationSource === "server") {
    return true;
  }
  return false;
}

export function resolveThreadMuteOptions(input: {
  readonly thread: ThreadMuteThreadLike | null | undefined;
  readonly project?: GuaguaProjectLike | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
  readonly boundScheduledTaskIds?: ReadonlyArray<ScheduledTaskId> | null | undefined;
}): ResolvedThreadMuteOptions {
  const scheduledTaskIds = collectScheduledTaskIds(
    input.thread?.originScheduledTaskId ?? input.thread?.source?.originScheduledTaskId,
    input.boundScheduledTaskIds,
  );
  return {
    originScheduledTaskId: scheduledTaskIds[0],
    ...(scheduledTaskIds.length > 0 ? { boundScheduledTaskIds: scheduledTaskIds } : {}),
    defaultMuted: shouldDefaultMuteThread(input),
  };
}

interface NormalizedThreadMuteOptions {
  readonly scheduledTaskIds: ReadonlyArray<ScheduledTaskId>;
  readonly defaultMuted: boolean;
}

function normalizeMuteOptions(options?: ThreadMuteOptions): NormalizedThreadMuteOptions {
  if (options === undefined) {
    return { scheduledTaskIds: [], defaultMuted: false };
  }
  if (typeof options === "string") {
    return { scheduledTaskIds: [options], defaultMuted: true };
  }
  const originScheduledTaskId =
    options.originScheduledTaskId ??
    options.thread?.originScheduledTaskId ??
    options.thread?.source?.originScheduledTaskId;
  const scheduledTaskIds = collectScheduledTaskIds(
    originScheduledTaskId,
    options.boundScheduledTaskIds,
  );
  const defaultMuted =
    options.defaultMuted ??
    (options.thread != null
      ? shouldDefaultMuteThread({
          thread: options.thread,
          project: options.project,
          managerIdentity: options.managerIdentity,
          boundScheduledTaskIds: scheduledTaskIds,
        })
      : scheduledTaskIds.length > 0);
  return { scheduledTaskIds, defaultMuted };
}

function changeKey(
  keys: ReadonlyArray<string>,
  key: string,
  present: boolean,
): ReadonlyArray<string> {
  if (keys.includes(key) === present) return keys;
  return present ? [...keys, key] : keys.filter((candidate) => candidate !== key);
}

function clearKeyPreferences(keys: ReadonlyArray<string>, key: string): ReadonlyArray<string> {
  const unmuteKey = unmutedOverrideKey(key);
  let next = changeKey(keys, key, false);
  next = changeKey(next, unmuteKey, false);
  return next;
}

function applyMutePreference(
  keys: ReadonlyArray<string>,
  key: string,
  muted: boolean,
  defaultMuted: boolean,
): ReadonlyArray<string> {
  const unmuteKey = unmutedOverrideKey(key);
  // Keep explicit mute and unmute overrides mutually exclusive and omit entries matching the default.
  let next = changeKey(keys, key, muted && !defaultMuted);
  next = changeKey(next, unmuteKey, !muted && defaultMuted);
  return next;
}

function readMutePreference(
  keys: ReadonlyArray<string>,
  key: string,
  defaultMuted: boolean,
): boolean {
  if (keys.includes(key)) return true;
  if (keys.includes(unmutedOverrideKey(key))) return false;
  return defaultMuted;
}

export function scheduledTaskIsMuted(
  settings: Pick<ClientSettings, "mutedScheduledTaskKeys">,
  environmentId: EnvironmentId,
  taskId: ScheduledTaskId,
): boolean {
  return readMutePreference(
    settings.mutedScheduledTaskKeys,
    scheduledTaskMuteKey(environmentId, taskId),
    true,
  );
}

export function threadIsMuted(
  settings: Pick<ClientSettings, "mutedThreadKeys" | "mutedScheduledTaskKeys">,
  ref: ScopedThreadRef,
  options?: ThreadMuteOptions,
): boolean {
  const { scheduledTaskIds, defaultMuted } = normalizeMuteOptions(options);
  const key = scopedThreadKey(ref);
  if (scheduledTaskIds.length > 0 && defaultMuted) {
    if (settings.mutedThreadKeys.includes(key)) return true;
    if (settings.mutedThreadKeys.includes(unmutedOverrideKey(key))) return false;
    return scheduledTaskIds.some((taskId) =>
      scheduledTaskIsMuted(settings, ref.environmentId, taskId),
    );
  }
  return readMutePreference(settings.mutedThreadKeys, key, defaultMuted);
}

export function isThreadMuted(ref: ScopedThreadRef, options?: ThreadMuteOptions): boolean {
  return threadIsMuted(getClientSettings(), ref, options);
}

function updateMutes(update: (current: ClientSettings) => ClientSettings): Promise<void> {
  return persistClientSettingsUpdate(update).then(
    () => undefined,
    (error: unknown) => console.error("[CLIENT_SETTINGS] Could not save notification mute.", error),
  );
}

export function setThreadMuted(
  ref: ScopedThreadRef,
  muted: boolean,
  options?: ThreadMuteOptions,
): Promise<void> {
  const { scheduledTaskIds, defaultMuted } = normalizeMuteOptions(options);
  const threadKey = scopedThreadKey(ref);
  return updateMutes((current) => {
    const useScheduledTaskKeys = scheduledTaskIds.length > 0 && defaultMuted;
    const mutedThreadKeys = useScheduledTaskKeys
      ? clearKeyPreferences(current.mutedThreadKeys, threadKey)
      : applyMutePreference(current.mutedThreadKeys, threadKey, muted, defaultMuted);
    let mutedScheduledTaskKeys = current.mutedScheduledTaskKeys;
    if (useScheduledTaskKeys) {
      for (const taskId of scheduledTaskIds) {
        mutedScheduledTaskKeys = applyMutePreference(
          mutedScheduledTaskKeys,
          scheduledTaskMuteKey(ref.environmentId, taskId),
          muted,
          true,
        );
      }
    }
    return mutedThreadKeys === current.mutedThreadKeys &&
      mutedScheduledTaskKeys === current.mutedScheduledTaskKeys
      ? current
      : { ...current, mutedThreadKeys, mutedScheduledTaskKeys };
  });
}

export function removeMutedThread(ref: ScopedThreadRef): Promise<void> {
  const threadKey = scopedThreadKey(ref);
  return updateMutes((current) => {
    const mutedThreadKeys = clearKeyPreferences(current.mutedThreadKeys, threadKey);
    return mutedThreadKeys === current.mutedThreadKeys ? current : { ...current, mutedThreadKeys };
  });
}

export function useIsThreadMuted(ref: ScopedThreadRef, options?: ThreadMuteOptions): boolean {
  return useClientSettings((settings) => threadIsMuted(settings, ref, options));
}

export function useIsScheduledTaskMuted(
  environmentId: EnvironmentId,
  taskId: ScheduledTaskId,
): boolean {
  return useClientSettings((settings) => scheduledTaskIsMuted(settings, environmentId, taskId));
}

export function setScheduledTaskMuted(
  environmentId: EnvironmentId,
  taskId: ScheduledTaskId,
  muted: boolean,
): Promise<void> {
  const key = scheduledTaskMuteKey(environmentId, taskId);
  return updateMutes((current) => {
    const mutedScheduledTaskKeys = applyMutePreference(
      current.mutedScheduledTaskKeys,
      key,
      muted,
      true,
    );
    return mutedScheduledTaskKeys === current.mutedScheduledTaskKeys
      ? current
      : { ...current, mutedScheduledTaskKeys };
  });
}
