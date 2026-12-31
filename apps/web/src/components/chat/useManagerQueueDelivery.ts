import {
  deriveThreadQueueWorkflowState,
  runStopRequested,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  latestProviderTurnForAttempt,
  TurnItemId,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { useEffect, useRef } from "react";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { isManagerUserMessage } from "./guaguaActivity.logic";

type Projection = Parameters<typeof deriveThreadQueueWorkflowState>[0];

/**
 * Checks all queued manager user runs for a matching prompt, including runs whose message
 * already has a visible timeline row (which `queuedManagerTurnItems` omits to avoid duplicate rows).
 */
export function hasQueuedManagerUserMessage(
  projection: Projection | null,
  messageText: string,
): boolean {
  if (projection === null || !projection.runs.some((run) => run.status === "queued")) return false;
  return deriveThreadQueueWorkflowState(projection).queuedRuns.some(
    ({ message }) =>
      message !== undefined && isManagerUserMessage(message) && message.text.trim() === messageText,
  );
}

/**
 * Messages you sent that wait for a turn of their own, as items for the conversation. The thread
 * keeps such an item out of its timeline until the run starts, and shows a queue instead.
 */
export function queuedManagerTurnItems(
  projection: Projection,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  if (!projection.runs.some((run) => run.status === "queued")) return [];
  return deriveThreadQueueWorkflowState(projection).queuedRuns.flatMap(({ run, message }) => {
    if (message === undefined || !isManagerUserMessage(message)) return [];
    const started = projection.visibleTurnItems.some(
      ({ item }) => item.type === "user_message" && item.messageId === message.id,
    );
    if (started) return [];
    const id = TurnItemId.make(`queued:${message.id}`);
    return [
      {
        position: projection.visibleTurnItems.length,
        visibility: "local" as const,
        sourceThreadId: message.threadId,
        sourceItemId: id,
        item: {
          id,
          threadId: message.threadId,
          runId: run.id,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: run.ordinal,
          status: "pending" as const,
          title: null,
          startedAt: message.createdAt,
          completedAt: null,
          updatedAt: message.createdAt,
          type: "user_message" as const,
          messageId: message.id,
          inputIntent: "queued_turn" as const,
          text: message.text,
          attachments: message.attachments,
          ...(message.context ? { context: message.context } : {}),
          createdBy: message.createdBy,
          creationSource: message.creationSource,
        },
      },
    ];
  });
}

export function managerQueueStatus(projection: Projection, runId: RunId) {
  const queued = projection.runs.find((run) => run.id === runId && run.status === "queued");
  if (!queued || queued.queueHeld || !queued.steerInPlace) return "queued";
  const targetId = queued.steerWhenReadyRunId;
  if (!targetId) return "starting";
  const target = projection.runs.find((run) => run.id === targetId);
  if (!target || target.queueHeld || runStopRequested(projection, targetId)) return "queued";
  const turn = latestProviderTurnForAttempt(projection.providerTurns, target.activeAttemptId);
  return target.status === "queued" ||
    target.status === "preparing" ||
    target.status === "starting" ||
    (target.status === "running" && (!turn || turn.status === "pending"))
    ? "steering"
    : "queued";
}

/** Only recover a held queue. A live turn never consumes another message automatically. */
export function nextManagerQueueDelivery(projection: Projection) {
  if (!projection.runs.some((run) => run.status === "queued")) return null;
  const workflow = deriveThreadQueueWorkflowState(projection);
  const next = workflow.queuedRuns[0];
  if (
    !workflow.canSendNow ||
    !next?.run.queueHeld ||
    !next.message ||
    !isManagerUserMessage(next.message) ||
    next.run.steerWhenReadyRunId !== undefined
  )
    return null;
  const last = projection.runs.findLast((run) => run.status !== "queued" && run.startedAt !== null);
  // A failure or cancellation may leave input whose provider acknowledgement was lost.
  // Only a clean finish can resume a held manager queue without another user action.
  return (last && last.status !== "completed") || runStopRequested(projection, last?.id)
    ? null
    : { type: "start" as const, runId: next.run.id };
}

export function managerSteerTarget(projection: Projection, runId: RunId) {
  const workflow = deriveThreadQueueWorkflowState(projection);
  const next = workflow.queuedRuns.find(({ run }) => run.id === runId);
  const active = workflow.activeRun;
  const provider = projection.providerThreads.find(
    (thread) =>
      thread.id === (active?.providerThreadId ?? projection.thread.activeProviderThreadId),
  );
  const turns = projection.providerSessions.find(
    (session) => session.id === provider?.providerSessionId,
  )?.capabilities.turns;
  const turn = latestProviderTurnForAttempt(projection.providerTurns, active?.activeAttemptId);
  return workflow.canPromoteToSteer &&
    active?.providerThreadId === next?.run.providerThreadId &&
    (!turn || turn.status === "running" || turn.status === "pending") &&
    turns?.supportsActiveSteering === true &&
    !turns.activeSteeringInterruptsTools &&
    !(turns.activeSteeringAcceptsAttachments === false && next?.message?.attachments.length) &&
    (!active?.modelSelection ||
      !next?.run.modelSelection ||
      modelSelectionsEqual(active.modelSelection, next.run.modelSelection)) &&
    !workflow.promoteSkipsCompaction &&
    !workflow.activeRun?.internalDelivery &&
    next?.message &&
    isManagerUserMessage(next.message) &&
    !isSlashCommand(next.message) &&
    !next.message.scheduledTaskId &&
    !next.stopBlocksPromotion &&
    !next.startsOwnTurn &&
    !next.run.steerWhenReadyRunId
    ? (workflow.activeRun?.id ?? null)
    : null;
}

export function useManagerQueueDelivery(input: {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projection: Projection | null;
  readonly canSteer: boolean;
}) {
  const { environmentId, threadId, projection, enabled, canSteer } = input;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const tried = useRef<string | null>(null);
  const runId = enabled && projection ? nextManagerQueueDelivery(projection)?.runId : undefined;
  const previous = runId && projection?.runs.findLast((run) => run.status !== "queued")?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resume a held queue once when the previous run ends
  useEffect(() => {
    if (!runId) return;
    const attempt = JSON.stringify([environmentId, threadId, runId, previous]);
    if (tried.current === attempt) return;
    tried.current = attempt;
    void resume({ environmentId, input: { threadId, runId } });
  }, [environmentId, resume, runId, previous, threadId]);

  if (!enabled || !projection || !projection.runs.some((run) => run.status === "queued"))
    return undefined;
  return (queuedRunId: RunId) => {
    const queued = projection.runs.find((run) => run.id === queuedRunId && run.status === "queued");
    if (!queued || (queued.steerWhenReadyRunId && !queued.steerInPlace)) return null;
    const targetRunId = canSteer ? managerSteerTarget(projection, queuedRunId) : null;
    return {
      status: managerQueueStatus(projection, queuedRunId),
      steer: targetRunId
        ? () =>
            promote({
              environmentId,
              input: { threadId, queuedRunId, targetRunId, steerInPlace: true },
            })
        : null,
      cancel: () => cancel({ environmentId, input: { threadId, runId: queuedRunId } }),
    };
  };
}
