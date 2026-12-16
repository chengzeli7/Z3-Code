import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  RuntimeRecoveryStore,
  makeDiskBackedRuntimeRecoveryStore,
  makeTaskRecoveryKey,
} from "./RuntimeRecoveryStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    assert.equal(limitRecoveryCommand(thread, true, nowMs)?.type, "thread.metadata.update");
  });
});

describe("UsageLimitRecoveryWorker runtime recovery guard", () => {
  it.effect(
    "blocks scheduled tasks and in-progress external writes on the shared disk-backed store while allowing clean threads",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(nowMs);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const storageDir = path.join(dir, "usage-limit-rr");
        const diskStore = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);

        const scheduledThreadId = ThreadId.make("thread:limit-scheduled");
        const scheduledRunId = RunId.make("run:limit-scheduled");
        const writeThreadId = ThreadId.make("thread:limit-write");
        const writeRunId = RunId.make("run:limit-write");
        const cleanThreadId = ThreadId.make("thread:limit-clean");
        const cleanRunId = RunId.make("run:limit-clean");

        // Pre-persist an in_progress external write on disk for writeThreadId.
        yield* diskStore.persistExternalWrites(makeTaskRecoveryKey(writeThreadId, writeRunId), [
          {
            itemId: "item-push-limit",
            kind: "git_remote_write",
            summary: "op=git:push ref=abc123456789",
            state: "in_progress",
            updatedAt: "2026-10-19T11:00:00.000Z",
          },
        ]);

        const makeArmedCandidate = (
          id: ThreadId,
          runId: RunId,
        ): ProjectionStore.ProjectionLimitRecoveryCandidate => {
          const base = failedThread(6 * HOUR_MS, HOUR_MS);
          return {
            ...base,
            id,
            latestRunId: runId,
            limitRecovery: {
              runId,
              resetAt: base.usageLimitResetAt!,
              autoResume: true,
              snooze: false,
            },
          };
        };

        const dispatched: Array<ThreadId> = [];
        const disarmed: Array<ThreadId> = [];
        const sweepDone = yield* Queue.unbounded<void>();
        let swept = false;

        const layer = UsageLimitRecoveryWorker.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Scheduler.layer,
              Layer.succeed(RuntimeRecoveryStore, diskStore),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getLimitRecoveryCandidates: () =>
                  Effect.sync(() => {
                    if (swept) return [];
                    swept = true;
                    return [
                      makeArmedCandidate(scheduledThreadId, scheduledRunId),
                      makeArmedCandidate(writeThreadId, writeRunId),
                      makeArmedCandidate(cleanThreadId, cleanRunId),
                    ];
                  }),
                getLimitRecoveryWakeAt: () =>
                  Queue.offer(sweepDone, undefined).pipe(Effect.as(null)),
                getThreadRecords: (threadId: ThreadId) => {
                  const runId =
                    threadId === scheduledThreadId
                      ? scheduledRunId
                      : threadId === writeThreadId
                        ? writeRunId
                        : cleanRunId;
                  const msgId = MessageId.make(`msg:${threadId}`);
                  return Effect.succeed({
                    runs: [{ id: runId, userMessageId: msgId }],
                    messages: [
                      {
                        id: msgId,
                        ...(threadId === scheduledThreadId
                          ? { scheduledTaskId: ScheduledTaskId.make("sched-1") }
                          : {}),
                      },
                    ],
                    turnItems: [],
                  } as never);
                },
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                dispatch: (cmd) =>
                  Effect.sync(() => {
                    if (cmd.type === "message.dispatch") {
                      dispatched.push(cmd.threadId);
                    }
                  }).pipe(Effect.as(undefined as never)),
              }),
              Layer.mock(Orchestrator.OrchestratorV2)({
                streamDomainEvents: Stream.never,
                autoArmLimitRecovery: (input) =>
                  Effect.sync(() => {
                    if (!input.limitRecovery.autoResume) {
                      disarmed.push(input.threadId);
                    }
                  }).pipe(Effect.as(undefined as never)),
              }),
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.succeed({
                  autoResumeLimitedThreads: true,
                  snoozeLimitedThreads: false,
                } as never),
                streamChanges: Stream.never,
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          yield* TestClock.adjust("5 seconds");
          yield* Queue.take(sweepDone);
          // Only cleanThreadId is allowed to dispatch; scheduled and in_progress write threads are blocked and disarmed.
          assert.deepEqual(dispatched, [cleanThreadId]);
          assert.deepEqual(disarmed.toSorted(), [scheduledThreadId, writeThreadId].toSorted());
          // Shared disk store must reflect the committed auto-continuation on cleanThreadId.
          const reloaded = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);
          const cleanBudget = yield* reloaded.getBudget(
            makeTaskRecoveryKey(cleanThreadId, cleanRunId),
          );
          assert.equal(cleanBudget.autoContinuations, 1);
          assert.equal(cleanBudget.totalRecoveryRequests, 1);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
