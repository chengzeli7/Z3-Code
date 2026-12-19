import { EnvironmentId, MessageId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { useUnreadStore } from "../../unreadStore";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";

const mocks = vi.hoisted(() => ({
  visitRun: vi.fn(),
}));

const shellKey = (ref: ScopedThreadRef) => `${ref.environmentId}:${ref.threadId}`;

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellAtom: ((ref: ScopedThreadRef) => shellAtom(shellKey(ref))) as never,
    },
    threadEnvironment: {
      ...actual.threadEnvironment,
      visit: { label: "visit", run: mocks.visitRun } as never,
    },
  };
});

import { ThreadVisitWatermark } from "./ThreadVisitWatermark";

// Kept alive so a shell set before its tracker mounts is still there when it does.
const shellAtom = Atom.family((_key: string) => Atom.make<unknown>(null).pipe(Atom.keepAlive));

const NOW = Date.parse("2026-01-04T00:00:00.000Z");
const ENVIRONMENT = EnvironmentId.make("environment-visit-watermark");

function setShell(ref: ScopedThreadRef, updatedAt: string) {
  appAtomRegistry.set(shellAtom(shellKey(ref)), {
    environmentId: ref.environmentId,
    id: ref.threadId,
    updatedAt,
    lastVisitedAt: "2026-01-01T00:00:00.000Z",
    latestRun: null,
  });
}

function visitedThreadIds() {
  return mocks.visitRun.mock.calls.map(
    ([, input]) => (input as { input: { threadId: string } }).input.threadId,
  );
}

function stubVisitObserver() {
  let intersect = (_visible: boolean) => {};
  const observer = stubGlobal(
    "IntersectionObserver",
    class {
      constructor(readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        intersect = (visible) =>
          this.callback(
            [
              {
                target,
                isIntersecting: visible,
                intersectionRatio: Number(visible),
              } as IntersectionObserverEntry,
            ],
            this as unknown as IntersectionObserver,
          );
      }
      takeRecords() {
        return [];
      }
      disconnect() {}
    },
  );
  return { ...observer, intersect: (visible: boolean) => intersect(visible) };
}

it("does not mark a run that finishes in a background window as seen", async () => {
  mocks.visitRun.mockReset();
  mocks.visitRun.mockReturnValue(Effect.void);
  const threadC: ScopedThreadRef = { environmentId: ENVIRONMENT, threadId: ThreadId.make("c") };
  setShell(threadC, "2026-01-02T00:00:00.000Z");
  let focused = true;
  let visibility: DocumentVisibilityState = "visible";
  using _focus = vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  using _visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockImplementation(() => visibility);
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  using observer = stubVisitObserver();
  const { intersect } = observer;

  await using _screen = await render(
    <AppAtomRegistryProvider>
      <ThreadVisitWatermark threadRef={threadC} />
    </AppAtomRegistryProvider>,
  );
  expect(visitedThreadIds()).toEqual([]);
  intersect(true);
  vi.advanceTimersByTime(799);
  expect(visitedThreadIds()).toEqual([]);
  intersect(false);
  vi.advanceTimersByTime(800);
  expect(visitedThreadIds()).toEqual([]);
  intersect(true);
  vi.advanceTimersByTime(800);
  expect(visitedThreadIds()).toEqual(["c"]);

  // The user switches to another app while the run is still working.
  focused = false;
  visibility = "hidden";
  window.dispatchEvent(new Event("blur"));
  document.dispatchEvent(new Event("visibilitychange"));

  const completedAt = "2026-01-03T00:00:00.000Z";
  appAtomRegistry.set(shellAtom(shellKey(threadC)), {
    environmentId: threadC.environmentId,
    id: threadC.threadId,
    updatedAt: completedAt,
    lastVisitedAt: "2026-01-02T00:00:00.000Z",
    latestRun: { completedAt },
  });
  vi.advanceTimersByTime(60_000);

  expect(visitedThreadIds()).toEqual(["c"]);

  focused = true;
  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));

  vi.advanceTimersByTime(1000);
  expect(visitedThreadIds()).toEqual(["c"]);
  intersect(true);
  vi.advanceTimersByTime(799);
  focused = false;
  window.dispatchEvent(new Event("blur"));
  focused = true;
  window.dispatchEvent(new Event("focus"));
  vi.advanceTimersByTime(799);
  expect(visitedThreadIds()).toEqual(["c"]);
  vi.advanceTimersByTime(1);
  expect(visitedThreadIds()).toEqual(["c", "c"]);
});

it("unblocks the visit after dismissal even with a legacy archived unread result", async () => {
  mocks.visitRun.mockReset();
  mocks.visitRun.mockReturnValue(Effect.void);
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  using _timers = fakeTimers();
  using observer = stubVisitObserver();
  const ref = { environmentId: ENVIRONMENT, threadId: ThreadId.make("dismissed") };
  const threadKey = shellKey(ref);
  setShell(ref, "2026-01-02T00:00:00.000Z");
  const task = {
    threadKey,
    id: "earlier",
    messageId: MessageId.make("earlier"),
    title: "Earlier",
    at: 1,
    unread: true,
    active: false,
  };
  useUnreadStore.setState({ tasks: [task, { ...task, id: "legacy", archived: true }] });
  try {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <ThreadVisitWatermark threadRef={ref} messageId="last" />
      </AppAtomRegistryProvider>,
    );
    observer.intersect(true);
    vi.advanceTimersByTime(800);
    expect(visitedThreadIds()).toEqual([]);
    await act(async () => useUnreadStore.getState().archive(threadKey, task.id));
    observer.intersect(true);
    vi.advanceTimersByTime(799);
    expect(visitedThreadIds()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(visitedThreadIds()).toEqual(["dismissed"]);
  } finally {
    useUnreadStore.setState({ tasks: [] });
  }
});
