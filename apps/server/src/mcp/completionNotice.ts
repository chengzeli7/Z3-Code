import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type OrchestratorMcpThreadSendResult,
  OrchestratorMcpFailure,
  type ProjectId,
  type RunId,
  type ThreadId,
  canonicalJsonDigest,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { launchNoticeKey } from "../orchestration-v2/launchLineage.ts";
import { runOutcome } from "../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as LaunchCompletionNoticeTracker from "./LaunchCompletionNoticeTracker.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { matchesLaunchOwner } from "./launchOwner.ts";
import { loadCaller } from "./threadAccess.ts";

const NOTICE_WAIT_MS = LaunchCompletionNoticeTracker.LAUNCH_NOTICE_TRACKER_TTL_MS;

const childSentMessageToCaller = Effect.fn("mcp.childSentMessageToCaller")(function* (input: {
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  readonly callerId: ThreadId;
  readonly childThreadId: ThreadId;
  readonly environmentId: EnvironmentId | undefined;
  readonly replySince: () => number;
}) {
  const { messages } = yield* input.threads
    .getThreadRecords(input.callerId, ["messages"], { messageRoles: ["user"] })
    .pipe(Effect.catchCause(() => Effect.succeed({ messages: [] as const })));
  const since = input.replySince();
  return messages.some((message) => {
    if (message.notification !== undefined) return false;
    const fromChild =
      input.environmentId === undefined
        ? message.senderThreadId === input.childThreadId
        : message.linkedSender?.environmentId === input.environmentId &&
          message.linkedSender?.threadId === input.childThreadId;
    if (!fromChild) return false;
    return DateTime.toEpochMillis(message.createdAt) >= since;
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
      readonly sentAt: number;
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
    const threads = yield* ThreadManagement.ThreadManagementService;
    const receipts = threads.managerReceipts;
    let inherited = false;
    if (target.kind === "launch") {
      tracker.rememberOwner(targetKey, callerId);
    } else {
      const owner = target.delegatedFrom;
      if (target.notifyOnCompletion === undefined) {
        const delegated =
          owner?.environmentId === scope.environmentId && owner.threadId === callerId;
        let launched = tracker.isOwner(targetKey, callerId);
        if (
          !launched &&
          !delegated &&
          receipts?.enabled &&
          environmentId === undefined &&
          target.runId
        ) {
          const parent = yield* threads.getThreadShell(callerId);
          const child = yield* threads.getThreadShell(target.threadId);
          if (
            parent &&
            child &&
            child.deletedAt === null &&
            child.archivedAt === null &&
            (yield* receipts.owns(parent))
          ) {
            const { turnItems } = yield* threads.getThreadRecords(callerId, ["turnItems"], {
              turnItemTypes: ["system_notice"],
            });
            launched = turnItems.some(
              (item) =>
                item.type === "system_notice" &&
                matchesLaunchOwner(item.managerCompletionReceipt, parent, child),
            );
          }
        }
        if (!launched && !delegated) return;
        inherited = launched && environmentId === undefined && !!receipts?.enabled;
      }
    }
    const runId = target.runId;
    if (runId == null) return;
    const send = target.kind === "send" ? target : undefined;
    const explicit = !send || send.notifyOnCompletion === true;
    if (receipts && (receipts.enabled || explicit) && send?.notifyOnCompletion !== false) {
      const key = canonicalJsonDigest([environmentId ?? null, target.threadId, runId]);
      // Classify before making persistence mandatory. A replay on an old main must
      // never fall through to the foreground after a manager rotation.
      const route = yield* Effect.gen(function* () {
        const parent = yield* threads.getThreadShell(callerId);
        if (parent && (yield* receipts.owns(parent, explicit))) return { parent };
        if (explicit && parent?.originScheduledTaskId && environmentId === undefined) {
          const owner = yield* receipts.scheduledOwner(parent);
          if (owner && owner.id !== target.threadId) return { parent: owner };
        }
        return (yield* receipts.registered(callerId, key))
          ? ("skip" as const)
          : ("legacy" as const);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not classify completion watch", { cause }).pipe(
            Effect.as("skip" as const),
          ),
        ),
      );
      if (route === "skip") return;
      if (route !== "legacy") {
        const { parent } = route;
        const register = Effect.gen(function* () {
          // A later explicit steer can upgrade a silent watch on the same run.
          if ((!send || !explicit) && (yield* receipts.registered(parent.id, key))) return;
          const child =
            environmentId === undefined ? yield* threads.getThreadShell(target.threadId) : null;
          // A task ID from another parent or peer does not deliver to this caller.
          const ownChild =
            child?.lineage.relationshipToParent === "subagent" &&
            child.lineage.parentThreadId === parent.id;
          if (ownChild && send?.taskId !== undefined) return;
          if (send && (ownChild || environmentId !== undefined)) {
            const { subagents } = yield* threads.getThreadRecords(parent.id, ["subagents"]);
            if (
              subagents.some(
                (task) =>
                  task.origin === "app_owned" &&
                  task.completionDelivery?.state !== "disposed" &&
                  (environmentId === undefined
                    ? task.childThreadId === target.threadId
                    : task.remoteChild?.environmentId === environmentId &&
                      task.remoteChild.threadId === target.threadId) &&
                  (task.result === null ||
                    task.remoteChild?.runId === runId ||
                    (task.completedAt !== null &&
                      DateTime.toEpochMillis(task.completedAt) >= send.sentAt)),
              )
            )
              return;
          }
          if (send && explicit) tracker.unmute(parent.id, targetKey, runId, send.sentAt);
          yield* receipts.publish(
            {
              source: "launch",
              launchNoticeLink:
                explicit || inherited ? (target.link ?? target.threadId) : undefined,
              noticeSend:
                send && (explicit || inherited)
                  ? { messageId: send.messageId, sentAt: send.sentAt }
                  : undefined,
              key,
              status: "running",
              parentThreadId: parent.id,
              parentProjectId: parent.projectId,
              parentRunId: parent.activeRunId ?? parent.latestRunId,
              childThreadId: target.threadId,
              childProjectId: target.kind === "launch" ? target.projectId : child?.projectId,
              requestedRunId: runId,
              environmentId,
            },
            target.link ?? target.threadId,
          );
        });
        yield* register.pipe(
          Effect.retry({ times: 3, schedule: Schedule.exponential("50 millis") }),
        );
        // Keep the scheduled caller's own completion callback as well.
        if (parent.id === callerId) return;
      }
    }
    const nowMs = yield* Clock.currentTimeMillis;
    if (!tracker.watchRun(callerId, targetKey, runId, nowMs, send?.notifyOnCompletion, send))
      return;
    yield* notifyWhenRunEnds(target, callerId, runId, environmentId).pipe(
      Effect.ensuring(Effect.sync(() => tracker.endWait(callerId, targetKey, runId))),
      Effect.ignoreCause({ log: true }),
      Effect.forkDetach,
    );
  },
  (effect) =>
    effect.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Failed to persist manager completion watch", { cause }),
      ),
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message:
              "The request was accepted but its completion watch could not be confirmed. Reuse the original request ID to retry.",
          }),
      ),
    ),
);

/** Best effort: a restart or lost link drops the wait. */
const notifyWhenRunEnds = Effect.fn("mcp.notifyWhenRunEnds")(function* (
  target: NoticeTarget,
  callerId: ThreadId,
  runId: RunId,
  environmentId: EnvironmentId | undefined,
) {
  const { scope, threads } = yield* loadCaller();
  const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  const tracker = yield* LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker;
  const { threadId } = target;
  const wait = { threadId, runId };
  const targetKey = LaunchCompletionNoticeTracker.launchTargetKey(environmentId, threadId);
  let projectId: ProjectId | undefined;
  let queuedBehindDelegate = false;
  if (target.kind === "launch") {
    projectId = target.projectId;
  } else if (environmentId === undefined) {
    const child = yield* threads.getThreadShell(threadId);
    if (child === null || child.deletedAt !== null) return;
    if (
      child.lineage.relationshipToParent === "subagent" &&
      child.lineage.parentThreadId === callerId
    ) {
      // The initial task owns untagged runs until it has a result, including a restart.
      if (target.taskId !== undefined) return;
      const { subagents } = yield* threads.getThreadRecords(callerId, ["subagents"], {
        subagentChildThreadIds: [threadId],
      });
      if (
        subagents.some(
          (task) =>
            task.origin === "app_owned" &&
            task.childThreadId === threadId &&
            task.completionDelivery?.state !== "disposed" &&
            (task.result === null ||
              (task.completedAt != null &&
                DateTime.toEpochMillis(task.completedAt) >= target.sentAt)),
        )
      )
        return;
    }
    projectId = child.projectId;
  } else if (
    target.delegatedFrom !== undefined ||
    (target.delivery !== "started" && !tracker.isOwner(targetKey, callerId))
  ) {
    // A remote task follows continuations, which need not share its original run ID.
    const { subagents } = yield* threads.getThreadRecords(callerId, ["subagents"]);
    for (const task of subagents) {
      const remote = task.remoteChild;
      if (
        remote?.environmentId !== environmentId ||
        remote.threadId !== threadId ||
        task.completionDelivery?.state === "disposed"
      )
        continue;
      if (remote.runId === runId) return;
      if (
        task.result !== null &&
        (task.completedAt == null || DateTime.toEpochMillis(task.completedAt) < target.sentAt)
      )
        continue;
      if (
        target.delivery === "steered" ||
        target.delivery === "restarted" ||
        remote.runId === undefined
      )
        return;
      // A queued send may run independently or be moved into the active delegate.
      queuedBehindDelegate = target.delivery === "queued";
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
                    startedAt: DateTime.toEpochMillis(
                      result.run?.startedAt ?? result.run?.requestedAt ?? run.requestedAt,
                    ),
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
                    startedAt:
                      target.kind === "send" &&
                      target.delivery === "queued" &&
                      result.startedAt != null
                        ? DateTime.toEpochMillis(DateTime.makeUnsafe(result.startedAt))
                        : 0,
                    answeredBy: result.runId,
                    status: result.resultRun?.status ?? result.status,
                    finalRunId: result.resultRun?.runId ?? result.runId ?? runId,
                  }),
                }),
              ),
            );
  if (waited === undefined || (waited.status !== "completed" && waited.status !== "failed")) {
    return;
  }
  if (queuedBehindDelegate && "answeredBy" in waited && waited.answeredBy !== runId) return;
  const { status, finalRunId } = waited;
  let startedAt = waited.startedAt;
  // An archived or deleted caller is not woken; loadCaller refuses a deleted one.
  const { caller } = yield* loadCaller();
  if (caller === undefined || caller.archivedAt !== null) return;

  if (environmentId !== undefined && Option.isSome(forwarding)) {
    const needStart = target.kind === "send" && target.delivery === "queued" && startedAt === 0;
    const remoteChild = yield* forwarding.value
      .readThread(scope, environmentId, {
        threadId,
        limit: 1,
        runLimit: needStart ? 10 : 0,
      })
      .pipe(Effect.catchCause(() => Effect.undefined));
    if (remoteChild?.thread.archived === true || remoteChild?.thread.settled === true) return;
    if (needStart) {
      const start = remoteChild?.recentRuns.find((run) => run.runId === runId)?.startedAt;
      if (start != null) startedAt = DateTime.toEpochMillis(DateTime.makeUnsafe(start));
    }
  }

  yield* dispatchCompletionNotice({
    target,
    callerId,
    runId,
    environmentId,
    finalRunId,
    status,
    startedAt,
    durable: false,
  });
});

interface CompletionNotice {
  readonly target: Pick<NoticeTarget, "kind" | "threadId" | "link"> & {
    readonly sentAt?: number;
  };
  readonly callerId: ThreadId;
  readonly runId: RunId;
  readonly environmentId: EnvironmentId | undefined;
  readonly finalRunId: RunId;
  readonly parentRunId?: RunId | null;
  readonly status: "completed" | "failed";
  readonly startedAt: number;
  readonly durable: boolean;
}

export const dispatchCompletionNotice = Effect.fn("mcp.dispatchCompletionNotice")(function* (
  input: CompletionNotice,
) {
  const { target, callerId, runId, environmentId, finalRunId, status, startedAt } = input;
  const { threadId, link } = target;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const tracker = yield* LaunchCompletionNoticeTracker.LaunchCompletionNoticeTracker;
  const targetKey = LaunchCompletionNoticeTracker.launchTargetKey(environmentId, threadId);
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
  }
  if (tracker.hasReadTerminalRun(callerId, targetKey, finalRunId, nowMs)) return;

  if (
    status === "completed" &&
    (yield* childSentMessageToCaller({
      threads,
      callerId,
      childThreadId: threadId,
      environmentId,
      replySince: () =>
        Math.max(
          startedAt,
          tracker.latestSendAt(callerId, targetKey, runId) ?? 0,
          target.sentAt ?? 0,
          tracker.latestSendAt(callerId, targetKey, finalRunId) ?? 0,
        ),
    }))
  ) {
    return;
  }

  // A durable receipt must retry failed dispatches. Its stable command ID, not a
  // process-local claim taken before dispatch, deduplicates replays across restarts.
  if (input.durable) {
    if (
      tracker.hasReadTerminalRun(callerId, targetKey, finalRunId, yield* Clock.currentTimeMillis) ||
      tracker.isMuted(callerId, targetKey, runId) ||
      tracker.isMuted(callerId, targetKey, finalRunId)
    )
      return;
  } else if (
    !tracker.claimNotice(callerId, targetKey, runId, finalRunId, yield* Clock.currentTimeMillis)
  ) {
    return;
  }
  const key = launchNoticeKey(callerId, environmentId, threadId, finalRunId);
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
      ...(input.parentRunId && { sourceRunId: input.parentRunId }),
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
