import type { ConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopBridge,
  type DesktopEnvironmentBootstrap,
} from "@t3tools/contracts";

const DESKTOP_LOCAL_CONNECTION_ID_PREFIX = "local:";

export function desktopLocalConnectionId(backendId: string): string {
  return `${DESKTOP_LOCAL_CONNECTION_ID_PREFIX}${backendId}`;
}

export function isDesktopLocalConnectionTarget(
  target: ConnectionTarget,
): target is Extract<ConnectionTarget, { readonly _tag: "BearerConnectionTarget" }> {
  return (
    target._tag === "BearerConnectionTarget" &&
    target.connectionId.startsWith(DESKTOP_LOCAL_CONNECTION_ID_PREFIX)
  );
}

export function desktopLocalBackendId(target: ConnectionTarget): string | null {
  return isDesktopLocalConnectionTarget(target)
    ? target.connectionId.slice(DESKTOP_LOCAL_CONNECTION_ID_PREFIX.length)
    : null;
}

export type DesktopLocalBootstrapsBridge = Pick<DesktopBridge, "getLocalEnvironmentBootstraps"> &
  Partial<Pick<DesktopBridge, "getClientPlatform">>;

export type DesktopLocalTopologyRead =
  | {
      readonly _tag: "Success";
      readonly bootstraps: ReadonlyArray<DesktopEnvironmentBootstrap>;
      readonly primary: DesktopEnvironmentBootstrap | null;
      readonly secondaries: ReadonlyArray<DesktopEnvironmentBootstrap>;
    }
  | {
      readonly _tag: "Failure";
      readonly cause: unknown;
    };

export type DesktopSecondaryBootstrapsRead =
  | {
      readonly _tag: "Success";
      readonly bootstraps: ReadonlyArray<DesktopEnvironmentBootstrap>;
    }
  | {
      readonly _tag: "Failure";
      readonly cause: unknown;
    };

export interface DesktopSecondaryBootstrapsReader {
  readonly readTopologyResult: () => DesktopLocalTopologyRead;
  readonly readResult: () => DesktopSecondaryBootstrapsRead;
  readonly readSnapshot: () => ReadonlyArray<DesktopEnvironmentBootstrap>;
  readonly getCachedSnapshot: () => ReadonlyArray<DesktopEnvironmentBootstrap>;
  readonly hasRead: () => boolean;
  readonly supportsSecondaries: () => boolean;
  readonly subscribe: (
    listener: (bootstraps: ReadonlyArray<DesktopEnvironmentBootstrap>) => void,
  ) => () => void;
  readonly registerPoller: () => () => void;
  readonly hasActivePoller: () => boolean;
  readonly subscribePollerState: (listener: (hasActivePoller: boolean) => void) => () => void;
}

// Secondary local desktop backends only exist for WSL on Windows.
export function supportsDesktopSecondaryBootstraps(
  bridge: DesktopLocalBootstrapsBridge | undefined,
): boolean {
  if (bridge === undefined) return false;
  const platform = bridge.getClientPlatform?.();
  return platform === undefined || platform === "win32";
}

function areDesktopBootstrapsEqual(
  previous: ReadonlyArray<DesktopEnvironmentBootstrap>,
  next: ReadonlyArray<DesktopEnvironmentBootstrap>,
): boolean {
  if (next.length !== previous.length) return false;
  return next.every((entry, index) => {
    const prior = previous[index];
    return (
      prior !== undefined &&
      entry.id === prior.id &&
      entry.label === prior.label &&
      entry.runningDistro === prior.runningDistro &&
      entry.httpBaseUrl === prior.httpBaseUrl &&
      entry.wsBaseUrl === prior.wsBaseUrl &&
      entry.bootstrapToken === prior.bootstrapToken
    );
  });
}

/** Empty reads clear the snapshot; failed reads retain platform registrations. */
export function createDesktopSecondaryBootstrapsReader(
  resolveBridge: () => DesktopLocalBootstrapsBridge | undefined,
): DesktopSecondaryBootstrapsReader {
  let snapshot: ReadonlyArray<DesktopEnvironmentBootstrap> = [];
  let hasCompletedRead = false;
  let activePollers = 0;
  const listeners = new Set<(bootstraps: ReadonlyArray<DesktopEnvironmentBootstrap>) => void>();
  const pollerListeners = new Set<(hasActivePoller: boolean) => void>();

  const updateSecondarySnapshot = (
    next: ReadonlyArray<DesktopEnvironmentBootstrap>,
  ): ReadonlyArray<DesktopEnvironmentBootstrap> => {
    hasCompletedRead = true;
    if (!areDesktopBootstrapsEqual(snapshot, next)) {
      snapshot = next;
      for (const listener of listeners) {
        listener(snapshot);
      }
    }
    return snapshot;
  };

  const readTopologyResult = (): DesktopLocalTopologyRead => {
    const bridge = resolveBridge();
    if (bridge === undefined) {
      const secondaries = updateSecondarySnapshot([]);
      return { _tag: "Success", bootstraps: [], primary: null, secondaries };
    }
    try {
      const bootstraps = bridge.getLocalEnvironmentBootstraps();
      const primary = bootstraps.find((entry) => entry.id === PRIMARY_LOCAL_ENVIRONMENT_ID) ?? null;
      const nextSecondaries = supportsDesktopSecondaryBootstraps(bridge)
        ? bootstraps.filter((entry) => entry.id !== PRIMARY_LOCAL_ENVIRONMENT_ID)
        : [];
      const secondaries = updateSecondarySnapshot(nextSecondaries);
      return { _tag: "Success", bootstraps, primary, secondaries };
    } catch (cause) {
      return { _tag: "Failure", cause };
    }
  };

  const readResult = (): DesktopSecondaryBootstrapsRead => {
    const bridge = resolveBridge();
    if (!supportsDesktopSecondaryBootstraps(bridge)) {
      return { _tag: "Success", bootstraps: updateSecondarySnapshot([]) };
    }
    const topology = readTopologyResult();
    return topology._tag === "Success"
      ? { _tag: "Success", bootstraps: topology.secondaries }
      : { _tag: "Failure", cause: topology.cause };
  };

  const notifyPollerState = (hasActive: boolean) => {
    for (const listener of pollerListeners) {
      listener(hasActive);
    }
  };

  return {
    readTopologyResult,
    readResult,
    readSnapshot: () => {
      const result = readResult();
      return result._tag === "Success" ? result.bootstraps : snapshot;
    },
    getCachedSnapshot: () => snapshot,
    hasRead: () => hasCompletedRead,
    supportsSecondaries: () => supportsDesktopSecondaryBootstraps(resolveBridge()),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    registerPoller: () => {
      let released = false;
      activePollers += 1;
      if (activePollers === 1) {
        notifyPollerState(true);
      }
      return () => {
        if (released) return;
        released = true;
        activePollers = Math.max(0, activePollers - 1);
        if (activePollers === 0) {
          notifyPollerState(false);
        }
      };
    },
    hasActivePoller: () => activePollers > 0,
    subscribePollerState: (listener) => {
      pollerListeners.add(listener);
      return () => {
        pollerListeners.delete(listener);
      };
    },
  };
}

const desktopSecondaryBootstrapsReader = createDesktopSecondaryBootstrapsReader(() =>
  typeof window === "undefined" ? undefined : window.desktopBridge,
);

export function readDesktopLocalTopologyResult(): DesktopLocalTopologyRead {
  return desktopSecondaryBootstrapsReader.readTopologyResult();
}

export function readDesktopSecondaryBootstrapsResult(): DesktopSecondaryBootstrapsRead {
  return desktopSecondaryBootstrapsReader.readResult();
}

export function readDesktopSecondaryBootstraps(): ReadonlyArray<DesktopEnvironmentBootstrap> {
  return desktopSecondaryBootstrapsReader.readSnapshot();
}

export function getCachedDesktopSecondaryBootstraps(): ReadonlyArray<DesktopEnvironmentBootstrap> {
  return desktopSecondaryBootstrapsReader.getCachedSnapshot();
}

export function hasReadDesktopSecondaryBootstraps(): boolean {
  return desktopSecondaryBootstrapsReader.hasRead();
}

export function supportsCurrentDesktopSecondaryBootstraps(): boolean {
  return desktopSecondaryBootstrapsReader.supportsSecondaries();
}

export function subscribeDesktopSecondaryBootstraps(
  listener: (bootstraps: ReadonlyArray<DesktopEnvironmentBootstrap>) => void,
): () => void {
  return desktopSecondaryBootstrapsReader.subscribe(listener);
}

export function registerDesktopTopologyPoller(): () => void {
  return desktopSecondaryBootstrapsReader.registerPoller();
}

export function hasActiveDesktopTopologyPoller(): boolean {
  return desktopSecondaryBootstrapsReader.hasActivePoller();
}

export function subscribeDesktopTopologyPollerState(
  listener: (hasActivePoller: boolean) => void,
): () => void {
  return desktopSecondaryBootstrapsReader.subscribePollerState(listener);
}
