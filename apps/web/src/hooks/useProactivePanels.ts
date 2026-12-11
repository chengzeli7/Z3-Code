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
  shouldRetargetThreadPullRequestPanel,
} from "../components/ChatView.logic";

// Settings and drafts unmount ChatView; remember links until the page reloads.
const observedThreadPullRequests = new Map<string, ThreadLinkedPullRequest | null>();

/**
 * Retargets an already-open thread pull request panel when the thread's linked
 * pull request changes. Never automatically opens a closed right panel.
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
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    linkedPullRequest: linkedThreadPullRequest,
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retargets an already-open PR surface when the thread's linked PR changes without ever auto-opening a closed panel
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
    const { userActionRevision } = observation;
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
    // Only retarget when the right panel is already open and displaying the previous linked PR.
    if (followSelectedPullRequest && linkedThreadPullRequest !== null) {
      panels.openProactive(
        threadRef,
        pullRequestSurface(withPullRequestUrlHost(linkedThreadPullRequest)),
        userActionRevision,
        true,
      );
    }
  }, [activeRunningTurnId, linkedThreadPullRequest, threadDetailLoading, threadKey, threadRef]);
}
