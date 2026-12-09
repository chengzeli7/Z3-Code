import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScheduledTaskId, ScopedThreadRef } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";

import {
  getClientSettings,
  persistClientSettingsUpdate,
  useClientSettings,
} from "./hooks/useSettings";

function scheduledTaskMuteKey(environmentId: EnvironmentId, taskId: ScheduledTaskId): string {
  return JSON.stringify([environmentId, taskId]);
}

export function threadIsMuted(
  settings: Pick<ClientSettings, "mutedThreadKeys" | "mutedScheduledTaskKeys">,
  ref: ScopedThreadRef,
  originScheduledTaskId?: ScheduledTaskId,
): boolean {
  return (
    settings.mutedThreadKeys.includes(scopedThreadKey(ref)) ||
    (originScheduledTaskId !== undefined &&
      settings.mutedScheduledTaskKeys.includes(
        scheduledTaskMuteKey(ref.environmentId, originScheduledTaskId),
      ))
  );
}

export function isThreadMuted(
  ref: ScopedThreadRef,
  originScheduledTaskId?: ScheduledTaskId,
): boolean {
  return threadIsMuted(getClientSettings(), ref, originScheduledTaskId);
}

function changeKey(
  keys: ReadonlyArray<string>,
  key: string,
  muted: boolean,
): ReadonlyArray<string> {
  if (keys.includes(key) === muted) return keys;
  return muted ? [...keys, key] : keys.filter((candidate) => candidate !== key);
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
  originScheduledTaskId?: ScheduledTaskId,
): Promise<void> {
  return updateMutes((current) => {
    const mutedThreadKeys = changeKey(
      current.mutedThreadKeys,
      scopedThreadKey(ref),
      originScheduledTaskId === undefined && muted,
    );
    const mutedScheduledTaskKeys =
      originScheduledTaskId === undefined
        ? current.mutedScheduledTaskKeys
        : changeKey(
            current.mutedScheduledTaskKeys,
            scheduledTaskMuteKey(ref.environmentId, originScheduledTaskId),
            muted,
          );
    return mutedThreadKeys === current.mutedThreadKeys &&
      mutedScheduledTaskKeys === current.mutedScheduledTaskKeys
      ? current
      : { ...current, mutedThreadKeys, mutedScheduledTaskKeys };
  });
}

export function removeMutedThread(ref: ScopedThreadRef): Promise<void> {
  return setThreadMuted(ref, false);
}

export function useIsThreadMuted(
  ref: ScopedThreadRef,
  originScheduledTaskId?: ScheduledTaskId,
): boolean {
  return useClientSettings((settings) => threadIsMuted(settings, ref, originScheduledTaskId));
}

export function useIsScheduledTaskMuted(
  environmentId: EnvironmentId,
  taskId: ScheduledTaskId,
): boolean {
  const key = scheduledTaskMuteKey(environmentId, taskId);
  return useClientSettings((settings) => settings.mutedScheduledTaskKeys.includes(key));
}

export function setScheduledTaskMuted(
  environmentId: EnvironmentId,
  taskId: ScheduledTaskId,
  muted: boolean,
): Promise<void> {
  const key = scheduledTaskMuteKey(environmentId, taskId);
  return updateMutes((current) => {
    const mutedScheduledTaskKeys = changeKey(current.mutedScheduledTaskKeys, key, muted);
    return mutedScheduledTaskKeys === current.mutedScheduledTaskKeys
      ? current
      : { ...current, mutedScheduledTaskKeys };
  });
}
