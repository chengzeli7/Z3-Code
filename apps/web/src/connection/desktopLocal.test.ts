import {
  type DesktopBridge,
  type DesktopEnvironmentBootstrap,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
} from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createDesktopSecondaryBootstrapsReader,
  readDesktopLocalTopologyResult,
  registerDesktopTopologyPoller,
  supportsDesktopSecondaryBootstraps,
} from "./desktopLocal";
import { desktopLocalBootstrapsAtom } from "./useDesktopLocalBootstraps";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("desktop local topology reads", () => {
  it("reuses snapshots when polling returns fresh objects for the same topology", () => {
    const secondary: DesktopEnvironmentBootstrap = {
      id: "wsl:default",
      label: "WSL",
      runningDistro: "Ubuntu",
      httpBaseUrl: "http://127.0.0.1:4000",
      wsBaseUrl: "ws://127.0.0.1:4000",
      bootstrapToken: "bootstrap-1",
    };
    let entries = [secondary];
    const reader = createDesktopSecondaryBootstrapsReader(() => ({
      getLocalEnvironmentBootstraps: () => entries.map((entry) => ({ ...entry })),
    }));

    const connected = reader.readSnapshot();
    expect(reader.readSnapshot()).toBe(connected);
    expect(reader.readResult()).toEqual({ _tag: "Success", bootstraps: connected });
    expect(reader.readSnapshot()).toBe(connected);

    entries = [];
    const empty = reader.readSnapshot();
    expect(empty).toEqual([]);
    expect(reader.readSnapshot()).toBe(empty);
  });

  it.each<Partial<DesktopEnvironmentBootstrap>>([
    { id: "wsl:Debian" },
    { httpBaseUrl: "http://127.0.0.1:4001" },
    { wsBaseUrl: "ws://127.0.0.1:4001" },
    { bootstrapToken: "bootstrap-2" },
  ])("publishes bootstrap changes: %j", (change) => {
    let secondary: DesktopEnvironmentBootstrap = {
      id: "wsl:default",
      label: "WSL",
      runningDistro: "Ubuntu",
      httpBaseUrl: "http://127.0.0.1:4000",
      wsBaseUrl: "ws://127.0.0.1:4000",
      bootstrapToken: "bootstrap-1",
    };
    const reader = createDesktopSecondaryBootstrapsReader(() => ({
      getLocalEnvironmentBootstraps: () => [{ ...secondary }],
    }));
    const before = reader.readSnapshot();
    secondary = { ...secondary, ...change };
    const after = reader.readSnapshot();
    expect(after).not.toBe(before);
    expect(after).toEqual([secondary]);
    expect(reader.readSnapshot()).toBe(after);
  });

  it("filters the primary bootstrap from successful topology reads", () => {
    const secondary = {
      id: "wsl:Ubuntu",
      label: "WSL: Ubuntu",
      httpBaseUrl: "http://127.0.0.1:4000",
      wsBaseUrl: "ws://127.0.0.1:4000",
    };

    const reader = createDesktopSecondaryBootstrapsReader(() => ({
      getLocalEnvironmentBootstraps: () => [
        {
          ...secondary,
          id: PRIMARY_LOCAL_ENVIRONMENT_ID,
          label: "Windows",
        },
        secondary,
      ],
    }));

    expect(reader.readResult()).toEqual({ _tag: "Success", bootstraps: [secondary] });
  });

  it("retains the last successful snapshot only until another read succeeds", () => {
    const secondary = {
      id: "wsl:Ubuntu",
      label: "WSL: Ubuntu",
      httpBaseUrl: "http://127.0.0.1:4000",
      wsBaseUrl: "ws://127.0.0.1:4000",
    };
    let readBootstraps = () => [secondary];
    const reader = createDesktopSecondaryBootstrapsReader(() => ({
      getLocalEnvironmentBootstraps: () => readBootstraps(),
    }));

    const connectedSnapshot = reader.readSnapshot();
    expect(connectedSnapshot).toEqual([secondary]);

    readBootstraps = () => {
      throw new Error("IPC unavailable");
    };
    expect(reader.readSnapshot()).toBe(connectedSnapshot);

    readBootstraps = () => [];
    const removedSnapshot = reader.readSnapshot();
    expect(removedSnapshot).toEqual([]);

    readBootstraps = () => {
      throw new Error("IPC unavailable again");
    };
    expect(reader.readSnapshot()).toBe(removedSnapshot);
  });

  it("shares a single IPC read across primary and secondaries and notifies subscribers on changes", () => {
    const primary: DesktopEnvironmentBootstrap = {
      id: PRIMARY_LOCAL_ENVIRONMENT_ID,
      label: "Windows",
      httpBaseUrl: "http://127.0.0.1:3773",
      wsBaseUrl: "ws://127.0.0.1:3773",
      bootstrapToken: "token-window-1",
    };
    let secondary: DesktopEnvironmentBootstrap = {
      id: "wsl:Ubuntu",
      label: "WSL (Ubuntu)",
      runningDistro: "Ubuntu",
      httpBaseUrl: "http://127.0.0.1:4000",
      wsBaseUrl: "ws://127.0.0.1:4000",
      bootstrapToken: "token-window-1",
    };
    const getLocalEnvironmentBootstraps = vi.fn(() => [primary, { ...secondary }]);
    const reader = createDesktopSecondaryBootstrapsReader(() => ({
      getClientPlatform: () => "win32",
      getLocalEnvironmentBootstraps,
    }));
    const observed: Array<ReadonlyArray<DesktopEnvironmentBootstrap>> = [];
    const unsubscribe = reader.subscribe((next) => observed.push(next));

    const first = reader.readTopologyResult();
    expect(getLocalEnvironmentBootstraps).toHaveBeenCalledTimes(1);
    expect(first).toEqual({
      _tag: "Success",
      bootstraps: [primary, secondary],
      primary,
      secondaries: [secondary],
    });
    expect(observed).toEqual([[secondary]]);

    // Unchanged topology does not notify again.
    reader.readTopologyResult();
    expect(getLocalEnvironmentBootstraps).toHaveBeenCalledTimes(2);
    expect(observed).toHaveLength(1);

    // 12-hour bootstrap token rotation updates snapshot and notifies subscribers.
    secondary = { ...secondary, bootstrapToken: "token-window-2" };
    const rotated = reader.readTopologyResult();
    expect(rotated).toEqual({
      _tag: "Success",
      bootstraps: [primary, secondary],
      primary,
      secondaries: [secondary],
    });
    expect(observed).toEqual([[{ ...secondary, bootstrapToken: "token-window-1" }], [secondary]]);
    unsubscribe();
  });

  it.each(["darwin", "linux"] as const)(
    "skips secondary sync IPC reads on non-Windows platform %s",
    (platform) => {
      const primary: DesktopEnvironmentBootstrap = {
        id: PRIMARY_LOCAL_ENVIRONMENT_ID,
        label: "macOS",
        httpBaseUrl: "http://127.0.0.1:4473",
        wsBaseUrl: "ws://127.0.0.1:4473",
        bootstrapToken: "token-1",
      };
      const getLocalEnvironmentBootstraps = vi.fn(() => [primary]);
      const bridge = {
        getClientPlatform: () => platform,
        getLocalEnvironmentBootstraps,
      };
      expect(supportsDesktopSecondaryBootstraps(bridge)).toBe(false);

      const reader = createDesktopSecondaryBootstrapsReader(() => bridge);
      expect(reader.readResult()).toEqual({ _tag: "Success", bootstraps: [] });
      expect(reader.readSnapshot()).toEqual([]);
      expect(getLocalEnvironmentBootstraps).not.toHaveBeenCalled();

      // Combined topology read still reads primary once and skips secondary filtering.
      const topology = reader.readTopologyResult();
      expect(getLocalEnvironmentBootstraps).toHaveBeenCalledTimes(1);
      expect(topology).toEqual({
        _tag: "Success",
        bootstraps: [primary],
        primary,
        secondaries: [],
      });
    },
  );

  it("reuses the shared topology poller in desktopLocalBootstrapsAtom without extra timers", () => {
    vi.useFakeTimers();

    // macOS: zero IPC reads and zero polling timers.
    const darwinGetBootstraps = vi.fn(() => [
      {
        id: PRIMARY_LOCAL_ENVIRONMENT_ID,
        label: "macOS",
        httpBaseUrl: "http://127.0.0.1:4473",
        wsBaseUrl: "ws://127.0.0.1:4473",
      },
    ]);
    vi.stubGlobal("window", {
      desktopBridge: {
        getClientPlatform: () => "darwin",
        getLocalEnvironmentBootstraps: darwinGetBootstraps,
      } as unknown as DesktopBridge,
    });

    const darwinRegistry = AtomRegistry.make();
    const darwinUnsub = darwinRegistry.subscribe(desktopLocalBootstrapsAtom, () => {});
    expect(darwinRegistry.get(desktopLocalBootstrapsAtom)).toEqual([]);
    vi.advanceTimersByTime(10_000);
    expect(darwinGetBootstraps).not.toHaveBeenCalled();
    darwinUnsub();
    darwinRegistry.dispose();

    // Windows with active shared poller: zero 2s fallback IPC reads, updates pushed by shared read.
    let wslBootstraps: ReadonlyArray<DesktopEnvironmentBootstrap> = [
      {
        id: PRIMARY_LOCAL_ENVIRONMENT_ID,
        label: "Windows",
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773",
      },
      {
        id: "wsl:Ubuntu",
        label: "WSL (Ubuntu)",
        runningDistro: "Ubuntu",
        httpBaseUrl: "http://127.0.0.1:4000",
        wsBaseUrl: "ws://127.0.0.1:4000",
        bootstrapToken: "tok-1",
      },
    ];
    const winGetBootstraps = vi.fn(() => wslBootstraps.map((entry) => ({ ...entry })));
    vi.stubGlobal("window", {
      desktopBridge: {
        getClientPlatform: () => "win32",
        getLocalEnvironmentBootstraps: winGetBootstraps,
      } as unknown as DesktopBridge,
    });

    const releasePoller = registerDesktopTopologyPoller();
    try {
      readDesktopLocalTopologyResult();
      expect(winGetBootstraps).toHaveBeenCalledTimes(1);

      const winRegistry = AtomRegistry.make();
      const winUnsub = winRegistry.subscribe(desktopLocalBootstrapsAtom, () => {});
      expect(winRegistry.get(desktopLocalBootstrapsAtom)).toEqual([wslBootstraps[1]]);
      expect(winGetBootstraps).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(10_000);
      expect(winGetBootstraps).toHaveBeenCalledTimes(1);

      wslBootstraps = [wslBootstraps[0]!, { ...wslBootstraps[1]!, bootstrapToken: "tok-2" }];
      readDesktopLocalTopologyResult();
      expect(winGetBootstraps).toHaveBeenCalledTimes(2);
      expect(winRegistry.get(desktopLocalBootstrapsAtom)).toEqual([wslBootstraps[1]]);

      winUnsub();
      winRegistry.dispose();
    } finally {
      releasePoller();
    }
  });
});
