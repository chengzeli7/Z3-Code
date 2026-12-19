import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  type OrchestratorMcpThreadReadResult,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as LaunchCompletionNoticeTracker from "./LaunchCompletionNoticeTracker.ts";

const makeReadResult = (
  overrides: {
    readonly threadId?: ThreadId;
    readonly status?: OrchestratorMcpThreadReadResult["thread"]["status"];
    readonly latestRunId?: RunId | null;
    readonly activeRunId?: RunId | null;
    readonly blockedOnThreadWait?: boolean;
    readonly pendingBackgroundTasks?: OrchestratorMcpThreadReadResult["thread"]["pendingBackgroundTasks"];
    readonly recentRuns?: OrchestratorMcpThreadReadResult["recentRuns"];
    readonly items?: OrchestratorMcpThreadReadResult["items"];
  } = {},
): OrchestratorMcpThreadReadResult => ({
  thread: {
    threadId: overrides.threadId ?? ThreadId.make("thread:child"),
    projectId: ProjectId.make("project:test"),
    title: "Child",
    createdBy: "agent",
    creationSource: "mcp",
    status: overrides.status ?? "completed",
    latestRunId: overrides.latestRunId === undefined ? RunId.make("run:1") : overrides.latestRunId,
    activeRunId: overrides.activeRunId === undefined ? null : overrides.activeRunId,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus",
    runtimeMode: "full-access",
    interactionMode: "default",
    linkedPullRequest: null,
    titleRegeneration: null,
    branch: null,
    worktreePath: null,
    parentThreadId: null,
    relationshipToParent: null,
    runCount: 1,
    itemCount: 1,
    pendingRequestCount: 0,
    archived: false,
    settled: false,
    settledAt: null,
    snoozed: false,
    snoozedUntil: null,
    blockedOnThreadWait: overrides.blockedOnThreadWait ?? false,
    pendingBackgroundTasks: overrides.pendingBackgroundTasks ?? [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:05.000Z",
  },
  recentRuns: overrides.recentRuns ?? [
    {
      runId: RunId.make("run:1"),
      ordinal: 1,
      status: "completed",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus",
      requestedAt: "2026-01-01T00:00:00.000Z",
      startedAt: "2026-01-01T00:00:01.000Z",
      completedAt: "2026-01-01T00:00:05.000Z",
    },
  ],
  items: overrides.items ?? [],
  nextPosition: null,
  hasMore: false,
});

it("suppresses interrupted, cancelled, and rolled_back statuses only", () => {
  expect(LaunchCompletionNoticeTracker.shouldSuppressLaunchNoticeStatus("interrupted")).toBe(true);
  expect(LaunchCompletionNoticeTracker.shouldSuppressLaunchNoticeStatus("cancelled")).toBe(true);
  expect(LaunchCompletionNoticeTracker.shouldSuppressLaunchNoticeStatus("rolled_back")).toBe(true);

  expect(LaunchCompletionNoticeTracker.shouldSuppressLaunchNoticeStatus("completed")).toBe(false);
  expect(LaunchCompletionNoticeTracker.shouldSuppressLaunchNoticeStatus("failed")).toBe(false);
  expect(LaunchCompletionNoticeTracker.shouldSuppressLaunchNoticeStatus("running")).toBe(false);
  expect(LaunchCompletionNoticeTracker.shouldSuppressLaunchNoticeStatus("idle")).toBe(false);
});

it("extracts terminal run ids only when the run is terminal and not held by background work", () => {
  const run1 = RunId.make("run:1");
  const run2 = RunId.make("run:2");

  expect(LaunchCompletionNoticeTracker.extractTerminalReadRunIds(makeReadResult())).toEqual([run1]);

  // Running thread exposes no terminal run.
  expect(
    LaunchCompletionNoticeTracker.extractTerminalReadRunIds(
      makeReadResult({
        status: "running",
        activeRunId: run1,
        recentRuns: [
          {
            runId: run1,
            ordinal: 1,
            status: "running",
            providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus",
            requestedAt: "2026-01-01T00:00:00.000Z",
            startedAt: "2026-01-01T00:00:01.000Z",
            completedAt: null,
          },
        ],
      }),
    ),
  ).toEqual([]);

  // Paginated reads with empty recentRuns still capture latestRunId when thread is idle/terminal.
  expect(
    LaunchCompletionNoticeTracker.extractTerminalReadRunIds(
      makeReadResult({ status: "completed", latestRunId: run2, activeRunId: null, recentRuns: [] }),
    ),
  ).toEqual([run2]);

  // Reading past the end of text shows nothing to acknowledge.
  expect(
    LaunchCompletionNoticeTracker.extractTerminalReadRunIds(makeReadResult({ items: [] }), {
      textOffset: 500,
    }),
  ).toEqual([]);

  // Awaited background work still holds completion.
  expect(
    LaunchCompletionNoticeTracker.extractTerminalReadRunIds(
      makeReadResult({
        pendingBackgroundTasks: [{ taskId: "bg-1", kind: "command", awaited: true }],
      }),
    ),
  ).toEqual([]);
  expect(
    LaunchCompletionNoticeTracker.extractTerminalReadRunIds(
      makeReadResult({ blockedOnThreadWait: true }),
    ),
  ).toEqual([]);
});

it.effect("tracks terminal reads, dispatched notices, and pending settles with TTL expiry", () =>
  Effect.gen(function* () {
    const tracker = yield* LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker;
    const callerId = ThreadId.make("thread:parent");
    const childId = ThreadId.make("thread:child");
    const envId = EnvironmentId.make("env:remote");
    const targetKey = LaunchCompletionNoticeTracker.launchTargetKey(envId, childId);
    const runId = RunId.make("run:1");
    const messageId = MessageId.make("message:launch-notice:1");

    expect(tracker.hasReadTerminalRun(callerId, targetKey, runId, 1_000)).toBe(false);
    tracker.noteTerminalRead(callerId, targetKey, [runId], 1_000);
    expect(tracker.hasReadTerminalRun(callerId, targetKey, runId, 1_000)).toBe(true);
    expect(
      tracker.hasReadTerminalRun(
        callerId,
        targetKey,
        runId,
        1_000 + LaunchCompletionNoticeTracker.LAUNCH_NOTICE_TRACKER_TTL_MS + 1,
      ),
    ).toBe(false);

    tracker.noteDispatchedNotice({ callerId, targetKey, runId, messageId, nowMs: 2_000 });
    expect(tracker.takeDispatchedNotices(callerId, targetKey, [runId], 2_500)).toEqual([messageId]);
    expect(tracker.takeDispatchedNotices(callerId, targetKey, [runId], 2_500)).toEqual([]);

    tracker.notePendingSettle(childId, runId, 3_000);
    expect(tracker.hasPendingSettle(childId, runId, 3_500)).toBe(true);
    tracker.clearPendingSettle(childId);
    expect(tracker.hasPendingSettle(childId, runId, 3_500)).toBe(false);
  }).pipe(Effect.provide(LaunchCompletionNoticeTracker.layer)),
);

it.effect("claims a merged run once per caller and expires the deduplication window", () =>
  Effect.gen(function* () {
    const tracker = yield* LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker;
    const caller = ThreadId.make("thread:parent");
    const other = ThreadId.make("thread:other");
    const target = LaunchCompletionNoticeTracker.launchTargetKey(
      undefined,
      ThreadId.make("thread:child"),
    );
    const active = RunId.make("run:active");
    const queued = RunId.make("run:queued");
    expect(tracker.watchRun(caller, target, active, 0, true)).toBe(true);
    expect(tracker.watchRun(caller, target, queued, 0, true)).toBe(true);
    expect(tracker.claimNotice(caller, target, queued, active, 1)).toBe(true);
    expect(tracker.claimNotice(caller, target, active, active, 1)).toBe(false);
    expect(tracker.watchRun(other, target, active, 1, true)).toBe(true);
    expect(tracker.claimNotice(other, target, active, active, 1)).toBe(true);
    expect(tracker.watchRun(caller, target, active, 2, true)).toBe(false);
    const expired = LaunchCompletionNoticeTracker.LAUNCH_NOTICE_TRACKER_TTL_MS + 2;
    expect(tracker.watchRun(caller, target, active, expired, true)).toBe(true);
  }).pipe(Effect.provide(LaunchCompletionNoticeTracker.layer)),
);

it.effect("releases unfinished waits and honors a muted restart continuation", () =>
  Effect.gen(function* () {
    const tracker = yield* LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker;
    const caller = ThreadId.make("thread:parent");
    const target = LaunchCompletionNoticeTracker.launchTargetKey(
      undefined,
      ThreadId.make("thread:child"),
    );
    const run = RunId.make("run:original");
    const restart = RunId.make("run:restart");
    expect(tracker.watchRun(caller, target, run, 0, true)).toBe(true);
    tracker.endWait(caller, target, run);
    expect(tracker.watchRun(caller, target, run, 1, true)).toBe(true);
    expect(tracker.watchRun(caller, target, restart, 2, false)).toBe(false);
    expect(tracker.claimNotice(caller, target, run, restart, 3)).toBe(false);
  }).pipe(Effect.provide(LaunchCompletionNoticeTracker.layer)),
);
