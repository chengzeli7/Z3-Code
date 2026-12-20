import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useClientSettings } from "../../hooks/useSettings";
import { readProject } from "../../state/entities";
import {
  environmentBoundScheduledTaskIdsAtom,
  environmentServerConfigsAtom,
} from "../../state/server";
import { resolveThreadMuteOptions, threadIsMuted } from "../../threadMuteStore";

export function useUnmutedThreads(threads: readonly EnvironmentThreadShell[]) {
  const bindings = useAtomValue(environmentBoundScheduledTaskIdsAtom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const muted = useClientSettings((settings) =>
    threads
      .map((thread) => {
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        const options = resolveThreadMuteOptions({
          thread,
          project: readProject(scopeProjectRef(thread.environmentId, thread.projectId)),
          managerIdentity: configs.get(thread.environmentId)?.guaguaManagerIdentity,
          boundScheduledTaskIds: bindings.get(thread.environmentId)?.get(thread.id),
        });
        return threadIsMuted(settings, ref, options) ? "1" : "0";
      })
      .join(""),
  );
  return threads.filter((_, index) => muted[index] !== "1");
}
