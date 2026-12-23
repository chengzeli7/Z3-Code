import {
  CommandId,
  type EnvironmentId,
  type MessageId,
  type OrchestratorMcpThreadReadInput,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadStatus,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/** Matches the 24-hour `notifyOnCompletion` wait window. */
export const LAUNCH_NOTICE_TRACKER_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 1024;

export function isTerminalLaunchStatus(status: OrchestratorMcpThreadStatus): boolean {
  return status === "completed" || status === "failed" || shouldSuppressLaunchNoticeStatus(status);
}

/**
 * Interrupted, cancelled, and rolled-back runs do not wake the launching caller:
 * they reflect explicit stops, cancellations, or rollbacks rather than results to act on.
 */
export function shouldSuppressLaunchNoticeStatus(status: OrchestratorMcpThreadStatus): boolean {
  return status === "interrupted" || status === "cancelled" || status === "rolled_back";
}

export function launchTargetKey(
  environmentId: EnvironmentId | undefined,
  threadId: ThreadId,
): string {
  return `${environmentId ?? ""}\0${threadId}`;
}

function hasHoldingBackgroundWork(read: OrchestratorMcpThreadReadResult): boolean {
  return (
    read.thread.blockedOnThreadWait === true ||
    (read.thread.pendingBackgroundTasks ?? []).some(
      (task) => task.awaited === true || (task.kind !== "command" && task.kind !== "monitor"),
    )
  );
}

/**
 * Terminal run IDs exposed by a `t3_thread_read` result.
 * Reads past the end of an item's text or while awaited background work still holds completion
 * do not count as reading the final terminal state.
 */
export function extractTerminalReadRunIds(
  read: OrchestratorMcpThreadReadResult,
  input?: Pick<OrchestratorMcpThreadReadInput, "textOffset">,
): ReadonlyArray<RunId> {
  const readPastEnd = (input?.textOffset ?? 0) > 0 && read.items.every((item) => !item.text);
  if (readPastEnd || hasHoldingBackgroundWork(read)) return [];

  const runIds = new Set<RunId>();
  for (const run of read.recentRuns) {
    if (isTerminalLaunchStatus(run.status)) {
      runIds.add(run.runId);
    }
  }
  if (
    read.thread.latestRunId !== null &&
    read.thread.activeRunId === null &&
    isTerminalLaunchStatus(read.thread.status)
  ) {
    runIds.add(read.thread.latestRunId);
  }
  return [...runIds];
}

interface DispatchedNoticeEntry {
  readonly messageId: MessageId;
  readonly recordedAt: number;
}

interface SendReceipt {
  readonly messageId: MessageId;
  readonly sentAt: number;
}

interface RunWatch {
  readonly recordedAt: number;
  readonly state: "waiting" | "muted" | "claimed";
  readonly inFlight: boolean;
  readonly latestSend?: SendReceipt | undefined;
}

const makeTracker = () => {
  // A launch preference outlives its first wait. Keep only the most recent owners.
  const owners = new Map<string, ThreadId>();
  const watches = new Map<string, RunWatch>();
  const terminalReads = new Map<string, number>();
  const dispatchedNotices = new Map<string, Array<DispatchedNoticeEntry>>();
  const pendingSettles = new Map<
    ThreadId,
    { readonly runId: RunId; readonly recordedAt: number }
  >();

  const readKey = (callerId: ThreadId, targetKey: string, runId: RunId) =>
    `${callerId}\0${targetKey}\0${runId}`;

  const prune = (nowMs: number) => {
    for (const [key, watch] of watches) {
      if (nowMs - watch.recordedAt > LAUNCH_NOTICE_TRACKER_TTL_MS) watches.delete(key);
    }
    for (const [key, recordedAt] of terminalReads) {
      if (nowMs - recordedAt > LAUNCH_NOTICE_TRACKER_TTL_MS) terminalReads.delete(key);
    }
    for (const [key, entries] of dispatchedNotices) {
      const live = entries.filter(
        (entry) => nowMs - entry.recordedAt <= LAUNCH_NOTICE_TRACKER_TTL_MS,
      );
      if (live.length === 0) {
        dispatchedNotices.delete(key);
      } else if (live.length !== entries.length) {
        dispatchedNotices.set(key, live);
      }
    }
    for (const [threadId, entry] of pendingSettles) {
      if (nowMs - entry.recordedAt > LAUNCH_NOTICE_TRACKER_TTL_MS) pendingSettles.delete(threadId);
    }
  };

  const setBounded = <K, V>(map: Map<K, V>, key: K, value: V) => {
    map.delete(key);
    map.set(key, value);
    while (map.size > MAX_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  return {
    rememberOwner: (targetKey: string, callerId: ThreadId) =>
      setBounded(owners, targetKey, callerId),
    isOwner: (targetKey: string, callerId: ThreadId) => owners.get(targetKey) === callerId,
    watchRun: (
      callerId: ThreadId,
      targetKey: string,
      runId: RunId,
      nowMs: number,
      enabled: boolean | undefined,
      send?: SendReceipt,
    ) => {
      prune(nowMs);
      const key = readKey(callerId, targetKey, runId);
      const current = watches.get(key);
      if (current?.state === "claimed" || terminalReads.has(key) || dispatchedNotices.has(key))
        return false;
      // A retry is not a new reply boundary. A later steer updates even a launch's live wait.
      const latestSend =
        send !== undefined && send.messageId !== current?.latestSend?.messageId
          ? { messageId: send.messageId, sentAt: send.sentAt }
          : current?.latestSend;
      const muted = enabled === false || (enabled === undefined && current?.state === "muted");
      const start = !muted && !current?.inFlight;
      setBounded(watches, key, {
        recordedAt: start ? nowMs : (current?.recordedAt ?? nowMs),
        state: muted ? "muted" : "waiting",
        inFlight: start || current?.inFlight === true,
        latestSend,
      });
      return start;
    },
    unmute: (callerId: ThreadId, targetKey: string, runId: RunId, sentAt: number) => {
      const key = readKey(callerId, targetKey, runId);
      const watch = watches.get(key);
      if (watch?.state === "muted" && (watch.latestSend?.sentAt ?? 0) <= sentAt) {
        watches.delete(key);
      }
    },
    isMuted: (callerId: ThreadId, targetKey: string, runId: RunId) =>
      watches.get(readKey(callerId, targetKey, runId))?.state === "muted",
    latestSendAt: (callerId: ThreadId, targetKey: string, runId: RunId) =>
      watches.get(readKey(callerId, targetKey, runId))?.latestSend?.sentAt,
    endWait: (callerId: ThreadId, targetKey: string, runId: RunId) => {
      const key = readKey(callerId, targetKey, runId);
      const watch = watches.get(key);
      if (watch?.state === "waiting") watches.delete(key);
      if (watch?.state === "muted") watches.set(key, { ...watch, inFlight: false });
    },
    claimNotice: (
      callerId: ThreadId,
      targetKey: string,
      runId: RunId,
      finalRunId: RunId,
      nowMs: number,
    ) => {
      const watch = watches.get(readKey(callerId, targetKey, runId));
      const key = readKey(callerId, targetKey, finalRunId);
      const final = watches.get(key);
      if (
        watch?.state !== "waiting" ||
        (final !== undefined && final.state !== "waiting") ||
        terminalReads.has(key) ||
        dispatchedNotices.has(key)
      )
        return false;
      // A queued message can be steered into an already watched run.
      setBounded(watches, key, { recordedAt: nowMs, state: "claimed", inFlight: false });
      return true;
    },
    noteTerminalRead: (
      callerId: ThreadId,
      targetKey: string,
      runIds: ReadonlyArray<RunId>,
      nowMs: number,
    ) => {
      if (runIds.length === 0) return;
      prune(nowMs);
      for (const runId of runIds) {
        setBounded(terminalReads, readKey(callerId, targetKey, runId), nowMs);
      }
    },
    hasReadTerminalRun: (
      callerId: ThreadId,
      targetKey: string,
      runId: RunId,
      nowMs: number,
    ): boolean => {
      const key = readKey(callerId, targetKey, runId);
      const recordedAt = terminalReads.get(key);
      if (recordedAt === undefined) return false;
      if (nowMs - recordedAt > LAUNCH_NOTICE_TRACKER_TTL_MS) {
        terminalReads.delete(key);
        return false;
      }
      return true;
    },
    noteDispatchedNotice: (input: {
      readonly callerId: ThreadId;
      readonly targetKey: string;
      readonly runId: RunId;
      readonly messageId: MessageId;
      readonly nowMs: number;
    }) => {
      prune(input.nowMs);
      const key = readKey(input.callerId, input.targetKey, input.runId);
      const existing = dispatchedNotices.get(key) ?? [];
      if (existing.some((entry) => entry.messageId === input.messageId)) return;
      setBounded(dispatchedNotices, key, [
        ...existing,
        { messageId: input.messageId, recordedAt: input.nowMs },
      ]);
    },
    takeDispatchedNotices: (
      callerId: ThreadId,
      targetKey: string,
      runIds: ReadonlyArray<RunId>,
      nowMs: number,
    ): ReadonlyArray<MessageId> => {
      if (runIds.length === 0) return [];
      const taken: Array<MessageId> = [];
      for (const runId of runIds) {
        const key = readKey(callerId, targetKey, runId);
        const entries = dispatchedNotices.get(key);
        if (entries === undefined) continue;
        dispatchedNotices.delete(key);
        for (const entry of entries) {
          if (nowMs - entry.recordedAt <= LAUNCH_NOTICE_TRACKER_TTL_MS) {
            taken.push(entry.messageId);
          }
        }
      }
      return taken;
    },
    notePendingSettle: (threadId: ThreadId, runId: RunId, nowMs: number) => {
      prune(nowMs);
      setBounded(pendingSettles, threadId, { runId, recordedAt: nowMs });
    },
    hasPendingSettle: (threadId: ThreadId, runId: RunId, nowMs: number): boolean => {
      const entry = pendingSettles.get(threadId);
      if (entry === undefined) return false;
      if (nowMs - entry.recordedAt > LAUNCH_NOTICE_TRACKER_TTL_MS) {
        pendingSettles.delete(threadId);
        return false;
      }
      return entry.runId === runId;
    },
    clearPendingSettle: (threadId: ThreadId) => {
      pendingSettles.delete(threadId);
    },
  };
};

export type LaunchCompletionNoticeTrackerShape = ReturnType<typeof makeTracker>;

const noopTracker: LaunchCompletionNoticeTrackerShape = {
  rememberOwner: () => {},
  isOwner: () => false,
  watchRun: (_caller, _target, _run, _now, enabled) => enabled !== false,
  unmute: () => {},
  isMuted: () => false,
  latestSendAt: () => undefined,
  endWait: () => {},
  claimNotice: () => true,
  noteTerminalRead: () => {},
  hasReadTerminalRun: () => false,
  noteDispatchedNotice: () => {},
  takeDispatchedNotices: () => [],
  notePendingSettle: () => {},
  hasPendingSettle: () => false,
  clearPendingSettle: () => {},
};

/**
 * In-memory deduplication state shared by launch, send, read, and organize tools.
 * Remembers nothing without `layer`.
 */
export const LaunchCompletionNoticeTracker = Context.Reference<LaunchCompletionNoticeTrackerShape>(
  "t3/mcp/LaunchCompletionNoticeTracker",
  {
    defaultValue: () => noopTracker,
  },
);

export const layer = Layer.sync(LaunchCompletionNoticeTracker, makeTracker);

export const cancelQueuedLaunchNotices = Effect.fn("mcp.cancelQueuedLaunchNotices")(
  function* (input: {
    readonly callerId: ThreadId;
    readonly noticeMessageIds: ReadonlyArray<MessageId>;
    readonly threads: Pick<
      ThreadManagement.ThreadManagementService["Service"],
      "getThreadRecords" | "dispatch"
    >;
  }) {
    if (input.noticeMessageIds.length === 0) return;
    const noticeMessageIdSet = new Set(input.noticeMessageIds);
    const queuedRuns = yield* input.threads
      .getThreadRecords(input.callerId, ["runs"], { runStatuses: ["queued"] })
      .pipe(
        Effect.map(({ runs }) =>
          runs.filter(
            (run) => run.status === "queued" && noticeMessageIdSet.has(run.userMessageId),
          ),
        ),
        Effect.catchCause(() => Effect.succeed([] as const)),
      );
    for (const run of queuedRuns) {
      yield* input.threads
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`server:launch-notice-cancel:${run.userMessageId}`),
          threadId: input.callerId,
          runId: run.id,
        })
        .pipe(Effect.ignoreCause({ log: true }));
    }
  },
);

/**
 * Records terminal runs seen by `t3_thread_read` and cancels any still-queued `launch-notice`
 * wakeup on the caller thread for those exact runs.
 */
export const recordLaunchTerminalRead = Effect.fn("mcp.recordLaunchTerminalRead")(
  function* (input: {
    readonly callerId: ThreadId;
    readonly environmentId?: EnvironmentId | undefined;
    readonly readInput?: Pick<OrchestratorMcpThreadReadInput, "textOffset"> | undefined;
    readonly read: OrchestratorMcpThreadReadResult;
    readonly threads: Pick<
      ThreadManagement.ThreadManagementService["Service"],
      "getThreadRecords" | "dispatch"
    >;
  }) {
    const runIds = extractTerminalReadRunIds(input.read, input.readInput);
    if (runIds.length === 0) return;
    const tracker = yield* LaunchCompletionNoticeTracker;
    const nowMs = yield* Clock.currentTimeMillis;
    const targetKey = launchTargetKey(input.environmentId, input.read.thread.threadId);
    tracker.noteTerminalRead(input.callerId, targetKey, runIds, nowMs);

    const noticeMessageIds = tracker.takeDispatchedNotices(
      input.callerId,
      targetKey,
      runIds,
      nowMs,
    );
    yield* cancelQueuedLaunchNotices({
      callerId: input.callerId,
      noticeMessageIds,
      threads: input.threads,
    });
  },
);
