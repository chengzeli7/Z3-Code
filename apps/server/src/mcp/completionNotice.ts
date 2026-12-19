import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type OrchestratorMcpThreadSendResult,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { runOutcome } from "../orchestration-v2/RestartBackgroundNote.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as LaunchCompletionNoticeTracker from "./LaunchCompletionNoticeTracker.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { loadCaller } from "./threadAccess.ts";

const NOTICE_WAIT_MS = LaunchCompletionNoticeTracker.LAUNCH_NOTICE_TRACKER_TTL_MS;

const childSentMessageToCaller = Effect.fn("mcp.childSentMessageToCaller")(function* (input: {
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  readonly callerId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly environmentId: EnvironmentId | undefined;
  readonly runRequestedAt: DateTime.Utc | undefined;
}) {
  const { messages } = yield* input.threads
    .getThreadRecords(input.callerId, ["messages"], { messageRoles: ["user"] })
    .pipe(Effect.catchCause(() => Effect.succeed({ messages: [] as const })));
  return messages.some((message) => {
    if (message.notification !== undefined) return false;
    const fromChild =
      input.environmentId === undefined
        ? message.senderThreadId === input.childThreadId
        : message.linkedSender?.environmentId === input.environmentId &&
          message.linkedSender?.threadId === input.childThreadId;
    if (!fromChild) return false;
    return (
      input.runRequestedAt === undefined ||
      !DateTime.isLessThan(message.createdAt, input.runRequestedAt)
    );
  });
});

type NoticeTarget =
  | {
      readonly kind: "launch";
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly runId: RunId | null;
      readonly link?: string | undefined;
    }
  | (OrchestratorMcpThreadSendResult & {
      readonly kind: "send";
      readonly notifyOnCompletion: boolean | undefined;
    });

/** Register before returning to the caller, but never hold the tool open for the run. */
export const registerCompletionNotice = Effect.fn("mcp.registerCompletionNotice")(
  function* (target: NoticeTarget, environmentId?: EnvironmentId) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const callerId = scope.thread?.threadId;
    if (callerId === undefined || callerId === target.threadId) return;
    const tracker = yield* LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker;
    const targetKey = LaunchCompletionNoticeTracker.launchTargetKey(environmentId, target.threadId);
    if (target.kind === "launch") {
      tracker.rememberOwner(targetKey, callerId);
    } else {
      const owner = target.delegatedFrom;
      if (
        target.notifyOnCompletion === undefined &&
        !tracker.isOwner(targetKey, callerId) &&
        !(owner?.environmentId === scope.environmentId && owner.threadId === callerId)
      )
        return;
    }
    const runId = target.runId;
    if (runId == null) return;
    const nowMs = yield* Clock.currentTimeMillis;
    const enabled = target.kind === "launch" || target.notifyOnCompletion !== false;
    if (!tracker.watchRun(callerId, targetKey, runId, nowMs, enabled)) return;
    yield* notifyWhenRunEnds(target, callerId, runId, environmentId, nowMs).pipe(
      Effect.ensuring(Effect.sync(() => tracker.endWait(callerId, targetKey, runId))),
      Effect.ignoreCause({ log: true }),
      Effect.forkDetach,
    );
  },
  (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
);

/** Best effort: a restart or lost link drops the wait. */
const notifyWhenRunEnds = Effect.fn("mcp.notifyWhenRunEnds")(function* (
  target: NoticeTarget,
  callerId: ThreadId,
  runId: RunId,
  environmentId: EnvironmentId | undefined,
  registeredAt: number,
) {
  const { scope, threads } = yield* loadCaller();
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  const tracker = yield* LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker;
  const { threadId, link } = target;
  const wait = { threadId, runId };
  let projectId: ProjectId | undefined;
  if (target.kind === "launch") {
    projectId = target.projectId;
  } else if (environmentId === undefined) {
    const child = yield* threads.getThreadShell(threadId);
    if (child === null || child.deletedAt !== null) return;
    // A sibling's send can also create a task, but only the parent gets its delivery.
    if (
      child.lineage.relationshipToParent === "subagent" &&
      child.lineage.parentThreadId === callerId &&
      (target.taskId !== undefined || target.delivery === "steered")
    )
      return;
    projectId = child.projectId;
  } else {
    // Remote follow-ups are recorded on the caller. A steer can join an existing task.
    if (target.taskId !== undefined) return;
    if (target.delegatedFrom !== undefined && target.delivery === "steered") {
      const { subagents } = yield* threads.getThreadRecords(callerId, ["subagents"]);
      if (
        subagents.some(
          ({ remoteChild }) =>
            remoteChild?.environmentId === environmentId &&
            remoteChild.threadId === threadId &&
            remoteChild.runId === runId,
        )
      )
        return;
    }
  }
  const waited =
    environmentId === undefined && projectId !== undefined
      ? yield* threads
          .waitForThread({
            ...wait,
            projectId,
            timeoutMs: NOTICE_WAIT_MS,
            untilDelegatedWorkSettled: true,
          })
          .pipe(
            Effect.map((result) => {
              const run = result.timedOut ? undefined : (result.resultRun ?? result.run);
              return run == null
                ? undefined
                : {
                    status: runOutcome(run),
                    finalRunId: run.id,
                    requestedAt: result.run?.requestedAt ?? run.requestedAt,
                  };
            }),
          )
      : environmentId === undefined || Option.isNone(forwarding)
        ? undefined
        : yield* forwarding.value
            .waitForThread(scope, environmentId, {
              ...wait,
              timeoutMs: 45_000,
              untilDelegatedWorkSettled: true,
            })
            .pipe(
              Effect.repeat({
                while: (result) => result.timedOut,
                schedule: Schedule.spaced("1 second"),
              }),
              Effect.timeoutOption(NOTICE_WAIT_MS),
              Effect.map(
                Option.match({
                  onNone: () => undefined,
                  onSome: (result) => ({
                    requestedAt:
                      target.kind === "send" ? DateTime.makeUnsafe(registeredAt) : undefined,
                    status: result.resultRun?.status ?? result.status,
                    finalRunId: result.resultRun?.runId ?? result.runId ?? runId,
                  }),
                }),
              ),
            );
  if (waited === undefined || (waited.status !== "completed" && waited.status !== "failed")) {
    return;
  }
  const { status, finalRunId } = waited;
  // An archived or deleted caller is not woken; loadCaller refuses a deleted one.
  const { caller } = yield* loadCaller();
  if (caller === undefined || caller.archivedAt !== null) return;

  const nowMs = yield* Clock.currentTimeMillis;
  if (environmentId === undefined) {
    const childShell = yield* threads.getThreadShell(threadId);
    if (
      childShell === null ||
      childShell.deletedAt !== null ||
      childShell.archivedAt !== null ||
      childShell.settledOverride === "settled" ||
      childShell.settledAt !== null ||
      (childShell.settledOverride !== "active" &&
        tracker.hasPendingSettle(threadId, finalRunId, nowMs))
    ) {
      return;
    }
  } else if (Option.isSome(forwarding)) {
    const remoteChild = yield* forwarding.value
      .readThread(scope, environmentId, {
        threadId,
        limit: 1,
        runLimit: 0,
      })
      .pipe(Effect.catchCause(() => Effect.undefined));
    if (remoteChild?.thread.archived === true || remoteChild?.thread.settled === true) return;
  }

  const targetKey = LaunchCompletionNoticeTracker.launchTargetKey(environmentId, threadId);
  if (tracker.hasReadTerminalRun(callerId, targetKey, finalRunId, nowMs)) return;

  if (
    status === "completed" &&
    (yield* childSentMessageToCaller({
      threads,
      callerId,
      childThreadId: threadId,
      environmentId,
      runRequestedAt: waited.requestedAt,
    }))
  ) {
    return;
  }

  if (!tracker.claimNotice(callerId, targetKey, runId, finalRunId, yield* Clock.currentTimeMillis))
    return;
  const key = [callerId, environmentId ?? "", threadId, finalRunId]
    .map(encodeURIComponent)
    .join(":");
  const where = environmentId === undefined ? "" : ` environmentId ${environmentId}`;
  const action = target.kind === "launch" ? "launched" : "messaged";
  const messageId = MessageId.make(`message:launch-notice:${key}`);
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`server:launch-notice:${key}`),
    threadId: callerId,
    messageId,
    text: `The thread you ${action}, ${link ?? threadId}, ended: ${status}. Read it with t3_thread_read threadId ${threadId}${where}.`,
    notification: {
      source: { kind: "system" },
      outcome: status,
      summary: target.kind === "launch" ? `Launched thread ${status}` : `Thread ${status}`,
    },
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    createdBy: "agent",
    creationSource: "server",
  });
  const afterDispatchMs = yield* Clock.currentTimeMillis;
  if (tracker.hasReadTerminalRun(callerId, targetKey, finalRunId, afterDispatchMs)) {
    yield* LaunchCompletionNoticeTracker.cancelQueuedLaunchNotices({
      callerId,
      noticeMessageIds: [messageId],
      threads,
    });
    return;
  }
  tracker.noteDispatchedNotice({
    callerId,
    targetKey,
    runId: finalRunId,
    messageId,
    nowMs: afterDispatchMs,
  });
});
