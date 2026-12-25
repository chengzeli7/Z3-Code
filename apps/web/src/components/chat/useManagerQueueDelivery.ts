import {
  deriveThreadQueueWorkflowState,
  runStopRequested,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  TurnItemId,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { useEffect, useRef } from "react";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { isManagerUserMessage } from "./guaguaActivity.logic";

type ManagerQueueDelivery =
  | { readonly type: "steer"; readonly runId: RunId; readonly targetRunId: RunId }
  | { readonly type: "start"; readonly runId: RunId };

type Projection = Parameters<typeof deriveThreadQueueWorkflowState>[0];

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

/**
 * What a message you already sent still needs to reach the manager. The server starts a queued
 * message when the turn ahead ends, so this covers the rest: a turn that can take it now, and a
 * queue held by a restart or a failed turn, which would wait for a press the chat does not ask for.
 */
export function nextManagerQueueDelivery(
  projection: Projection,
  canSteer: boolean,
): ManagerQueueDelivery | null {
  if (!projection.runs.some((run) => run.status === "queued")) return null;
  const workflow = deriveThreadQueueWorkflowState(projection);
  const next = workflow.queuedRuns.find(
    ({ run, message }) =>
      message !== undefined &&
      isManagerUserMessage(message) &&
      run.steerWhenReadyRunId === undefined,
  );
  if (next === undefined) return null;
  const { activeRun } = workflow;
  if (activeRun !== null) {
    return canSteer &&
      activeRun.status === "running" &&
      workflow.canPromoteToSteer &&
      !workflow.promoteSkipsCompaction &&
      !next.stopBlocksPromotion &&
      !next.startsOwnTurn
      ? { type: "steer", runId: next.run.id, targetRunId: activeRun.id }
      : null;
  }
  // Stop means stop. What waited goes out with the next message instead.
  const last = projection.runs.findLast((run) => run.status !== "queued" && run.startedAt !== null);
  return workflow.canSendNow &&
    next.run.queueHeld === true &&
    !runStopRequested(projection, last?.id)
    ? { type: "start", runId: next.run.id }
    : null;
}

/** Sends each waiting message along once per turn it could join, so a refusal is not a loop. */
export function useManagerQueueDelivery(input: {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projection: Projection | null;
  readonly canSteer: boolean;
}) {
  const { environmentId, threadId, projection } = input;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun, { reportFailure: false });
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue, { reportFailure: false });
  const tried = useRef(new Set<string>());
  const delivery =
    input.enabled && projection !== null
      ? nextManagerQueueDelivery(projection, input.canSteer)
      : null;
  const type = delivery?.type;
  const runId = delivery?.runId;
  const targetRunId =
    delivery?.type === "steer"
      ? delivery.targetRunId
      : projection?.runs.findLast((run) => run.status !== "queued")?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- passes a sent message on when the thread's queue lets it through
  useEffect(() => {
    if (type === undefined || runId === undefined) return;
    const attempt = JSON.stringify([type, runId, targetRunId]);
    if (tried.current.has(attempt)) return;
    tried.current.add(attempt);
    if (type === "start") void resume({ environmentId, input: { threadId, runId } });
    else if (targetRunId !== undefined)
      void promote({ environmentId, input: { threadId, queuedRunId: runId, targetRunId } });
  }, [environmentId, promote, resume, runId, targetRunId, threadId, type]);
}
