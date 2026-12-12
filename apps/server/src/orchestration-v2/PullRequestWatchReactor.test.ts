import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
  type HostPowerSnapshot,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  type PullRequestActivity,
  type PullRequestComment,
  type PullRequestDetail,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@t3tools/contracts";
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
import { TestClock } from "effect/testing";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";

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
  source: "desktop",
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
      Layer.mock(Orchestrator.OrchestratorV2)({
        streamDomainEvents: Stream.empty,
        dispatch: (command) =>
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
      }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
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
      }),
      Layer.mock(PullRequestService.PullRequestService)({
        watchFingerprint: () => Effect.sync(input.getFingerprint),
        invalidate: () => Effect.void,
        detail: () =>
          Effect.sync(() => {
            detailReadCount += 1;
            return input.getDetail();
          }).pipe(Effect.tap(() => Queue.offer(detailReads, undefined))),
        activity: () => Effect.sync(input.getActivity),
        changes: () => (input.changes ? input.changes() : Stream.never),
      }),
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
          Layer.mock(Orchestrator.OrchestratorV2)({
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
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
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
          }),
          Layer.mock(PullRequestService.PullRequestService)({
            watchFingerprint: () => Effect.succeed({ status: "open-green", remarks: "0  0  0" }),
            invalidate: () => Effect.void,
            detail: ({ number }) =>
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
            changes: () => Stream.never,
          }),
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
            Layer.mock(ProjectStore.ProjectStoreV2)({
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
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.empty,
              dispatch: (command) =>
                Effect.gen(function* () {
                  if (command.type === "thread.pull-request-watch.sync" && command.watch === null) {
                    yield* Queue.offer(stopped, {
                      threadId: command.threadId,
                      number: command.number,
                    });
                  }
                  return { sequence: 1, storedEvents: [] };
                }),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadsWithPullRequests: () =>
                Effect.succeed([managerThread, remoteSubagentThread, forkThread]),
              findThread: (id) =>
                Effect.succeed(
                  id === managerThreadId ? ({ ...managerThread, deletedAt: null } as never) : null,
                ),
            }),
            Layer.mock(PullRequestService.PullRequestService)({
              watchFingerprint: () => Effect.succeed({ status: "open-green", remarks: "0  0  0" }),
              invalidate: () => Effect.void,
              detail: ({ number }) =>
                Queue.offer(detailReads, number).pipe(Effect.as(makeDetail({ number }))),
              activity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
              changes: () => Stream.never,
            }),
          );

          const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(layer));
          yield* reactor.start();

          // Only the normal fork's PR is read from the host; manager and remote
          // delegated child watches are ended immediately without host reads.
          const stoppedItems = [yield* Queue.take(stopped), yield* Queue.take(stopped)];
          assert.deepEqual(
            stoppedItems.toSorted((left, right) => left.number - right.number),
            [
              { threadId: managerThreadId, number: 301 },
              { threadId: remoteSubagentId, number: 302 },
            ],
          );
          assert.equal(yield* Queue.take(detailReads), 303);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
