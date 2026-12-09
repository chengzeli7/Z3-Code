import type { RunId, ScopedThreadRef, ThreadLinkedPullRequest } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useEffect, useRef } from "react";
import {
  selectActiveRightPanelSurface,
  pullRequestSurface,
  useRightPanelStore,
  withPullRequestUrlHost,
} from "../rightPanelStore";
import {
  observeProactivePanelUserChoice,
  shouldOpenProactivePullRequest,
  shouldRetargetThreadPullRequestPanel,
} from "../components/ChatView.logic";

// Settings and drafts unmount ChatView; remember links until the page reloads.
const observedThreadPullRequests = new Map<string, ThreadLinkedPullRequest | null>();

/**
 * Opens newly linked pull requests while respecting the user’s panel choice.
 */
export function useProactivePanels(input: {
  // Null for drafts and while the thread is unavailable.
  readonly threadRef: ScopedThreadRef | null;
  readonly enabled: boolean;
  readonly settingsHydrated: boolean;
  readonly threadDetailLoading: boolean;
  readonly runningTurnId: RunId | null;
  readonly linkedPullRequest: ThreadLinkedPullRequest | null;
  readonly hasLinkedPullRequestDetail: boolean;
  readonly pullRequestsKey: string | null;
  readonly pullRequestsCapabilityKnown: boolean;
  readonly supportsPullRequests: boolean;
  readonly pullRequestsSurfaceAvailable: boolean;
  readonly visiblePullRequestCount: number;
}) {
  const {
    threadRef,
    enabled: proactivePanelsEnabledSetting,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    linkedPullRequest: linkedThreadPullRequest,
    hasLinkedPullRequestDetail,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    visiblePullRequestCount,
  } = input;
  const proactivePanelObservationRef = useRef<ReturnType<
    typeof observeProactivePanelUserChoice
  > | null>(null);
  const threadKey = threadRef ? scopedThreadKey(threadRef) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears diff visibility when leaving a thread and preserves its tabs
  useEffect(() => {
    if (threadRef === null) return;
    return () => {
      const panels = useRightPanelStore.getState();
      if (selectActiveRightPanelSurface(panels.byThreadKey, threadRef)?.kind === "diff") {
        panels.close(threadRef);
      }
    };
  }, [threadRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens proactive surfaces in the right panel store as runs and linked PRs change
  useEffect(() => {
    if (threadKey === null || threadRef === null) {
      proactivePanelObservationRef.current = null;
      return;
    }
    const panels = useRightPanelStore.getState();
    const observation = observeProactivePanelUserChoice(proactivePanelObservationRef.current, {
      threadKey: threadKey,
      runningTurnId: activeRunningTurnId,
      userActionRevision: panels.getUserActionRevision(threadRef),
    });
    proactivePanelObservationRef.current = observation;
    const { targetKey: previousTargetKey, userActionRevision } = observation;
    const openSurface = selectActiveRightPanelSurface(panels.byThreadKey, threadRef);
    const previousPullRequest = observedThreadPullRequests.get(threadKey) ?? null;
    // A missing link during loading must not erase the last observed one.
    if (linkedThreadPullRequest !== null || !threadDetailLoading) {
      observedThreadPullRequests.set(threadKey, linkedThreadPullRequest);
    }
    const followSelectedPullRequest = shouldRetargetThreadPullRequestPanel(
      previousPullRequest,
      linkedThreadPullRequest,
      openSurface,
    );
    // Following the selected linked PR does not open an unrelated panel, so it
    // remains available with proactive panels off. It still respects a later choice.
    if (followSelectedPullRequest && linkedThreadPullRequest !== null) {
      panels.openProactive(
        threadRef,
        pullRequestSurface(withPullRequestUrlHost(linkedThreadPullRequest)),
        userActionRevision,
        true,
      );
    }
    if (!clientSettingsHydrated) return;

    const proactivePanelsEnabled = proactivePanelsEnabledSetting;
    const eligibleLink =
      proactivePanelsEnabled &&
      shouldOpenProactivePullRequest(previousTargetKey, proactivePullRequestsKey);
    const shouldDeferLink = eligibleLink && !pullRequestsCapabilityKnown;
    proactivePanelObservationRef.current = {
      ...observation,
      targetKey: shouldDeferLink ? (previousTargetKey ?? null) : proactivePullRequestsKey,
    };
    if (eligibleLink && pullRequestsCapabilityKnown) {
      if (
        !followSelectedPullRequest &&
        pullRequestsSurfaceAvailable &&
        (visiblePullRequestCount > 1 || !hasLinkedPullRequestDetail || !supportsPullRequests)
      ) {
        panels.openProactive(
          threadRef,
          { id: "pull-requests", kind: "pull-requests" },
          userActionRevision,
        );
      } else if (
        !followSelectedPullRequest &&
        supportsPullRequests &&
        linkedThreadPullRequest !== null
      ) {
        panels.openProactive(
          threadRef,
          pullRequestSurface(withPullRequestUrlHost(linkedThreadPullRequest)),
          userActionRevision,
        );
      }
    }
  }, [
    activeRunningTurnId,
    clientSettingsHydrated,
    hasLinkedPullRequestDetail,
    linkedThreadPullRequest,
    proactivePanelsEnabledSetting,
    proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    pullRequestsSurfaceAvailable,
    supportsPullRequests,
    threadDetailLoading,
    threadKey,
    threadRef,
    visiblePullRequestCount,
  ]);
}
