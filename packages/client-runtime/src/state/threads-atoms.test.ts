import {
  EnvironmentId,
  EventId,
  ORCHESTRATION_V2_WS_METHODS,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadDetailSnapshot,
  type OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type NetworkStatus,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import { v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import * as ThreadHistoryController from "./threadHistoryController.ts";
import { createEnvironmentThreadStateAtoms, type EnvironmentThreadState } from "./threads.ts";
import * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const THREAD_ID = v2ThreadId;
const THREAD: OrchestrationV2ThreadProjection = {
  ...v2Projection,
  thread: { ...v2Projection.thread, title: "Cached thread" },
};
const SNAPSHOT: OrchestrationV2ThreadDetailSnapshot = { snapshotSequence: 7, projection: THREAD };

const makeHarness = Effect.fn("TestThreadAtoms.makeHarness")(function* (options?: {
  readonly snapshot?: OrchestrationV2ThreadDetailSnapshot;
  readonly snapshotsByThreadId?: ReadonlyMap<ThreadId, OrchestrationV2ThreadDetailSnapshot>;
  readonly socketSnapshot?: false;
  readonly inactiveResumeCacheLimit?: number;
  readonly persistToDisk?: boolean;
  readonly failSaveThreadIds?: ReadonlySet<ThreadId>;
}) {
  const subscriptions = yield* Queue.unbounded<{
    readonly threadId: ThreadId;
    readonly afterSequence: number | undefined;
    readonly events: Queue.Queue<OrchestrationV2ThreadStreamItem>;
    readonly closed: Deferred.Deferred<void>;
  }>();
  const olderLoads = yield* Queue.unbounded<{
    readonly cursor: string | null;
    readonly response: Deferred.Deferred<OrchestrationV2ThreadHistoryPage>;
    readonly closed: Deferred.Deferred<void>;
  }>();
  const snapshot = options?.snapshot ?? SNAPSHOT;
  const snapshotFor = (threadId: ThreadId) =>
    options?.snapshotsByThreadId?.get(threadId) ?? snapshot;
  const diskCache = new Map<ThreadId, OrchestrationV2ThreadDetailSnapshot>();
  const savedQueue = yield* Queue.unbounded<ThreadId>();
  let httpLoads = 0;
  let diskLoads = 0;
  let opened = 0;
  let active = 0;
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: {
      readonly threadId: ThreadId;
      readonly afterSequence?: number;
    }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const events = yield* Queue.unbounded<OrchestrationV2ThreadStreamItem>();
          const closed = yield* Deferred.make<void>();
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              opened += 1;
              active += 1;
            }),
            () =>
              Effect.sync(() => {
                active -= 1;
              }).pipe(Effect.andThen(Deferred.succeed(closed, undefined))),
          );
          yield* Queue.offer(subscriptions, {
            threadId: input.threadId,
            afterSequence: input.afterSequence,
            events,
            closed,
          });
          // Like a paging server, a fresh subscribe opens with the bounded snapshot.
          if (input.afterSequence === undefined && options?.socketSnapshot !== false) {
            yield* Queue.offer(events, { kind: "snapshot", ...snapshotFor(input.threadId) });
          }
          return Stream.fromQueue(events);
        }),
      ),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession = {
    client,
    initialConfig: Effect.succeed({
      threadResumeCompletionMarker: true,
      threadSnapshotPagination: true,
    } as never),
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
      Option.some({
        environmentId: TARGET.environmentId,
        label: TARGET.label,
        httpBaseUrl: TARGET.httpBaseUrl,
        socketUrl: TARGET.wsBaseUrl,
        httpAuthorization: null,
        target: TARGET,
      }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
      new Map(),
    ),
    networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
    start: Effect.void,
    register: () => Effect.die("Unexpected environment registration"),
    relayGeneration: Effect.succeed(0),
    assertKnownAddress: () => Effect.die("Unexpected address check"),
    reconcilePlatform: () => Effect.die("Unexpected environment reconciliation"),
    remove: () => Effect.die("Unexpected environment removal"),
    removeRoute: () => Effect.die("Unexpected route removal"),
    reorderRoutes: () => Effect.die("Unexpected route reorder"),
    followServerLabel: () => Effect.succeedNone,
    removeRelayEnvironments: () => Effect.die("Unexpected environment removal"),
    retryNow: () => Effect.void,
    setEnabled: () => Effect.die("Unexpected environment toggle"),
    setPinned: () => Effect.die("Unexpected environment pin"),
    setCompatibility: () => Effect.die("Unexpected compatibility update"),
    state: () => SubscriptionRef.get(supervisor.state),
    stateChanges: () => SubscriptionRef.changes(supervisor.state),
    run: (_environmentId, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    runStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  });
  const historyController = yield* Effect.service(
    ThreadHistoryController.ThreadHistoryController,
  ).pipe(Effect.provide(ThreadHistoryController.layer));
  const historyHttpClient = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const response = yield* Deferred.make<OrchestrationV2ThreadHistoryPage>();
      const closed = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined));
      yield* Queue.offer(olderLoads, { cursor: url.searchParams.get("cursor"), response, closed });
      const page = yield* Deferred.await(response);
      return HttpClientResponse.fromWeb(request, Response.json(page));
    }).pipe(Effect.scoped),
  );
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(ThreadHistoryController.ThreadHistoryController, historyController),
      Layer.succeed(HttpClient.HttpClient, historyHttpClient),
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Layer.succeed(
        Persistence.EnvironmentCacheStore,
        Persistence.EnvironmentCacheStore.of({
          loadShell: () => Effect.succeedNone,
          saveShell: () => Effect.void,
          loadThread: (_environmentId, threadId) =>
            Effect.sync(() => {
              diskLoads += 1;
              if (!options?.persistToDisk) return Option.none();
              return Option.fromNullishOr(diskCache.get(threadId));
            }),
          saveThread: (_environmentId, saved) =>
            Effect.suspend(() => {
              if (options?.failSaveThreadIds?.has(saved.projection.thread.id)) {
                return Effect.fail(new Error("Simulated cache save failure") as never);
              }
              if (options?.persistToDisk) {
                diskCache.set(saved.projection.thread.id, saved);
              }
              return Queue.offer(savedQueue, saved.projection.thread.id).pipe(Effect.asVoid);
            }),
          removeThread: () => Effect.void,
          loadServerConfig: () => Effect.succeedNone,
          saveServerConfig: () => Effect.void,
          loadVcsRefs: () => Effect.succeedNone,
          saveVcsRefs: () => Effect.void,
          removeVcsRefs: () => Effect.void,
          clearVcsRefs: () => Effect.void,
          clear: () => Effect.void,
        }),
      ),
      Layer.succeed(
        ThreadSnapshotLoader.ThreadSnapshotLoader,
        ThreadSnapshotLoader.ThreadSnapshotLoader.of({
          load: () =>
            Effect.sync(() => {
              httpLoads += 1;
              return {
                _tag: "present" as const,
                snapshot,
                ...(snapshot.historyCursor === undefined
                  ? {}
                  : {
                      history: {
                        historyCursor: snapshot.historyCursor,
                        hasMoreHistory: snapshot.hasMoreHistory ?? false,
                        latestLocalTurnOrdinal: snapshot.latestLocalTurnOrdinal ?? null,
                      },
                    }),
              };
            }),
        }),
      ),
    ),
  );
  const raw = createEnvironmentThreadStateAtoms(
    runtime,
    options?.inactiveResumeCacheLimit === undefined
      ? undefined
      : { inactiveResumeCacheLimit: options.inactiveResumeCacheLimit },
  );
  const details = createEnvironmentThreadDetailAtoms(raw.stateAtom);
  const ref = { environmentId: TARGET.environmentId, threadId: THREAD_ID };
  const stateAtom = details.stateAtom(ref);
  const makeRegistry = Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make({ defaultIdleTTL: 60_000, timeoutResolution: 1 })),
    (registry) => Effect.sync(() => registry.dispose()),
  );
  const registry = yield* makeRegistry;

  return {
    registry,
    makeRegistry,
    rawAtoms: raw,
    stateAtom,
    details,
    ref,
    subscriptions,
    savedQueue,
    olderLoads,
    replaceSession: SubscriptionRef.set(supervisor.session, Option.some({ ...session })),
    entries: environmentRegistry.entries,
    loadEarlier: () => historyController.loadEarlier(TARGET.environmentId, THREAD_ID),
    counts: () => ({ httpLoads, diskLoads, opened, active }),
  };
});

function observeState(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<EnvironmentThreadState>,
  predicate: (state: EnvironmentThreadState) => boolean,
) {
  return AtomRegistry.toStream(registry, atom).pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
}

function currentThread(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<EnvironmentThreadState>,
) {
  return Option.getOrThrow(registry.get(atom).data);
}

describe("createEnvironmentThreadStateAtoms", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.effect("keeps warm data and resumes a completed cursor without loading another snapshot", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const unmount = h.registry.mount(h.stateAtom);
      const first = yield* Queue.take(h.subscriptions);
      yield* Queue.offer(first.events, {
        kind: "event",
        sequence: 8,
        event: {
          id: EventId.make("metadata-1"),
          type: "thread.metadata-updated",
          threadId: THREAD_ID,
          occurredAt: THREAD.thread.updatedAt,
          payload: { ...THREAD.thread, title: "Retained title" },
        },
      });
      yield* Queue.offer(first.events, { kind: "synchronized" });
      yield* observeState(h.registry, h.stateAtom, (state) => state.status === "live");
      const before = currentThread(h.registry, h.stateAtom);
      unmount();
      yield* Deferred.await(first.closed);
      const remount = h.registry.mount(h.stateAtom);
      expect(currentThread(h.registry, h.stateAtom)).toBe(before);
      const next = yield* Queue.take(h.subscriptions);
      expect(next.afterSequence).toBe(8);
      expect(h.counts()).toEqual({ httpLoads: 0, diskLoads: 1, opened: 2, active: 1 });
      remount();
      yield* Deferred.await(next.closed);
    }),
  );

  it.effect("cancels older-page work on unmount and permits it again on a warm return", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        snapshot: {
          ...SNAPSHOT,
          historyCursor: "older-1",
          hasMoreHistory: true,
        },
      });
      const unmount = h.registry.mount(h.stateAtom);
      const first = yield* Queue.take(h.subscriptions);
      yield* Queue.offer(first.events, { kind: "synchronized" });
      yield* observeState(h.registry, h.stateAtom, (state) => state.status === "live");
      const loading = yield* h.loadEarlier().pipe(Effect.forkScoped);
      const older = yield* Queue.take(h.olderLoads);
      expect(h.registry.get(h.stateAtom).history.loading).toBe(true);
      unmount();
      yield* Deferred.await(first.closed);
      yield* Deferred.await(older.closed);
      yield* Fiber.await(loading);
      const remount = h.registry.mount(h.stateAtom);
      const next = yield* Queue.take(h.subscriptions);
      expect(h.registry.get(h.stateAtom).history.loading).toBe(false);
      const retrying = yield* h.loadEarlier().pipe(Effect.forkScoped);
      const retried = yield* Queue.take(h.olderLoads);
      expect(retried.cursor).toBe("older-1");
      expect(h.counts().httpLoads).toBe(0);
      remount();
      yield* Deferred.await(next.closed);
      yield* Deferred.await(retried.closed);
      yield* Fiber.await(retrying);
    }),
  );

  it.effect("opens from the bounded socket snapshot without HTTP and merges older history", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ socketSnapshot: false });
      const unmount = h.registry.mount(h.stateAtom);
      const subscription = yield* Queue.take(h.subscriptions);
      expect(subscription.afterSequence).toBeUndefined();

      yield* Queue.offer(subscription.events, {
        kind: "snapshot",
        snapshotSequence: 12,
        projection: THREAD,
        historyCursor: "socket-older-1",
        hasMoreHistory: true,
        latestLocalTurnOrdinal: 4,
      });
      yield* Queue.offer(subscription.events, { kind: "synchronized" });
      yield* observeState(
        h.registry,
        h.stateAtom,
        (state) => state.status === "live" && state.history.historyCursor === "socket-older-1",
      );

      const loading = yield* h.loadEarlier().pipe(Effect.forkScoped);
      const request = yield* Queue.take(h.olderLoads);
      expect(request.cursor).toBe("socket-older-1");
      const olderItem = {
        id: TurnItemId.make("socket-fallback-older-item"),
        type: "command_execution" as const,
        threadId: THREAD_ID,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed" as const,
        title: "Earlier command",
        input: "pwd",
        output: "/workspace",
        exitCode: 0,
        startedAt: THREAD.thread.createdAt,
        completedAt: THREAD.thread.createdAt,
        updatedAt: THREAD.thread.createdAt,
      };
      yield* Deferred.succeed(request.response, {
        snapshotSequence: 12,
        items: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: THREAD_ID,
            sourceItemId: olderItem.id,
            item: olderItem,
          },
        ],
        nextCursor: null,
        hasMoreHistory: false,
      });
      expect(yield* Fiber.join(loading)).toEqual({ _tag: "loaded" });

      const state = h.registry.get(h.stateAtom);
      expect(Option.getOrThrow(state.data).visibleTurnItems.map((row) => row.sourceItemId)).toEqual(
        [olderItem.id],
      );
      expect(state.history).toMatchObject({
        historyCursor: null,
        hasMoreHistory: false,
        loading: false,
        error: null,
        expanded: true,
        latestLocalTurnOrdinal: 4,
      });
      expect(h.counts().httpLoads).toBe(0);

      unmount();
      yield* Deferred.await(subscription.closed);
    }),
  );
});

it.effect("keeps snapshot boundaries and completion markers ordered inside a replay batch", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness();
    const unmount = h.registry.mount(h.stateAtom);
    const first = yield* Queue.take(h.subscriptions);
    const title = (sequence: number, value: string): OrchestrationV2ThreadStreamItem => ({
      kind: "event",
      sequence,
      event: {
        id: EventId.make(`batch-title-${sequence}`),
        type: "thread.metadata-updated",
        threadId: THREAD_ID,
        occurredAt: THREAD.thread.updatedAt,
        payload: { ...THREAD.thread, title: value },
      },
    });
    yield* Queue.offerAll(first.events, [
      title(8, "Before snapshot"),
      {
        kind: "snapshot",
        snapshotSequence: 20,
        projection: THREAD,
        historyCursor: "older-batch",
        hasMoreHistory: true,
        latestLocalTurnOrdinal: 10,
      },
      title(21, "After snapshot"),
      title(19, "Stale replay"),
      { kind: "synchronized" },
    ]);
    const state = yield* observeState(h.registry, h.stateAtom, (value) => value.status === "live");
    expect(Option.getOrThrow(state.data).thread.title).toBe("After snapshot");
    expect(state.history.historyCursor).toBe("older-batch");
    expect(state.history.latestLocalTurnOrdinal).toBe(10);
    unmount();
    yield* Deferred.await(first.closed);
    const remount = h.registry.mount(h.stateAtom);
    const next = yield* Queue.take(h.subscriptions);
    expect(next.afterSequence).toBe(21);
    remount();
    yield* Deferred.await(next.closed);
  }),
);

describe("createEnvironmentThreadStateAtoms inactive LRU eviction", () => {
  const snapshotForThread = (
    id: string,
    sequence: number,
    overrides?: Partial<OrchestrationV2ThreadProjection>,
  ): readonly [ThreadId, OrchestrationV2ThreadDetailSnapshot] => {
    const threadId = ThreadId.make(id);
    const projection: OrchestrationV2ThreadProjection = {
      ...v2Projection,
      ...overrides,
      thread: {
        ...v2Projection.thread,
        ...overrides?.thread,
        id: threadId,
        title: `Thread ${id}`,
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      },
    };
    return [threadId, { snapshotSequence: sequence, projection }] as const;
  };

  it.effect(
    "evicts oldest inactive persisted thread beyond LRU capacity and reloads cleanly on revisit",
    () =>
      Effect.gen(function* () {
        const [t1, s1] = snapshotForThread("lru-1", 11);
        const [t2, s2] = snapshotForThread("lru-2", 12);
        const [t3, s3] = snapshotForThread("lru-3", 13);
        const h = yield* makeHarness({
          snapshotsByThreadId: new Map([
            [t1, s1],
            [t2, s2],
            [t3, s3],
          ]),
          inactiveResumeCacheLimit: 2,
          persistToDisk: true,
        });
        const atomFor = (threadId: ThreadId) =>
          h.details.stateAtom({ environmentId: TARGET.environmentId, threadId });

        const openAndClose = (threadId: ThreadId) =>
          Effect.gen(function* () {
            const atom = atomFor(threadId);
            const unmount = h.registry.mount(atom);
            const sub = yield* Queue.take(h.subscriptions);
            yield* Queue.offer(sub.events, { kind: "synchronized" });
            yield* observeState(h.registry, atom, (state) => state.status === "live");
            unmount();
            yield* Deferred.await(sub.closed);
            const savedId = yield* Queue.take(h.savedQueue);
            expect(savedId).toBe(threadId);
            return sub;
          });

        // Open and close t1, t2, t3 in sequence with limit=2 -> t1 should be evicted.
        yield* openAndClose(t1);
        yield* openAndClose(t2);
        yield* openAndClose(t3);
        expect(h.counts().diskLoads).toBe(3);

        // Revisiting warm t2 does NOT hit disk and keeps its warm snapshot immediately.
        const t2Atom = atomFor(t2);
        const unmountT2 = h.registry.mount(t2Atom);
        expect(Option.getOrThrow(h.registry.get(t2Atom).data).thread.title).toBe("Thread lru-2");
        const t2Sub = yield* Queue.take(h.subscriptions);
        expect(t2Sub.afterSequence).toBe(12);
        expect(h.counts().diskLoads).toBe(3);
        unmountT2();
        yield* Deferred.await(t2Sub.closed);

        // Revisiting evicted t1 reloads transparently from persisted cache and resumes by cursor.
        const t1Atom = atomFor(t1);
        const unmountT1 = h.registry.mount(t1Atom);
        const t1Sub = yield* Queue.take(h.subscriptions);
        expect(t1Sub.afterSequence).toBe(11);
        expect(h.counts().diskLoads).toBe(4);
        yield* Queue.offer(t1Sub.events, { kind: "synchronized" });
        const restored = yield* observeState(
          h.registry,
          t1Atom,
          (state) => state.status === "live",
        );
        expect(Option.getOrThrow(restored.data).thread.title).toBe("Thread lru-1");
        unmountT1();
        yield* Deferred.await(t1Sub.closed);
      }),
  );

  it.effect(
    "protects running, pending user-input, unpersisted, and mounted threads from LRU eviction",
    () =>
      Effect.gen(function* () {
        const runningId = ThreadId.make("protected-running");
        const pendingInputId = ThreadId.make("protected-input");
        const unpersistedId = ThreadId.make("protected-unpersisted");
        const mountedId = ThreadId.make("protected-mounted");
        const fillerId = ThreadId.make("evictable-filler");

        const [, runningSnapshot] = snapshotForThread(runningId, 21, {
          runs: [
            {
              id: RunId.make("run-1"),
              threadId: runningId,
              providerInstanceId: v2Projection.thread.providerInstanceId,
              modelSelection: v2Projection.thread.modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              status: "running",
              createdAt: v2Projection.updatedAt,
              startedAt: v2Projection.updatedAt,
              completedAt: null,
              updatedAt: v2Projection.updatedAt,
              error: null,
              sourceMessageId: null,
              stopRequestedAt: null,
            } as never,
          ],
        });
        const [, pendingInputSnapshot] = snapshotForThread(pendingInputId, 22, {
          runtimeRequests: [
            {
              id: RuntimeRequestId.make("req-1"),
              threadId: pendingInputId,
              runId: null,
              providerThreadId: null,
              providerTurnId: null,
              kind: "user_input",
              status: "pending",
              title: "Need confirmation",
              detail: null,
              questions: [],
              createdAt: v2Projection.updatedAt,
              updatedAt: v2Projection.updatedAt,
              resolvedAt: null,
            } as never,
          ],
          turnItems: [
            {
              id: TurnItemId.make("req-item-1"),
              type: "user_input_request",
              threadId: pendingInputId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "waiting",
              requestId: RuntimeRequestId.make("req-1"),
              questions: [],
              startedAt: v2Projection.updatedAt,
              completedAt: null,
              updatedAt: v2Projection.updatedAt,
            } as never,
          ],
        });
        const [, unpersistedSnapshot] = snapshotForThread(unpersistedId, 23);
        const [, mountedSnapshot] = snapshotForThread(mountedId, 24);
        const [, fillerSnapshot] = snapshotForThread(fillerId, 25);

        const h = yield* makeHarness({
          snapshotsByThreadId: new Map([
            [runningId, runningSnapshot],
            [pendingInputId, pendingInputSnapshot],
            [unpersistedId, unpersistedSnapshot],
            [mountedId, mountedSnapshot],
            [fillerId, fillerSnapshot],
          ]),
          inactiveResumeCacheLimit: 0,
          persistToDisk: true,
          failSaveThreadIds: new Set([unpersistedId]),
        });
        const atomFor = (threadId: ThreadId) =>
          h.details.stateAtom({ environmentId: TARGET.environmentId, threadId });

        const mountLive = (threadId: ThreadId) =>
          Effect.gen(function* () {
            const atom = atomFor(threadId);
            const unmount = h.registry.mount(atom);
            const sub = yield* Queue.take(h.subscriptions);
            yield* Queue.offer(sub.events, { kind: "synchronized" });
            yield* observeState(h.registry, atom, (state) => state.status === "live");
            return { atom, unmount, sub };
          });

        // Keep mountedId mounted throughout.
        const mounted = yield* mountLive(mountedId);

        // Open and close each protected thread + one evictable filler with limit=0.
        for (const id of [runningId, pendingInputId, unpersistedId, fillerId]) {
          const opened = yield* mountLive(id);
          opened.unmount();
          yield* Deferred.await(opened.sub.closed);
        }
        const diskLoadsBeforeRevisit = h.counts().diskLoads;

        // Every protected thread stays warm in memory (zero extra disk loads on revisit).
        for (const [id, expectedSeq] of [
          [runningId, 21],
          [pendingInputId, 22],
          [unpersistedId, 23],
        ] as const) {
          const atom = atomFor(id);
          const unmount = h.registry.mount(atom);
          expect(Option.isSome(h.registry.get(atom).data)).toBe(true);
          const sub = yield* Queue.take(h.subscriptions);
          expect(sub.afterSequence).toBe(expectedSeq);
          unmount();
          yield* Deferred.await(sub.closed);
        }
        expect(h.counts().diskLoads).toBe(diskLoadsBeforeRevisit);

        // The inactive settled persisted filler WAS evicted (limit=0) and reloads from disk.
        const fillerAtom = atomFor(fillerId);
        const unmountFiller = h.registry.mount(fillerAtom);
        const fillerSub = yield* Queue.take(h.subscriptions);
        expect(fillerSub.afterSequence).toBe(25);
        expect(h.counts().diskLoads).toBe(diskLoadsBeforeRevisit + 1);
        unmountFiller();
        yield* Deferred.await(fillerSub.closed);

        // Mounted thread remained active and unaffected.
        expect(Option.getOrThrow(h.registry.get(mounted.atom).data).thread.id).toBe(mountedId);
        mounted.unmount();
        yield* Deferred.await(mounted.sub.closed);
      }),
  );
});
