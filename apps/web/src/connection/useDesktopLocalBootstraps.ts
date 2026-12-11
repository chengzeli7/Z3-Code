import { useAtomValue } from "@effect/atom-react";
import type { DesktopEnvironmentBootstrap } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import {
  getCachedDesktopSecondaryBootstraps,
  hasActiveDesktopTopologyPoller,
  hasReadDesktopSecondaryBootstraps,
  readDesktopSecondaryBootstraps,
  subscribeDesktopSecondaryBootstraps,
  subscribeDesktopTopologyPollerState,
  supportsCurrentDesktopSecondaryBootstraps,
} from "./desktopLocal";

const DESKTOP_LOCAL_BOOTSTRAP_POLL_MS = 2_000;

/**
 * Reuses updates pushed by the shared desktop topology poller instead of running
 * a second sync IPC timer; only falls back to polling on Windows when no shared
 * poller is active.
 */
export const desktopLocalBootstrapsAtom = Atom.make((get) => {
  if (!supportsCurrentDesktopSecondaryBootstraps()) {
    return [];
  }

  let fallbackInterval: ReturnType<typeof setInterval> | undefined;
  const syncFallbackPoller = (hasActivePoller: boolean) => {
    if (hasActivePoller) {
      if (fallbackInterval !== undefined) {
        clearInterval(fallbackInterval);
        fallbackInterval = undefined;
      }
      return;
    }
    if (fallbackInterval === undefined) {
      fallbackInterval = setInterval(
        () => get.setSelf(readDesktopSecondaryBootstraps()),
        DESKTOP_LOCAL_BOOTSTRAP_POLL_MS,
      );
    }
  };

  const unsubscribeBootstraps = subscribeDesktopSecondaryBootstraps((next) => {
    get.setSelf(next);
  });
  const unsubscribePollerState = subscribeDesktopTopologyPollerState(syncFallbackPoller);
  syncFallbackPoller(hasActiveDesktopTopologyPoller());

  get.addFinalizer(() => {
    unsubscribeBootstraps();
    unsubscribePollerState();
    if (fallbackInterval !== undefined) {
      clearInterval(fallbackInterval);
      fallbackInterval = undefined;
    }
  });

  return hasReadDesktopSecondaryBootstraps()
    ? getCachedDesktopSecondaryBootstraps()
    : readDesktopSecondaryBootstraps();
}).pipe(Atom.withLabel("desktop-local-bootstraps"));

export function useDesktopLocalBootstraps(): ReadonlyArray<DesktopEnvironmentBootstrap> {
  return useAtomValue(desktopLocalBootstrapsAtom);
}
