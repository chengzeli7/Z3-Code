import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  IssueTrackerKind,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type HostPowerSnapshot,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  type PullRequestActivity,
  type PullRequestComment,
  type PullRequestDetail,
  PullRequestOperationError,
  SourceControlProviderKind,
  ThreadId,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderChangeRequestWatchFingerprint } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import { WatchCheckoutClaim } from "./watchOwnership.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";

const PROJECT_ID = ProjectId.make("pr-watch-reactor-project");
const THREAD_ID = ThreadId.make("pr-watch-reactor-thread");
const STARTED_AT = "2026-10-02T12:00:00.000Z";
const TEST_NOW = DateTime.makeUnsafe(STARTED_AT);

const testCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(2));

type WatchSyncCommand = Extract<
  OrchestrationV2InternalCommand,
  { readonly type: "thread.pull-request-watch.sync" }
>;
type WatchWake = NonNullable<WatchSyncCommand["wake"]>;

const baseHostPower: HostPowerSnapshot = {
  source: "electron-main",
  idle: "false",
  idleSeconds: 0,
  locked: "false",
  suspended: false,
  onBattery: "false",
  lowPowerMode: "false",
  thermalState: "nominal",
  stale: false,
  updatedAt: TEST_NOW,
};

function makeWatch(overrides: Partial<ThreadPullRequestWatch> = {}): ThreadPullRequestWatch {
  return {
    startedAt: STARTED_AT,
    headSha: "aaaaaaaaaa",
    failedChecks: [],
    passed: true,
    passedChecks: ["lint"],
    remarksThrough: STARTED_AT,
    remarkIds: [],
    conflicting: false,
    wakes: 0,
    checksPending: false,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    provider: SourceControlProviderKind.make("github"),
    capabilities: {
      diff: true,
      comment: true,
      actions: [],
      mergeMethods: [],
      search: false,
      checksAlwaysReport: true,
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    viewerPermissions: {
      actions: [],
      comment: true,
      resolve: true,
      verdicts: [],
      requestReviewers: false,
    },
    projectId: PROJECT_ID,
    projectTitle: "Watch test",
    workspaceRoot: "/workspace/watch",
    repository: "pingdotgg/t3code",
    number: 42,
    title: "Watched PR",
    body: "",
    url: "https://github.com/pingdotgg/t3code/pull/42",
    author: { login: "agent-user", name: null, avatarUrl: null },
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    headBranch: "feature",
    headSha: "aaaaaaaaaa",
    baseBranch: "main",
    createdAt: STARTED_AT,
    updatedAt: STARTED_AT,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [{ name: "lint", status: "success", description: null, url: null, required: true }],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    viewer: "agent-user",
    ...overrides,
  };
}

function makeReview(
  id: string,
  createdAt: string,
  body: string,
  reviewState = "CHANGES_REQUESTED",
): PullRequestComment {
  return {
    id,
    kind: "review",
    author: { login: "reviewer", name: null, avatarUrl: null },
    body,
    createdAt,
    editedAt: null,
    url: `https://github.com/pingdotgg/t3code/pull/42#pullrequestreview-${id}`,
    path: null,
    reviewState,
  };
}

function makeHarness(input: {
  readonly initialPower: HostPowerSnapshot;
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly getDetail: () => PullRequestDetail;
  readonly getActivity: () => PullRequestActivity;
  readonly getFingerprint: () => ProviderChangeRequestWatchFingerprint | null;
  readonly changes?: () => Stream.Stream<void>;
}) {
  return Effect.gen(function* () {
    let currentWatch: ThreadPullRequestWatch | undefined = makeWatch();
    let currentPower = input.initialPower;
    let detailReadCount = 0;
    let sweepListingCount = 0;
    const wakes: Array<WatchWake> = [];
    const wakeEvents = yield* Queue.unbounded<WatchWake>();
    const detailReads = yield* Queue.unbounded<void>();
    const powerChanges = yield* PubSub.sliding<HostPowerSnapshot>(1);

    const makeLink = (): ThreadPullRequestLink => ({
      host: "github.com",
      repository: "pingdotgg/t3code",
      number: 42,
      url: "https://github.com/pingdotgg/t3code/pull/42",
      source: "agent",
      linkedAt: STARTED_AT,
      snapshot: {
        state: "open",
        title: "Watched PR",
        headBranch: "feature",
        baseBranch: "main",
        isDraft: false,
        reviewDecision: "changes-requested",
        updatedAt: STARTED_AT,
        syncedAt: STARTED_AT,
      },
      stack: null,
      ...(currentWatch === undefined ? {} : { watch: currentWatch }),
    });

    const hostPowerLayer = Layer.succeed(
      HostPowerMonitor.HostPowerMonitor,
      HostPowerMonitor.HostPowerMonitor.of({
        snapshot: Effect.sync(() => currentPower),
        report: (next) =>
          Effect.sync(() => {
            currentPower = next;
          }).pipe(Effect.andThen(PubSub.publish(powerChanges, next)), Effect.asVoid),
        streamChanges: Stream.fromPubSub(powerChanges),
      }),
    );

    const backgroundPolicyLayer = BackgroundPolicy.layer.pipe(
      Layer.provide(Layer.merge(hostPowerLayer, ServerSettings.layerTest(input.settings ?? {}))),
    );

    const layer = Layer.mergeAll(
      Layer.succeed(SecureRandom.SecureRandom, testCrypto),
      backgroundPolicyLayer,
      Layer.succeed(Orchestrator.OrchestratorV2, {
        streamDomainEvents: Stream.empty,
        dispatch: (command: OrchestrationV2InternalCommand) =>
          Effect.gen(function* () {
            if (command.type === "thread.pull-request-watch.sync") {
              currentWatch = command.watch ?? undefined;
              if (command.wake !== undefined) {
                wakes.push(command.wake);
                yield* Queue.offer(wakeEvents, command.wake);
              }
            }
            return {
              sequence: 1,
              storedEvents: [],
            };
          }),
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        getThreadsWithPullRequests: () =>
          Effect.sync(() => {
            sweepListingCount += 1;
            return [
              {
                id: THREAD_ID,
                projectId: PROJECT_ID,
                lineage: {
                  rootThreadId: THREAD_ID,
                  parentThreadId: null,
                  relationshipToParent: null,
                },
                settledOverride: null,
                settledAt: null,
                pullRequests: [makeLink()],
              },
            ];
          }),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Layer.succeed(PullRequestService.PullRequestService, {
        pollsChecks: () => false,
        withSharedProjectReads: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
        watchFingerprint: () => Effect.sync(input.getFingerprint),
        invalidate: () => Effect.void,
        detail: () =>
          Effect.sync(() => {
            detailReadCount += 1;
            return input.getDetail();
          }).pipe(Effect.tap(() => Queue.offer(detailReads, undefined))),
        activity: () => Effect.sync(input.getActivity),
        changes: () => Effect.succeed(input.changes ? input.changes() : Stream.never),
      } as unknown as PullRequestService.PullRequestService["Service"]),
    );

    const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(layer));
    return {
      reactor,
      detailReads,
      wakes,
      wakeEvents,
      getDetailReadCount: () => detailReadCount,
      getSweepListingCount: () => sweepListingCount,
      setPower: (next: Partial<HostPowerSnapshot>) => {
        currentPower = { ...currentPower, ...next };
      },
    };
  });
}

describe("PullRequestWatchReactor", () => {
  it.effect(
    "keeps sweeping and following feeds while host is locked, on battery, and in low-power mode",
    () =>
      Effect.gen(function* () {
        let remarksFingerprint = "0  0  0";
        let comments: ReadonlyArray<PullRequestComment> = [];
        const events = yield* Queue.unbounded<void>();
        const feedStarted = yield* Deferred.make<void>();

        const harness = yield* makeHarness({
          initialPower: {
            ...baseHostPower,
            locked: "true",
            onBattery: "true",
            lowPowerMode: "true",
          },
          settings: { backgroundActivityProfile: "battery-saver" },
          getDetail: () => makeDetail(),
          getActivity: () => ({
            comments,
            commentCount: comments.length,
            commentsTruncated: false,
            reviewThreads: [],
            commits: [],
          }),
          getFingerprint: () => ({ status: "open-green", remarks: remarksFingerprint }),
          changes: () =>
            Stream.fromEffectDrain(Deferred.succeed(feedStarted, undefined)).pipe(
              Stream.concat(Stream.fromQueue(events)),
            ),
        });

        yield* harness.reactor.start();
        // Initial sweep runs and starts the change feed despite lock + battery-saver.
        yield* Queue.take(harness.detailReads);
        yield* Deferred.await(feedStarted);
        assert.lengthOf(harness.wakes, 0);

        // Next scheduled sweep while still locked detects a new review and wakes the thread.
        comments = [makeReview("r1", "2026-10-02T12:03:00.000Z", "Please add a guard.")];
        remarksFingerprint = "0  1  0";
        yield* TestClock.adjust("2 minutes");
        const firstWake = yield* Queue.take(harness.wakeEvents);
        assert.include(firstWake.text, "Please add a guard.");

        // Change feed also continues waking while still locked.
        comments = [
          ...comments,
          makeReview("r2", "2026-10-02T12:04:00.000Z", "Follow-up requested change."),
        ];
        remarksFingerprint = "0  2  0";
        yield* Queue.offer(events, undefined);
        const secondWake = yield* Queue.take(harness.wakeEvents);
        assert.include(secondWake.text, "Follow-up requested change.");
        assert.lengthOf(harness.wakes, 2);
      }),
  );

  it.effect(
    "pauses sweeps during host suspend or serious thermal pressure, then catches up and restarts ended feeds on recovery",
    () =>
      Effect.gen(function* () {
        let remarksFingerprint = "0  0  0";
        let comments: ReadonlyArray<PullRequestComment> = [];
        let feedStartCount = 0;
        const firstFeedStarted = yield* Deferred.make<void>();
        const endFirstFeed = yield* Deferred.make<void>();
        const firstFeedEnded = yield* Deferred.make<void>();
        const secondFeedStarted = yield* Deferred.make<void>();

        const harness = yield* makeHarness({
          initialPower: baseHostPower,
          getDetail: () => makeDetail(),
          getActivity: () => ({
            comments,
            commentCount: comments.length,
            commentsTruncated: false,
            reviewThreads: [],
            commits: [],
          }),
          getFingerprint: () => ({ status: "open-green", remarks: remarksFingerprint }),
          changes: () =>
            Stream.unwrap(
              Effect.gen(function* () {
                feedStartCount += 1;
                if (feedStartCount === 1) {
                  yield* Deferred.succeed(firstFeedStarted, undefined);
                  return Stream.fromEffectDrain(Deferred.await(endFirstFeed)).pipe(
                    Stream.ensuring(
                      Deferred.succeed(firstFeedEnded, undefined).pipe(Effect.asVoid),
                    ),
                  );
                }
                yield* Deferred.succeed(secondFeedStarted, undefined);
                return Stream.never;
              }),
            ),
        });

        yield* harness.reactor.start();
        yield* Queue.take(harness.detailReads);
        yield* Deferred.await(firstFeedStarted);
        assert.equal(feedStartCount, 1);

        // Simulate host sleep: scheduled sweep is skipped and the existing feed terminates.
        harness.setPower({ suspended: true });
        yield* Deferred.succeed(endFirstFeed, undefined);
        yield* Deferred.await(firstFeedEnded);

        comments = [makeReview("r1", "2026-10-02T12:03:00.000Z", "Missed while asleep.")];
        remarksFingerprint = "0  1  0";
        const listingsBeforeSuspend = harness.getSweepListingCount();
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.getSweepListingCount(), listingsBeforeSuspend);
        assert.lengthOf(harness.wakes, 0);

        // Thermal pressure keeps sweeps paused even after wake.
        harness.setPower({ suspended: false, thermalState: "serious" });
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.getSweepListingCount(), listingsBeforeSuspend);
        assert.lengthOf(harness.wakes, 0);

        // Critical thermal pressure also pauses sweeps.
        harness.setPower({ thermalState: "critical" });
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.getSweepListingCount(), listingsBeforeSuspend);
        assert.lengthOf(harness.wakes, 0);

        // Recovery resumes sweeping, wakes for missed comments, and restarts the ended change feed.
        harness.setPower({ thermalState: "nominal" });
        yield* TestClock.adjust("2 minutes");
        const recoveredWake = yield* Queue.take(harness.wakeEvents);
        yield* Deferred.await(secondFeedStarted);
        assert.equal(feedStartCount, 2);
        assert.include(recoveredWake.text, "Missed while asleep.");
      }),
  );

  it.effect(
    "wakes for consecutive CHANGES_REQUESTED reviews via change feed even when watchFingerprint is unavailable",
    () =>
      Effect.gen(function* () {
        let comments: ReadonlyArray<PullRequestComment> = [];
        const events = yield* Queue.unbounded<void>();
        const feedStarted = yield* Deferred.make<void>();

        const harness = yield* makeHarness({
          initialPower: { ...baseHostPower, locked: "true" },
          getDetail: () => makeDetail(),
          getActivity: () => ({
            comments,
            commentCount: comments.length,
            commentsTruncated: false,
            reviewThreads: [],
            commits: [],
          }),
          // No fingerprint and unchanged snapshot (e.g. PullRequestSyncReactor paused while locked).
          getFingerprint: () => null,
          changes: () =>
            Stream.fromEffectDrain(Deferred.succeed(feedStarted, undefined)).pipe(
              Stream.concat(Stream.fromQueue(events)),
            ),
        });

        yield* harness.reactor.start();
        yield* Queue.take(harness.detailReads);
        yield* Deferred.await(feedStarted);

        comments = [makeReview("cr-1", "2026-10-02T12:01:00.000Z", "First requested change.")];
        yield* Queue.offer(events, undefined);
        const firstWake = yield* Queue.take(harness.wakeEvents);
        assert.include(firstWake.text, "First requested change.");

        // Second CHANGES_REQUESTED review with empty body and unchanged PR snapshot still wakes.
        comments = [...comments, makeReview("cr-2", "2026-10-02T12:02:00.000Z", "")];
        yield* Queue.offer(events, undefined);
        const secondWake = yield* Queue.take(harness.wakeEvents);
        assert.include(secondWake.text, "reviewer: CHANGES_REQUESTED");
        assert.lengthOf(harness.wakes, 2);
      }),
  );

  it.effect(
    "keeps domain event subscription non-blocking while PR host is frozen, coalesces duplicate keys, and reconciles on overflow",
    () =>
      Effect.gen(function* () {
        const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
        const syncSubscribed = yield* Deferred.make<void>();
        const syncedEventsSeen = yield* Queue.unbounded<string>();
        const firstReadEntered = yield* Deferred.make<void>();
        const releaseHost = yield* Deferred.make<void>();
        const readNumbers = yield* Queue.unbounded<number>();
        const syncedLinks: Array<ThreadPullRequestLink> = [];
        let hostFrozen = true;
        let activeReadCount = 0;

        const makeLinkFor = (number: number): ThreadPullRequestLink => ({
          host: "github.com",
          repository: "pingdotgg/t3code",
          number,
          url: `https://github.com/pingdotgg/t3code/pull/${number}`,
          source: "agent",
          linkedAt: STARTED_AT,
          snapshot: {
            state: "open",
            title: `PR #${number}`,
            headBranch: `feature-${number}`,
            baseBranch: "main",
            isDraft: false,
            reviewDecision: null,
            updatedAt: STARTED_AT,
            syncedAt: STARTED_AT,
          },
          stack: null,
          watch: makeWatch(),
        });

        const hostPowerLayer = Layer.succeed(
          HostPowerMonitor.HostPowerMonitor,
          HostPowerMonitor.HostPowerMonitor.of({
            snapshot: Effect.succeed(baseHostPower),
            report: () => Effect.void,
            streamChanges: Stream.empty,
          }),
        );
        const backgroundPolicyLayer = BackgroundPolicy.layer.pipe(
          Layer.provide(Layer.merge(hostPowerLayer, ServerSettings.layerTest({}))),
        );

        let sweepCount = 0;
        const layer = Layer.mergeAll(
          Layer.succeed(SecureRandom.SecureRandom, testCrypto),
          backgroundPolicyLayer,
          Layer.succeed(Orchestrator.OrchestratorV2, {
            streamDomainEvents: Stream.fromPubSub(domainEvents),
            streamDomainEventsByType: <Type extends OrchestrationV2DomainEvent["type"]>(
              eventType: Type,
            ) =>
              Stream.unwrap(
                PubSub.subscribe(domainEvents).pipe(
                  Effect.tap(() => Deferred.succeed(syncSubscribed, undefined)),
                  Effect.map((subscription) =>
                    Stream.fromSubscription(subscription).pipe(
                      Stream.filter(
                        (event): event is Orchestrator.OrchestrationV2DomainEventByType<Type> =>
                          event.type === eventType,
                      ),
                      Stream.tap((event) => Queue.offer(syncedEventsSeen, event.id)),
                    ),
                  ),
                ),
              ),
            dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
          } as unknown as Orchestrator.OrchestratorV2["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            getThreadsWithPullRequests: () =>
              Effect.sync(() => {
                sweepCount += 1;
                return syncedLinks.length === 0
                  ? []
                  : [
                      {
                        id: THREAD_ID,
                        projectId: PROJECT_ID,
                        lineage: {
                          rootThreadId: THREAD_ID,
                          parentThreadId: null,
                          relationshipToParent: null,
                        },
                        settledOverride: null,
                        settledAt: null,
                        pullRequests: [...syncedLinks],
                      },
                    ];
              }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          Layer.succeed(PullRequestService.PullRequestService, {
            pollsChecks: () => false,
            withSharedProjectReads: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
            watchFingerprint: () => Effect.succeed({ status: "open-green", remarks: "0  0  0" }),
            invalidate: () => Effect.void,
            detail: ({ number }: { readonly number: number }) =>
              Effect.gen(function* () {
                activeReadCount += 1;
                if (hostFrozen) {
                  yield* Deferred.succeed(firstReadEntered, undefined);
                  yield* Deferred.await(releaseHost);
                }
                yield* Queue.offer(readNumbers, number);
                return makeDetail({ number });
              }),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
            changes: () => Effect.succeed(Stream.never),
          } as unknown as PullRequestService.PullRequestService["Service"]),
        );

        const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(layer));
        yield* reactor.start();
        yield* Deferred.await(syncSubscribed);

        // Trigger a watch sync for the first pull request; worker enters detail() and freezes on the PR host.
        const link101 = makeLinkFor(101);
        syncedLinks.push(link101);
        const emitSync = (id: string, links: ReadonlyArray<ThreadPullRequestLink>) =>
          PubSub.publish(domainEvents, {
            id: EventId.make(id),
            type: "thread.pull-request-synced",
            threadId: THREAD_ID,
            occurredAt: TEST_NOW,
            payload: { pullRequests: links } as never,
          });

        yield* emitSync("sync:101:initial", [link101]);
        assert.equal(yield* Queue.take(syncedEventsSeen), "sync:101:initial");
        yield* Deferred.await(firstReadEntered);

        // 2. While the PR host is completely frozen, emit duplicate updates + >64 distinct PRs
        //    to verify the subscription callback drains immediately without blocking and triggers
        //    overflow full-reconcile instead of growing unboundedly.
        const link102 = makeLinkFor(102);
        syncedLinks.push(link102);
        for (let duplicate = 0; duplicate < 5; duplicate += 1) {
          yield* emitSync(`sync:102:dup:${duplicate}`, [link102]);
        }
        for (let num = 200; num < 270; num += 1) {
          const link = makeLinkFor(num);
          if (num === 269) syncedLinks.push(link);
          yield* emitSync(`sync:${num}`, [link]);
        }
        // Subscription fiber must consume all 75 domain events immediately while host is frozen.
        const drainedIds = yield* Queue.takeN(syncedEventsSeen, 75);
        assert.lengthOf(drainedIds, 75);
        assert.equal(activeReadCount, 1);

        // Unfreeze PR host so the first read finishes and overflow full reconcile sweeps all newly synced watches.
        hostFrozen = false;
        const sweepsBeforeRelease = sweepCount;
        yield* Deferred.succeed(releaseHost, undefined);

        const observed = new Set<number>();
        while (observed.size < 3) {
          observed.add(yield* Queue.take(readNumbers));
        }
        assert.isTrue(observed.has(101));
        assert.isTrue(observed.has(102));
        assert.isTrue(observed.has(269));
        assert.isAbove(sweepCount, sweepsBeforeRelease);
      }),
  );

  it.effect(
    "ends watches without reading the host for cross-machine delegated threads and Guagua manager threads while keeping normal forks sweeping",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-reactor-role-" });
          const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
          yield* fs.makeDirectory(path.join(dotWorkspace, "state"), { recursive: true });

          const dotProjectId = ProjectId.make("proj-dot-reactor");
          const managerThreadId = ThreadId.make("thread-manager-reactor");
          const remoteSubagentId = ThreadId.make("thread-remote-subagent-reactor");
          const forkThreadId = ThreadId.make("thread-fork-reactor");
          yield* fs.writeFileString(
            path.join(dotWorkspace, "state", "main_thread.json"),
            JSON.stringify({ thread_id: managerThreadId }),
          );

          const makeWatchedLink = (number: number): ThreadPullRequestLink => ({
            host: "github.com",
            repository: "pingdotgg/t3code",
            number,
            url: `https://github.com/pingdotgg/t3code/pull/${number}`,
            source: "agent",
            linkedAt: STARTED_AT,
            snapshot: null,
            stack: null,
            watch: makeWatch(),
          });

          const stopped = yield* Queue.unbounded<{
            readonly threadId: ThreadId;
            readonly number: number;
          }>();
          const detailReads = yield* Queue.unbounded<number>();

          const managerThread: ProjectionStore.ProjectionThreadPullRequests = {
            id: managerThreadId,
            projectId: dotProjectId,
            title: "Renamed Console",
            pinnedAt: TEST_NOW,
            archivedAt: null,
            lineage: {
              rootThreadId: managerThreadId,
              parentThreadId: null,
              relationshipToParent: null,
            },
            settledOverride: null,
            settledAt: null,
            pullRequests: [makeWatchedLink(301)],
          };
          const remoteSubagentThread: ProjectionStore.ProjectionThreadPullRequests = {
            id: remoteSubagentId,
            projectId: PROJECT_ID,
            title: "Remote child",
            pinnedAt: null,
            archivedAt: null,
            lineage: {
              rootThreadId: remoteSubagentId,
              parentThreadId: null,
              relationshipToParent: null,
            },
            delegatedFrom: {
              environmentId: EnvironmentId.make("env-laptop"),
              threadId: ThreadId.make("parent-laptop"),
              title: "Laptop Parent",
            },
            settledOverride: null,
            settledAt: null,
            pullRequests: [makeWatchedLink(302)],
          };
          const forkThread: ProjectionStore.ProjectionThreadPullRequests = {
            id: forkThreadId,
            projectId: PROJECT_ID,
            title: "Normal fork",
            pinnedAt: null,
            archivedAt: null,
            lineage: {
              rootThreadId: ThreadId.make("root-1"),
              parentThreadId: ThreadId.make("root-1"),
              relationshipToParent: "fork",
            },
            settledOverride: null,
            settledAt: null,
            pullRequests: [makeWatchedLink(303)],
          };

          const hostPowerLayer = Layer.succeed(
            HostPowerMonitor.HostPowerMonitor,
            HostPowerMonitor.HostPowerMonitor.of({
              snapshot: Effect.succeed(baseHostPower),
              report: () => Effect.void,
              streamChanges: Stream.empty,
            }),
          );
          const backgroundPolicyLayer = BackgroundPolicy.layer.pipe(
            Layer.provide(Layer.merge(hostPowerLayer, ServerSettings.layerTest({}))),
          );

          const layer = Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(SecureRandom.SecureRandom, testCrypto),
            backgroundPolicyLayer,
            Layer.succeed(ProjectStore.ProjectStoreV2, {
              list: () =>
                Effect.succeed([
                  {
                    projectId: dotProjectId,
                    title: "Z3 Dot",
                    hasCustomTitle: false,
                    workspaceRoot: dotWorkspace,
                    defaultModelSelection: null,
                    defaultThreadEnvMode: null,
                    autoPull: false,
                    faviconPath: null,
                    projectIcon: null,
                    scripts: [],
                    trackedFolders: [],
                    pinnedAt: null,
                    archivedAt: null,
                    createdAt: STARTED_AT,
                    updatedAt: STARTED_AT,
                    deletedAt: null,
                  },
                  {
                    projectId: PROJECT_ID,
                    title: "App",
                    hasCustomTitle: false,
                    workspaceRoot: "/workspace/app",
                    defaultModelSelection: null,
                    defaultThreadEnvMode: null,
                    autoPull: false,
                    faviconPath: null,
                    projectIcon: null,
                    scripts: [],
                    trackedFolders: [],
                    pinnedAt: null,
                    archivedAt: null,
                    createdAt: STARTED_AT,
                    updatedAt: STARTED_AT,
                    deletedAt: null,
                  },
                ]),
            } as unknown as ProjectStore.ProjectStoreV2["Service"]),
            Layer.succeed(Orchestrator.OrchestratorV2, {
              streamDomainEvents: Stream.empty,
              dispatch: (command: OrchestrationV2InternalCommand) =>
                Effect.gen(function* () {
                  if (command.type === "thread.pull-request-watch.sync" && command.watch === null) {
                    yield* Queue.offer(stopped, {
                      threadId: command.threadId,
                      number: command.number,
                    });
                  }
                  return { sequence: 1, storedEvents: [] };
                }),
            } as unknown as Orchestrator.OrchestratorV2["Service"]),
            Layer.succeed(ProjectionStore.ProjectionStoreV2, {
              getThreadsWithPullRequests: () =>
                Effect.succeed([
                  managerThread,
                  remoteSubagentThread,
                  forkThread,
                  {
                    ...forkThread,
                    id: ThreadId.make("legacy-duplicate"),
                    pullRequests: [
                      {
                        ...makeWatchedLink(303),
                        watch: { ...makeWatch(), startedAt: "2000-01-01T00:00:00.000Z" },
                      },
                    ],
                  },
                ]),
              findThread: (id: ThreadId) =>
                Effect.succeed(
                  id === managerThreadId ? ({ ...managerThread, deletedAt: null } as never) : null,
                ),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
            Layer.succeed(PullRequestService.PullRequestService, {
              pollsChecks: () => false,
              withSharedProjectReads: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
              watchFingerprint: () => Effect.succeed({ status: "open-green", remarks: "0  0  0" }),
              invalidate: () => Effect.void,
              detail: ({ number }: { readonly number: number }) =>
                Queue.offer(detailReads, number).pipe(Effect.as(makeDetail({ number }))),
              activity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
              changes: () => Effect.succeed(Stream.never),
            } as unknown as PullRequestService.PullRequestService["Service"]),
          );

          const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(layer));
          yield* reactor.start();

          // Only the normal fork's PR is read from the host; manager and remote
          // delegated child watches are ended immediately without host reads.
          const stoppedItems = [
            yield* Queue.take(stopped),
            yield* Queue.take(stopped),
            yield* Queue.take(stopped),
          ];
          assert.deepEqual(
            stoppedItems.toSorted((left, right) => left.number - right.number),
            [
              { threadId: managerThreadId, number: 301 },
              { threadId: remoteSubagentId, number: 302 },
              { threadId: ThreadId.make("legacy-duplicate"), number: 303 },
            ],
          );
          assert.equal(yield* Queue.take(detailReads), 303);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by pull request watch tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerProjectionReplayTest = ProjectionReplay.layer.pipe(
  Layer.provide(
    Layer.merge(
      EventStore.layerFromOrchestrationEventStore.pipe(
        Layer.provide(RuntimeLayer.layerEventInfrastructure),
      ),
      ProjectionStore.layer,
    ),
  ),
  Layer.provide(layerDatabase),
);

const layerTest = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "pr-watch-reactor" },
    ProviderAdapterRegistry.layerFromAdapters([orchestrationAdapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: {
        providerInstances: {
          [modelSelection.instanceId]: { driver, enabled: true },
        },
      },
    },
  ),
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  layerProjectionReplayTest,
).pipe(Layer.provide(NodeCrypto.layer));

const layerWatchSource = (
  overrides: Partial<PullRequestWatchReactor.PullRequestWatchSource["Service"]> = {},
) =>
  Layer.succeed(PullRequestWatchReactor.PullRequestWatchSource, {
    detail: () => Effect.die("unused PullRequestWatchSource.detail"),
    activity: () =>
      Effect.succeed({
        comments: [],
        commentCount: 0,
        commentsTruncated: false,
        reviewThreads: [],
        commits: [],
      }),
    threadComments: () => Effect.succeed({ comments: [], nextCursor: null, hasMore: false }),
    checks: () => Effect.die("unused PullRequestWatchSource.checks"),
    pollsChecks: () => false,
    watchFingerprint: () => Effect.succeed(null),
    invalidate: () => Effect.void,
    changes: () => Effect.succeed(Stream.never),
    withSharedProjectReads: (effect) => effect,
    ...overrides,
  });

const watchedPullRequestDetail = (input: {
  readonly projectId: ProjectId;
  readonly number: number;
  readonly at: string;
}) =>
  ({
    provider: SourceControlProviderKind.make("github"),
    capabilities: {
      diff: true,
      comment: true,
      actions: [],
      mergeMethods: [],
      search: false,
      checksAlwaysReport: true,
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    viewerPermissions: {
      actions: [],
      comment: true,
      resolve: true,
      verdicts: [],
      requestReviewers: false,
    },
    projectId: input.projectId,
    projectTitle: "Watch wake",
    workspaceRoot: "/workspace/watch",
    repository: "pingdotgg/t3code",
    number: input.number,
    title: "Watched pull request",
    body: "",
    url: `https://github.com/pingdotgg/t3code/pull/${input.number}`,
    author: { login: "agent-user", name: null, avatarUrl: null },
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    headBranch: "feature",
    headSha: "abc1234def",
    baseBranch: "main",
    createdAt: input.at,
    updatedAt: input.at,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [{ name: "lint", status: "failure", description: null, url: null }],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    viewer: "agent-user",
  }) satisfies PullRequestDetail;

const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null;
  readonly createdAt: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: input.createdAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: input.defaultModelSelection,
        scripts: [],
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      },
    }),
  );

it.layer(layerTest)("PullRequestWatchReactor (source injection and merge lifecycle)", (it) => {
  it.effect("links an issue, syncs its snapshot, and unlinks it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("runtime-issue-links");
      const projectId = ProjectId.make("issue-link-project");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("issue-link-create"),
        threadId,
        projectId,
        title: "Issue links",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = {
        tracker: IssueTrackerKind.make("github"),
        host: "GitHub.com",
        scope: "Pingdotgg/T3code",
        key: "42",
      };
      yield* orchestrator.dispatch({
        type: "thread.issue.link",
        commandId: CommandId.make("issue-link-1"),
        threadId,
        ...key,
        projectId,
        url: "https://github.com/pingdotgg/t3code/issues/42",
        displayKey: "#42",
        title: "Issue links",
        source: "manual",
      });
      // A second link of the same issue, spelled differently, is a no-op.
      yield* orchestrator.dispatch({
        type: "thread.issue.link",
        commandId: CommandId.make("issue-link-2"),
        threadId,
        ...key,
        host: "github.com",
        scope: "pingdotgg/t3code",
        projectId,
        url: "https://github.com/pingdotgg/t3code/issues/42",
        displayKey: "#42",
        title: "Issue links, renamed",
        source: "agent",
      });
      yield* worker.drain();
      const linked = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(
        linked?.issues?.map(({ host, scope, key, source, title }) => ({
          host,
          scope,
          key,
          source,
          title,
        })),
        [
          {
            host: "github.com",
            scope: "Pingdotgg/T3code",
            key: "42",
            source: "manual",
            title: "Issue links",
          },
        ],
      );
      yield* orchestrator.dispatch({
        type: "thread.issue.unlink",
        commandId: CommandId.make("issue-unlink"),
        threadId,
        ...key,
      });
      yield* worker.drain();
      assert.deepEqual((yield* orchestrator.getThreadShell(threadId))?.issues, []);
      assert.deepEqual((yield* orchestrator.getThreadProjection(threadId)).thread.issues, []);
    }),
  );

  it.effect("transfers normalized PR ownership atomically and rejects a late wake", () =>
    Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const previous = ThreadId.make("watch-old");
      const next = ThreadId.make("watch-next");
      for (const threadId of [previous, next]) {
        yield* engine.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("create-" + threadId),
          threadId,
          projectId: ProjectId.make("project-" + threadId),
          title: "Watch",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
      }
      const watch = (threadId: ThreadId, number: number) =>
        engine.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(threadId + "-" + number),
          threadId,
          host: "github.com",
          repository: threadId === previous ? "Flow/App" : "flow/app",
          number,
          watching: true,
          link: { url: "https://github.com/flow/app/pull/" + number, source: "agent" },
        });
      const links = (id: ThreadId) =>
        engine.getThreadShell(id).pipe(Effect.map((t) => t!.pullRequests!));
      yield* watch(previous, 71);
      yield* watch(previous, 72);
      const original = (yield* links(previous)).find((l) => l.number === 71)!;
      // A failed attempt to watch an unlinked PR cannot retire its owner.
      yield* engine.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("missing-link"),
        threadId: next,
        watching: true,
        host: "github.com",
        repository: "flow/app",
        number: 71,
      });
      assert.isDefined((yield* links(previous)).find((l) => l.number === 71)?.watch);
      yield* watch(next, 71);
      // Replay the old start receipt after the transfer.
      yield* watch(previous, 71);
      const old = yield* links(previous);
      assert.deepEqual(old.find((l) => l.number === 71)?.endedWatch, original.watch);
      assert.isUndefined(old.find((l) => l.number === 71)?.watch);
      assert.isDefined(old.find((l) => l.number === 72)?.watch);
      assert.isDefined((yield* links(next))[0]?.watch);
      const late = yield* engine
        .dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make("late-71"),
          threadId: previous,
          host: original.host,
          repository: original.repository,
          number: 71,
          startedAt: original.watch!.startedAt,
          watch: original.watch!,
          wake: {
            messageId: MessageId.make("stale-71"),
            text: "CI",
            notification: {
              source: { kind: "monitor" },
              outcome: "updated",
              summary: "#71",
            },
          },
        })
        .pipe(Effect.flip);
      assert.equal(late._tag, "OrchestratorDispatchError");
      assert.deepEqual((yield* engine.getThreadProjection(previous)).messages, []);
      yield* Effect.all([watch(previous, 73), watch(next, 73)], { concurrency: 2 });
      const all = [...(yield* links(previous)), ...(yield* links(next))];
      assert.lengthOf(
        all.filter((l) => l.number === 73 && l.watch),
        1,
      );
    }),
  );

  it.effect("starts, records, and stops a pull request watch", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      const threadId = ThreadId.make("runtime-pull-request-watch");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-project"),
        title: "Watch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const url = "https://github.com/pingdotgg/t3code/pull/7";
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch,
      );

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-start"),
        threadId,
        ...key,
        watching: true,
        link: { url, source: "agent" },
      });
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "agent",
      );
      const started = yield* watchOf;
      assert.isDefined(started);
      if (started === undefined) return;

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("pr-watch-legacy-relink"),
        threadId,
        linkedPullRequest: { projectId: ProjectId.make("pr-watch-project"), ...key, url },
      });
      assert.deepEqual(yield* watchOf, started);

      const recorded = { ...started, headSha: "abc123", failedChecks: ["lint"], wakes: 1 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("pr-watch-record"),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: recorded,
      });
      assert.deepEqual(yield* watchOf, recorded);
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(yield* watchOf, recorded);

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-stop"),
        threadId,
        ...key,
        watching: false,
      });
      const late = yield* orchestrator
        .dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make("pr-watch-late-record"),
          threadId,
          ...key,
          startedAt: started.startedAt,
          watch: { ...recorded, wakes: 2 },
          wake: {
            messageId: MessageId.make("pr-watch-late-wake"),
            text: "Update",
            notification: { source: { kind: "monitor" }, outcome: "updated", summary: "#7" },
          },
        })
        .pipe(Effect.flip);
      assert.equal(late._tag, "OrchestratorDispatchError");
      assert.isUndefined(yield* watchOf);
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(messages, []);

      // A client start sends no CI state, so the link's last sync seeds it.
      yield* orchestrator.dispatch({
        type: "thread.pull-request-link.sync",
        commandId: CommandId.make("pr-watch-ci-running"),
        threadId,
        ...key,
        snapshot: {
          state: "open",
          title: "Watched pull request",
          headBranch: "feature",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-10-02T12:30:00.000Z",
          checksState: "pending",
        },
        stack: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-client-start"),
        threadId,
        ...key,
        watching: true,
      });
      assert.isTrue((yield* watchOf)?.checksPending);
    }),
  );

  it.effect("archiving ends watches, and an archived thread cannot start one", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-archive");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-archive-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-archive-project"),
        title: "Archive watched PR",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = {
        type: "thread.pull-request.watch" as const,
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 7,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" as const },
      };
      const watched = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch !== undefined,
      );
      yield* orchestrator.dispatch({
        ...watch,
        commandId: CommandId.make("pr-watch-archive-start"),
      });
      assert.isTrue(yield* watched);

      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("pr-watch-archive"),
        threadId,
      });
      assert.isFalse(yield* watched);
      const refused = yield* orchestrator
        .dispatch({ ...watch, commandId: CommandId.make("pr-watch-archive-restart") })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "OrchestratorDispatchError");

      yield* orchestrator.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("pr-watch-unarchive"),
        threadId,
      });
      assert.isFalse(yield* watched);
    }),
  );

  it.effect("wakes once when a watched pull request merges, naming the merge commit", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-merged");
      const projectId = ProjectId.make("pr-watch-merged-project");
      yield* seedProject({
        projectId,
        title: "Watch merged",
        workspaceRoot: "/workspace/watch-merged",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-merged-create"),
        threadId,
        projectId,
        title: "Watch merged",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-merged-start"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 15,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/15", source: "agent" },
      });
      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            layerWatchSource({
              detail: () =>
                Effect.succeed({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 15,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  state: "merged" as const,
                  mergedAt: "2026-10-02T12:00:00.000Z",
                  mergeCommitSha: "3b2f958603a51d8c42c4ede02eee7b8cb310b2d9",
                  mergedBy: { login: "juliusmarminge", name: null, avatarUrl: null },
                }),
              activity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
            }),
          ),
        ),
      );
      yield* reactor.sweep;
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;

      assert.isUndefined((yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch);
      const wakes = (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.filter(
        (message) => message.notification != null,
      );
      assert.deepEqual(
        wakes.map((message) => message.notification?.summary),
        ["#15: merged, stopped watching"],
      );
      assert.include(wakes[0]!.text, "merged into main by juliusmarminge as 3b2f958");
    }),
  );

  it.effect("baselines a new watch across restarts and reports later changes", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-told");
      const projectId = ProjectId.make("pr-watch-told-project");
      yield* seedProject({
        projectId,
        title: "Watch told",
        workspaceRoot: "/workspace/watch-told",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-told-create"),
        threadId,
        projectId,
        title: "Watch told",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = (on: boolean, id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-told-${id}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 12,
          watching: on,
          link: { url: "https://github.com/pingdotgg/t3code/pull/12", source: "agent" },
        });
      yield* watch(true, "start");

      let headSha = "ad70160aaa";
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        layerWatchSource({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 12,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha,
              checks: ["lint", "test"].map((name) => ({
                name,
                status: "success" as const,
                description: null,
                url: null,
                required: true,
              })),
            })),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const summaries = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
      );

      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);
      const baseline = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.equal(baseline?.headSha, headSha);
      assert.isTrue(baseline?.passed);
      assert.deepEqual(baseline?.passedChecks, ["lint", "test"]);
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      const restarted = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      headSha = "bbbbbbbbbb";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      yield* watch(false, "stop");
      yield* watch(true, "again");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      headSha = "cccccccccc";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed", "#12: checks passed"]);
      yield* watch(false, "end");
    }),
  );

  it.effect.each(["pending", "action-required"] as const)("recovers %s watches", (initialStatus) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make(`runtime-pull-request-watch-owed-${initialStatus}`);
      const projectId = ProjectId.make(`pr-watch-owed-project-${initialStatus}`);
      yield* seedProject({
        projectId,
        title: "Watch owed",
        workspaceRoot: "/workspace/watch-owed",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-owed-create-${initialStatus}`),
        threadId,
        projectId,
        title: "Watch owed",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = (on: boolean, id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-owed-${initialStatus}-${id}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 12,
          watching: on,
          link: { url: "https://github.com/pingdotgg/t3code/pull/12", source: "agent" },
        });
      yield* watch(true, "start");

      let remainingStatus: "pending" | "action-required" | "success" = initialStatus;
      const approval = initialStatus === "action-required";
      const runUrl = "https://github.com/pingdotgg/t3code/actions/runs/123";
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        layerWatchSource({
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 12,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha: "ad70160aaa",
              checks: ["lint", "test"].map((name) => ({
                name,
                status: name === "test" ? remainingStatus : ("success" as const),
                description: null,
                url: name === "test" ? `${runUrl}/job/7` : null,
                required: name === "lint",
              })),
            })),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const summaries = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
      );

      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      yield* reactor.sweep;
      yield* worker.drain();
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.[
          approval ? "awaitingApproval" : "owedChecks"
        ],
        approval ? [runUrl] : ["test"],
      );
      // The fresh reactor reloads the nonempty obligation from the persisted watch.
      const restarted = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      // A new watch on the same pull request knows what the last one told, and that its checks
      // were still running. A finished answer may be an older head's, so it reads again.
      yield* watch(false, "stop");
      yield* watch(true, "again");
      assert.strictEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.checksPending,
        approval ? undefined : true,
      );
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);

      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.[
          approval ? "awaitingApproval" : "owedChecks"
        ],
        approval ? [runUrl] : ["test"],
      );
      remainingStatus = "success";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.owedChecks,
        [],
      );
      yield* watch(false, "end");
    }),
  );

  it.effect.each(["forgejo", "github"] as const)(
    "polls running checks only without a live feed, even with cached PR detail: %s",
    (kind) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make(`watch-${kind}-checks`);
        const projectId = ProjectId.make(`watch-${kind}-project`);
        const live = kind === "github";
        const at = "2026-10-01T00:00:00.000Z";
        const project = {
          title: "Watched checks",
          workspaceRoot: `/workspace/watch-${kind}`,
          defaultModelSelection: null,
          createdAt: at,
        };
        yield* seedProject({ ...project, projectId });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}-create`),
          threadId,
          projectId,
          title: project.title,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = {
          host: live ? "github.com" : "forge.example",
          repository: "team/repo",
          number: 470,
        };
        const url = `https://${key.host}/${key.repository}/${live ? "pull" : "pulls"}/${key.number}`;
        const setWatching = (watching: boolean) =>
          orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`${threadId}-${watching}`),
            threadId,
            ...key,
            watching,
            link: { url, source: "agent" },
          });
        const watch = Effect.map(
          orchestrator.getThreadShell(threadId),
          (thread) => thread?.pullRequests?.[0]?.watch,
        );
        const review: PullRequestComment = {
          id: "review",
          kind: "review",
          body: "Looks good.",
          author: { login: "reviewer", name: null, avatarUrl: null },
          createdAt: at,
          url: null,
          path: null,
          reviewState: null,
        };
        let status: "pending" | "success" = "pending";
        const checks = () => [{ name: "ci", status, description: null, url: null }];
        let probes = 0;
        let details = 0;
        const provider = fakePullRequestProvider(kind, {
          ...(live && { changeRequestEvents: () => Stream.never }),
          getChangeRequest: () => {
            details++;
            return Effect.succeed({
              ...watchedPullRequestDetail({ projectId, number: key.number, at }),
              url,
              reviewRequestLogins: [],
              checks: checks(),
            });
          },
          getChangeRequestChecks: () => {
            probes++;
            return Effect.succeed({ state: "open", checks: checks() });
          },
          getChangeRequestActivity: () =>
            Effect.succeed({
              comments: [review],
              commentCount: 1,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        });
        const { service } = yield* makePullRequestServiceHarness({
          projects: [
            {
              ...project,
              id: projectId,
              updatedAt: at,
              scripts: [],
              repositoryIdentity: {
                canonicalKey: `${key.host}/${key.repository}`,
                displayName: key.repository,
                provider: provider.kind,
                locator: {
                  source: "git-remote",
                  remoteName: "origin",
                  remoteUrl: `https://${key.host}/${key.repository}.git`,
                },
              },
            },
          ],
          providers: [provider],
        });
        const reactor = yield* PullRequestWatchReactor.makeWithSource(service).pipe(
          Effect.provide(NodeCrypto.layer),
        );
        const summaries = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
        );
        yield* reactor.start();
        // A watch started between sweeps sees a review and a still-running job.
        yield* TestClock.adjust("10 seconds");
        yield* setWatching(true);
        yield* TestClock.adjust("33 seconds");
        yield* worker.drain();
        assert.isTrue((yield* watch)?.checksPending);
        assert.deepEqual(yield* summaries, ["#470: new comments"]);
        assert.equal(probes, live ? 0 : 1);
        assert.equal(details, 1);
        // Only the commit status changes. At t=60 the detail cached at t=10 is still valid.
        status = "success";
        yield* TestClock.adjust("17 seconds");
        yield* worker.drain();
        assert.equal((yield* watch)?.checksPending, live);
        assert.deepEqual(
          yield* summaries,
          live ? ["#470: new comments"] : ["#470: new comments", "#470: checks passed"],
        );
        yield* TestClock.adjust("30 seconds");
        assert.equal(probes, live ? 0 : 2);
        yield* setWatching(false);
      }),
  );

  // regression: #23701 a head no check runs on never woke the watch
  it.effect(
    "reads a watched pull request when the host reports a change or the agent pushes, and wakes once per change",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("runtime-pull-request-watch-host-event");
        const projectId = ProjectId.make("pr-watch-host-event-project");
        yield* seedProject({
          projectId,
          title: "Watch host events",
          workspaceRoot: "/workspace/watch-host-event",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-watch-host-event-create"),
          threadId,
          projectId,
          title: "Watch host events",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = { host: "github.com", repository: "pingdotgg/t3code", number: 15 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-host-event-start"),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/15", source: "agent" },
        });

        let checks: PullRequestDetail["checks"] = [
          { name: "lint", status: "pending", description: null, url: null, required: true },
        ];
        let headSha = "aaaaaaaaaa";
        let fingerprints = 0;
        const events = yield* Queue.unbounded<void>();
        const following = yield* Deferred.make<void>();
        const detailReads = yield* Queue.unbounded<void>();
        let sharingReads = false;
        let feedSharedReads = false;
        const host = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          layerWatchSource({
            detail: () =>
              Queue.offer(detailReads, undefined).pipe(
                Effect.as({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 15,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  headSha,
                  checks,
                }),
              ),
            activity: () =>
              Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: false,
                reviewThreads: [],
                commits: [],
              }),
            // A fresh fingerprint every time, so every pass reads the detail.
            watchFingerprint: () =>
              Effect.sync(() => ({ status: String(++fingerprints), remarks: "" })),
            invalidate: () => Effect.void,
            changes: () =>
              Effect.sync(() => {
                feedSharedReads = sharingReads;
                return Stream.fromEffectDrain(Deferred.succeed(following, undefined)).pipe(
                  Stream.concat(Stream.fromQueue(events)),
                );
              }),
            withSharedProjectReads: (effect) =>
              Effect.acquireUseRelease(
                Effect.sync(() => {
                  sharingReads = true;
                }),
                () => effect,
                () =>
                  Effect.sync(() => {
                    sharingReads = false;
                  }),
              ),
          }),
        );
        const wakes = Effect.map(
          orchestrator.getThreadRecords(threadId, ["messages"]),
          ({ messages }) =>
            messages.filter(
              (message) => message.notification !== undefined && message.notification !== null,
            ),
        );
        const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(Effect.provide(host));
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* reactor.start();
        // The feed starts after the first sweep has read the pull request.
        yield* Deferred.await(following);
        // Its project resolves with the sweep's shared reads, not once per pull request.
        assert.isTrue(feedSharedReads);
        yield* Queue.take(detailReads);

        checks = [
          { name: "lint", status: "failure", description: null, url: null, required: true },
        ];
        yield* Queue.offer(events, undefined);
        // The clock never moves, so no sweep can be the one that reads the failure.
        yield* Queue.take(detailReads);
        // Nothing new: this read must compare against the watch the last one recorded.
        yield* Queue.offer(events, undefined);
        yield* Queue.take(detailReads);
        // A sweep waits for the change read in flight.
        yield* reactor.sweep;
        yield* worker.drain();
        const woken = yield* wakes;
        assert.lengthOf(woken, 1);
        assert.include(woken[0]!.notification?.summary ?? "", "failed");

        // The push triggers an immediate read, but the host still serves the previous
        // commit and now reports its checks passing.
        yield* Queue.clear(detailReads);
        checks = [
          { name: "lint", status: "success", description: null, url: null, required: true },
        ];
        const push = (id: string) =>
          orchestrator.dispatch({
            type: "thread.pull-request-watch.checks-reopen",
            commandId: CommandId.make(id),
            threadId,
            afterPush: true,
          });
        yield* push("pr-watch-host-event-push");
        yield* Queue.take(detailReads);
        // The second push still needs protection after the first one's grace expires.
        yield* TestClock.adjust("25 seconds");
        yield* push("pr-watch-second-push");
        yield* TestClock.adjust("6 seconds");
        yield* reactor.sweep;
        const watch = Effect.map(
          orchestrator.getThreadShell(threadId),
          (thread) => thread?.pullRequests?.[0]?.watch,
        );
        assert.isUndefined((yield* watch)?.checksPending);
        assert.lengthOf(yield* wakes, 1);

        headSha = "bbbbbbbbbb";
        checks = [
          { name: "lint", status: "pending", description: null, url: null, required: true },
        ];
        yield* reactor.sweep;
        assert.equal((yield* watch)?.headSha, headSha);
        assert.isTrue((yield* watch)?.checksPending);

        // A push to another branch will never change this pull request's head.
        yield* push("pr-watch-other-branch");
        checks = [
          { name: "lint", status: "success", description: null, url: null, required: true },
        ];
        yield* TestClock.adjust("2 minutes");
        yield* reactor.sweep;
        assert.isFalse((yield* watch)?.checksPending);

        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-host-event-end"),
          threadId,
          ...key,
          watching: false,
        });
      }),
  );

  const wakeCases = ["single page", "page failure", "top-level truncated"];
  it.effect.each(wakeCases)("wakes a watched thread once: %s", (mode) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make(`runtime-pull-request-watch-wake-${mode}`);
      const projectId = ProjectId.make(`pr-watch-wake-project-${mode}`);
      yield* seedProject({
        projectId,
        title: "Watch wake",
        workspaceRoot: "/workspace/watch",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-wake-create-${mode}`),
        threadId,
        projectId,
        title: "Watch wake",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const url = "https://github.com/pingdotgg/t3code/pull/7";
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make(`pr-watch-wake-link-${mode}`),
        threadId,
        ...key,
        url,
        source: "agent",
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`pr-watch-wake-start-${mode}`),
        threadId,
        ...key,
        watching: true,
      });

      const at = "2026-10-02T12:00:00.000Z";
      const detail = watchedPullRequestDetail({ projectId, number: key.number, at });
      const initialWatch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.isDefined(initialWatch);
      const remarkAt = (seconds: number) =>
        DateTime.formatIso(
          DateTime.makeUnsafe(Date.parse(initialWatch.remarksThrough) + seconds * 1_000),
        );
      const remark: PullRequestComment = {
        id: "review-1",
        kind: "review-comment",
        author: { login: "reviewer", name: null, avatarUrl: null },
        body: "One more thing.",
        createdAt: remarkAt(3),
        url: null,
        path: "src/index.ts",
        reviewState: null,
      };
      const firstTen = Array.from({ length: 10 }, (_, index) => ({
        ...remark,
        id: `old-${index}`,
        createdAt: "1900-01-01T00:00:00.000Z",
      }));
      const eleventh = {
        ...remark,
        id: "reply-11",
        body: "Eleventh reply.",
        createdAt: remarkAt(1),
      };
      const twelfth = {
        ...remark,
        id: "reply-12",
        body: "Twelfth reply.",
        createdAt: remarkAt(2),
      };
      const incomplete = mode !== "single page" && mode !== "paginated" && mode !== "hidden reply";
      const overflow = mode === "top-level truncated";
      const cursors: Array<string | null> = [];
      let recovering = false;
      let pagesRead = 0;
      const reactor = yield* PullRequestWatchReactor.makeFromSource.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            layerWatchSource({
              detail: () => Effect.succeed(detail),
              activity: (ref, read) => {
                if (overflow && ref.projectId === projectId) {
                  cursors.push(typeof read === "object" ? read.commentsAfter : null);
                }
                if (typeof read === "object") {
                  if (ref.projectId === projectId && cursors.length === 3) {
                    return Effect.fail(
                      new PullRequestOperationError({
                        operation: "activity",
                        detail: "Page unavailable",
                      }),
                    );
                  }
                  const middle = read.commentsAfter === "1000";
                  const last = {
                    ...remark,
                    id: "last",
                    body: "Last page.",
                    createdAt: eleventh.createdAt,
                  };
                  return Effect.succeed({
                    comments: [middle ? remark : last],
                    commentCount: 1,
                    commentsTruncated: middle || !recovering,
                    reviewThreadsTruncated: false,
                    ...((middle || !recovering) && {
                      nextRemarks: { commentsAfter: middle ? "2000" : "1000", reviewsAfter: null },
                    }),
                    reviewThreads: [],
                    commits: [],
                  });
                }
                return Effect.succeed({
                  comments:
                    mode === "single page"
                      ? [remark]
                      : overflow
                        ? Array.from({ length: 1_000 }, (_, index) => ({
                            ...firstTen[0]!,
                            id: String(index),
                          }))
                        : [...firstTen, { ...remark, kind: "issue-comment" }],
                  commentCount: mode === "single page" ? 1 : 13,
                  commentsTruncated: mode !== "single page",
                  ...(overflow
                    ? {
                        remarksReadAt: Date.parse(remark.createdAt),
                        nextRemarks: { commentsAfter: "1000", reviewsAfter: null },
                      }
                    : {}),
                  reviewThreadsTruncated: mode === "thread list truncated" && !recovering,
                  reviewThreads:
                    mode === "single page"
                      ? []
                      : [
                          {
                            id: "review-thread",
                            path: "src/index.ts",
                            line: 1,
                            side: "right",
                            isResolved: false,
                            isOutdated: false,
                            comments: firstTen,
                            commentCount: mode === "hidden reply" ? 13 : 12,
                            nextCommentsCursor: "after-10",
                          },
                        ],
                  commits: [],
                });
              },
              threadComments: (input) => {
                pagesRead += 1;
                assert.equal(input.threadId, "review-thread");
                if (input.cursor === "after-10") {
                  return Effect.succeed({ comments: [eleventh], nextCursor: "after-11" });
                }
                assert.equal(input.cursor, "after-11");
                if (!recovering && mode === "page failure") {
                  return Effect.fail(
                    new PullRequestOperationError({
                      operation: "threadComments",
                      detail: "Page unavailable",
                    }),
                  );
                }
                if (!recovering && mode === "repeated cursor") {
                  return Effect.succeed({ comments: [eleventh], nextCursor: "after-11" });
                }
                if (!recovering && mode === "missing comments") {
                  return Effect.succeed({ comments: [], nextCursor: null });
                }
                return Effect.succeed({
                  comments: [eleventh, twelfth],
                  nextCursor: null,
                  ...(mode === "hidden reply" ? { hiddenCount: 1 } : {}),
                });
              },
            }),
          ),
        ),
      );
      if (overflow) {
        // The watch clock is behind the host. A failed continuation retries, a cycle restarts.
        for (const expected of [null, "1000", "2000"]) {
          yield* reactor.sweep;
          assert.equal(cursors.at(-1), expected);
        }
      }
      if (incomplete) {
        yield* reactor.sweep;
        const held = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
        assert.equal(held?.remarksThrough, initialWatch?.remarksThrough);
        assert.deepEqual(held?.remarkIds, initialWatch?.remarkIds);
        assert.deepEqual(held?.failedChecks, ["lint"]);
        const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
        assert.deepEqual(messages, []);
        yield* TestClock.adjust("1 millis");
        recovering = true;
      }
      yield* reactor.sweep;
      if (overflow) {
        yield* reactor.sweep;
        yield* reactor.sweep;
      }
      const pagesBefore = pagesRead;
      yield* reactor.sweep;
      assert.equal(pagesRead, pagesBefore);
      if (overflow) {
        assert.deepEqual(cursors, [null, "1000", "2000", "2000", null, "1000", "2000"]);
      }

      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(
        messages.flatMap((message) =>
          message.notification === undefined ? [] : [message.notification.summary],
        ),
        ["#7: new comments"],
      );
      if (mode !== "single page") {
        const wake = messages.at(-1);
        assert.include(wake?.text ?? "", overflow ? "4 new comments" : "3 new comments");
        if (overflow) assert.include(wake?.text ?? "", "Last page.");
        assert.include(wake?.text ?? "", "Eleventh reply.");
        assert.include(wake?.text ?? "", "Twelfth reply.");
      }
      const watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.equal(watch?.remarksThrough, remark.createdAt);
      assert.deepEqual(watch?.remarkIds, [remark.id]);
      assert.deepEqual(
        { headSha: watch?.headSha, failedChecks: watch?.failedChecks, wakes: watch?.wakes },
        { headSha: "abc1234def", failedChecks: ["lint"], wakes: 1 },
      );
    }),
  );

  const createWatchedThread = Effect.fnUntraced(function* (name: string, reopened = false) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`pr-wake-${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`${threadId}-create`),
      threadId,
      projectId: ProjectId.make(`${threadId}-project`),
      title: "Watch wake",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: process.cwd(),
    });
    const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`${threadId}-watch`),
      threadId,
      ...key,
      watching: true,
      link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" },
    });
    let watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
    assert.isDefined(watch);
    const snapshotSyncedAt = reopened
      ? DateTime.formatIso(yield* DateTime.now)
      : "2026-10-02T12:00:00.000Z";
    if (reopened) {
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make(`${threadId}-end-watch`),
        threadId,
        ...key,
        startedAt: watch.startedAt,
        watch: null,
      });
      yield* TestClock.adjust("1 millis");
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`${threadId}-rewatch`),
        threadId,
        ...key,
        watching: true,
      });
      watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.isDefined(watch);
    }
    return { threadId, key, watch, snapshotSyncedAt };
  });

  const queueMonitorWake = Effect.fnUntraced(function* (name: string) {
    const engine = yield* Orchestrator.OrchestratorV2;
    const { threadId, key, watch } = yield* createWatchedThread(name);
    yield* engine.dispatch({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      threadId,
      commandId: CommandId.make("hold-" + name),
      messageId: MessageId.make("hold-" + name),
      text: "Work",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "queue_after_active" },
    });
    yield* engine.dispatch({
      type: "thread.pull-request-watch.sync",
      threadId,
      ...key,
      commandId: CommandId.make("ci-" + name),
      startedAt: watch.startedAt,
      watch: { ...watch, headSha: "aaaaaaaaaa", checksPending: false },
      wake: {
        messageId: MessageId.make("ci-" + name),
        text: "CI",
        notification: {
          source: { kind: "monitor" },
          outcome: "updated",
          summary: "#7",
        },
      },
    });
    const [active, queued] = (yield* engine.getThreadProjection(threadId)).runs;
    assert.equal(queued?.status, "queued");
    return { threadId, active: active!, queued: queued! };
  });

  it.effect.each(["pr", "checkout", "prepared-run"] as const)(
    "cancels an idle owner's push-held wake immediately on %s takeover",
    (claim) =>
      Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        const sink = yield* EventSink.EventSinkV2;
        const { threadId, active } = yield* queueMonitorWake("idle-" + claim);
        yield* engine.dispatch({
          type: "thread.pull-request-watch.checks-reopen",
          commandId: CommandId.make("push-" + claim),
          threadId,
        });
        const now = yield* DateTime.now;
        // Reconciliation skips the async run-end reaction. Drain once synchronously before takeover.
        yield* sink.write({
          commandId: CommandId.make("command:runtime-reconcile:" + claim),
          events: [
            {
              type: "run.updated",
              id: EventId.make("idle-end-" + claim),
              threadId,
              runId: active.id,
              occurredAt: now,
              payload: { ...active, status: "completed", completedAt: now },
            },
          ],
        });
        yield* engine.dispatch({
          type: "queue.resume",
          commandId: CommandId.make("resume-" + claim),
          threadId,
        });
        const statuses = engine
          .getThreadProjection(threadId)
          .pipe(Effect.map(({ runs }) => runs.map((run) => run.status)));
        assert.deepEqual(yield* statuses, ["completed", "queued"]);
        if (claim === "pr") {
          yield* createWatchedThread("idle-successor");
        } else {
          const next = ThreadId.make("successor-" + claim);
          yield* engine.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-" + next),
            createdBy: "user",
            creationSource: "web",
            threadId: next,
            projectId: PROJECT_ID,
            title: "Successor",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: claim === "checkout" ? null : process.cwd(),
          });
          if (claim === "prepared-run") {
            yield* engine.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("prepare-successor"),
              createdBy: "user",
              creationSource: "web",
              threadId: next,
              messageId: MessageId.make("prepare-successor"),
              text: "Prepare",
              attachments: [],
              modelSelection,
              dispatchMode: { type: "defer_start" },
            });
            const [run] = (yield* engine.getThreadProjection(next)).runs;
            yield* engine
              .dispatch({
                type: "prepared-run.release",
                commandId: CommandId.make("release-successor"),
                threadId: next,
                runId: run!.id,
              })
              .pipe(Effect.provideService(WatchCheckoutClaim, process.cwd()));
          } else {
            yield* engine
              .dispatch({
                type: "thread.metadata.update",
                commandId: CommandId.make("take-checkout"),
                threadId: next,
                worktreePath: process.cwd(),
              })
              .pipe(Effect.provideService(WatchCheckoutClaim, process.cwd()));
          }
        }
        assert.isUndefined((yield* engine.getThreadShell(threadId))?.pullRequests?.[0]?.watch);
        assert.deepEqual(yield* statuses, ["completed", "cancelled"]);
      }),
  );

  it.effect("cancels an already queued monitor wake after another thread takes ownership", () =>
    Effect.gen(function* () {
      const engine = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const { threadId, active, queued } = yield* queueMonitorWake("queued-owner");
      yield* createWatchedThread("replacement");
      const now = yield* DateTime.now;
      const afterSequence = yield* sink.latestSequence({ threadId });
      yield* sink.write({
        events: [
          {
            type: "run.updated",
            id: EventId.make("finish-owner"),
            threadId,
            runId: active.id,
            occurredAt: now,
            payload: { ...active, status: "completed", completedAt: now },
          },
        ],
      });
      yield* sink.stream({ threadId, afterSequence }).pipe(
        Stream.filter(
          ({ event }) => event.type === "run.updated" && event.payload.id === queued.id,
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      assert.equal((yield* engine.getThreadProjection(threadId)).runs[1]?.status, "cancelled");
    }),
  );

  it.effect("holds a wake queued before a push until the watch reads the new head", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const { threadId, key, watch } = yield* createWatchedThread("push-hold");
      const send = (name: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}-${name}`),
          threadId,
          messageId: MessageId.make(`${threadId}-${name}`),
          text: name,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });
      const runOf = (name: string) =>
        Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) =>
          runs.find((run) => run.userMessageId === `${threadId}-${name}`),
        );
      const end = Effect.fnUntraced(function* (name: string) {
        const run = (yield* runOf(name))!;
        const now = yield* DateTime.now;
        yield* eventSink.commitCommand({
          commandId: CommandId.make(`${threadId}-${name}-end`),
          threadId,
          commandType: "provider-runtime.reconcile",
          acceptedAt: now,
          events: [
            {
              id: EventId.make(`${threadId}-${name}-end`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
          effects: [],
        });
      });
      const read = (headSha: string, wake?: string, checksPendingBefore?: boolean) =>
        orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-read-${wake ?? headSha}`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: { ...watch, headSha, checksPending: false, wakes: 1 },
          ...(checksPendingBefore === undefined ? {} : { checksPendingBefore }),
          ...(wake === undefined
            ? {}
            : {
                wake: {
                  messageId: MessageId.make(`${threadId}-${wake}`),
                  text: "Checks failed",
                  notification: {
                    source: { kind: "monitor" as const },
                    outcome: "updated" as const,
                    summary: "#7: checks failed",
                  },
                },
              }),
        });

      yield* send("work");
      yield* read("aaaaaaaaaa", "wake");
      yield* send("later");
      assert.equal((yield* runOf("wake"))?.status, "queued");
      // The agent pushes and ends its turn before the watch reads the new head.
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.checks-reopen",
        commandId: CommandId.make(`${threadId}-push`),
        threadId,
      });
      const laterId = (yield* runOf("later"))!.id;
      const beforeEnd = yield* eventSink.latestSequence({ threadId });
      yield* end("work");
      // The queue starts in its own fiber after the run ends; the replay cannot miss its event.
      yield* eventSink.stream({ threadId, afterSequence: beforeEnd }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.updated" &&
            event.payload.id === laterId &&
            event.payload.status !== "queued",
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      // The held wake lets later work go ahead of it.
      assert.equal((yield* runOf("wake"))?.status, "queued");
      assert.equal((yield* runOf("later"))?.status, "starting");

      yield* end("later");
      // A read that started before the push reports the old head, so its wake never starts.
      yield* Effect.flip(read("aaaaaaaaaa", "raced", false));
      assert.equal(yield* runOf("raced"), undefined);
      yield* read("bbbbbbbbbb");
      assert.equal((yield* runOf("wake"))?.status, "cancelled");
    }),
  );

  it.effect.each(["open", "merged", "closed", "closed notice", "reopened"] as const)(
    "revalidates a pull-request wake before idle dispatch: %s",
    (mode) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, key, watch, snapshotSyncedAt } = yield* createWatchedThread(
          `idle-${mode}`,
          mode === "reopened",
        );
        yield* orchestrator.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`${threadId}-snapshot`),
          threadId,
          ...key,
          snapshot: {
            state: mode === "closed notice" || mode === "reopened" ? "closed" : mode,
            title: "Watched pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: snapshotSyncedAt,
          },
          stack: null,
        });
        const wakeMessageId = MessageId.make(`${threadId}-wake`);
        yield* orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-wake`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: mode === "closed notice" ? null : { ...watch, headSha: "abc123", wakes: 1 },
          wake: {
            messageId: wakeMessageId,
            text: mode === "closed notice" ? "Closed, stopped watching" : "Checks failed",
            notification: {
              source: { kind: "monitor" },
              outcome: "updated",
              summary:
                mode === "closed notice" ? "#7: closed, stopped watching" : "#7: checks failed",
            },
          },
        });
        const after = yield* orchestrator.getThreadProjection(threadId);
        const deliverable = mode === "open" || mode === "closed notice" || mode === "reopened";
        assert.deepEqual(
          after.runs.map((run) => [run.userMessageId, run.status]),
          deliverable ? [[wakeMessageId, "starting"]] : [],
        );
        assert.deepEqual(
          after.messages.map((message) => message.id),
          deliverable ? [wakeMessageId] : [],
        );
      }),
  );
});
