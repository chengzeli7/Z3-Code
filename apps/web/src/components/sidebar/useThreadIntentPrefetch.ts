import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect, useRef } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { environmentThreadDetails, environmentThreadStateAtom } from "~/state/threads";

const INTENT_DELAY_MS = 150;
// A tap leaves the row before its click opens the thread, so the hold outlives the pointer.
const RELEASE_DELAY_MS = 1_000;

// The pointer can press and release in the same task, before even a local snapshot arrives.
// Give only an existing prefetch a short head start. The router owns superseding navigation,
// and a slow or offline host still reaches the normal loading and error UI.
const SNAPSHOT_GRACE_MS = 80;
const intents = new Set<ScopedThreadRef>();

export async function waitForThreadIntent(ref: ScopedThreadRef) {
  for (const intent of intents) {
    if (intent.environmentId !== ref.environmentId || intent.threadId !== ref.threadId) continue;
    await waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentThreadDetails.stateAtom(ref),
      predicate: (state) =>
        Option.isSome(state.data) ||
        Option.isSome(state.error) ||
        state.status === "deleted" ||
        state.status === "live",
      timeoutMs: SNAPSHOT_GRACE_MS,
    });
    return;
  }
}

/**
 * Loads a thread's detail once the pointer rests on its row, or at pointerdown, so the click
 * renders the timeline in its first frame instead of an empty one. The opened thread holds its own
 * subscription, so the row lets go soon after the pointer leaves.
 */
export function useThreadIntentPrefetch(threadRef: ScopedThreadRef | null) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const release = useRef<(() => void) | null>(null);
  const stop = () => {
    clearTimeout(timer.current);
    release.current?.();
    release.current = null;
  };
  const start = () => {
    clearTimeout(timer.current);
    if (release.current !== null || threadRef === null) return;
    // Each mounted row owns its hold even if two rows refer to the same thread.
    const intent = { ...threadRef };
    const unmount = appAtomRegistry.mount(
      environmentThreadStateAtom(threadRef.environmentId, threadRef.threadId),
    );
    intents.add(intent);
    release.current = () => {
      intents.delete(intent);
      unmount();
    };
  };
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the pointer's subscription when the row changes target or the open chat takes over
  useEffect(() => {
    if (environmentId === undefined || threadId === undefined) return;
    return () => {
      clearTimeout(timer.current);
      release.current?.();
      release.current = null;
    };
  }, [environmentId, threadId]);
  return {
    onPointerEnter: (event: React.PointerEvent) => {
      if (threadRef === null || event.pointerType !== "mouse") return;
      clearTimeout(timer.current);
      timer.current = setTimeout(start, release.current === null ? INTENT_DELAY_MS : 0);
    },
    onPointerLeave: () => {
      clearTimeout(timer.current);
      if (release.current !== null) timer.current = setTimeout(stop, RELEASE_DELAY_MS);
    },
    onPointerDown: start,
  };
}
