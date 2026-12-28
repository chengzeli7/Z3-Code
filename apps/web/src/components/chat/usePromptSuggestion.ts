import type { EnvironmentId, OrchestrationV2Run, RunId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import type { Thread } from "../../types";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

export function canRequestPromptSuggestion(
  draft: string,
  hasContent: boolean,
  hasPendingRequest: boolean,
): boolean {
  return draft.length === 0 && !hasContent && !hasPendingRequest;
}

export function isCurrentSuggestion(
  suggestionRunId: RunId,
  thread: Pick<Thread, "latestRun" | "latestUserMessageAt"> | undefined,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>,
): boolean {
  const latest = thread?.latestRun;
  const projected = runs.at(-1);
  if (!thread || !latest || suggestionRunId !== latest.runId || latest.status !== "completed")
    return false;
  if (projected && (projected.id !== latest.runId || projected.status !== "completed"))
    return false;
  if (
    thread.latestUserMessageAt &&
    (!latest.completedAt || thread.latestUserMessageAt > latest.completedAt)
  )
    return false;
  return true;
}

// Dismissed suggestions, keyed by environment and run, shared by every mounted composer and kept
// across remounts. Run ids derive from thread ids, which can repeat across environments.
let dismissedKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readDismissed = () => dismissedKeys;
const dismissKey = (environmentId: EnvironmentId, runId: RunId) => `${environmentId}\u0000${runId}`;

/**
 * The suggestion to insert when Tab or the hint accepts it. The hint unmounts a render after
 * typing starts, so a late accept must not prepend the suggestion to a draft that has text.
 */
export function promptSuggestionToAccept(suggestion: string | null, draft: string): string | null {
  return draft.length === 0 ? suggestion : null;
}

/**
 * The provider's predicted next prompt, while the run that produced it is the thread's latest
 * completed run and Escape has not dismissed it.
 */
export function usePromptSuggestion(
  environmentId: EnvironmentId,
  thread: Thread | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
  canSuggest: boolean,
): { readonly suggestion: string | null; readonly dismiss: () => void } {
  // Older servers decode the missing setting as false, so true also proves the method exists.
  const settings = useServerConfigs().get(environmentId)?.settings;
  const enabled = canSuggest && settings?.promptSuggestionsEnabled === true;
  const { data } = useEnvironmentQuery(
    // A local draft has no run, and so no suggestion, until its first send.
    enabled && thread?.latestRun
      ? orchestrationEnvironment.v2.promptSuggestion({
          environmentId,
          input: { threadId: thread.id },
        })
      : null,
  );
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed);
  const offered = enabled && data && isCurrentSuggestion(data.runId, thread, runs) ? data : null;
  return {
    suggestion:
      offered && !dismissed.has(dismissKey(environmentId, offered.runId)) ? offered.text : null,
    dismiss: () => {
      // A send can beat the first subscription result for this run.
      if (!thread?.latestRun) return;
      dismissedKeys = new Set(dismissedKeys).add(dismissKey(environmentId, thread.latestRun.runId));
      for (const listener of listeners) listener();
    },
  };
}
