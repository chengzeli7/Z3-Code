import {
  idleCompactionOf,
  type OrchestrationV2ActiveTurnSummary,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type RunId,
  type ScheduledTaskId,
} from "@t3tools/contracts";

type StartableRun = Pick<OrchestrationV2Run, "startedAt" | "restartContinuationOfRunId">;
type ContinuationRun = Pick<
  OrchestrationV2Run,
  "restartContinuationOfRunId" | "usageLimitContinuationOfRunId" | "manualContinuationOfRunId"
>;
type BoundaryRun = Pick<
  OrchestrationV2Run,
  | "id"
  | "ordinal"
  | "status"
  | "startedAt"
  | "restartContinuationOfRunId"
  | "freshContext"
  | "userMessageId"
>;
type CountableRun = BoundaryRun & ContinuationRun;
type BoundaryTurnItem = Pick<OrchestrationV2TurnItem, "type" | "runId" | "ordinal"> & {
  readonly messageId?: string | null | undefined;
  readonly scheduledTaskId?: string | null | undefined;
};
type BoundaryMessage = Pick<
  OrchestrationV2ConversationMessage,
  | "id"
  | "role"
  | "text"
  | "attachments"
  | "createdBy"
  | "creationSource"
  | "idleCompaction"
  | "delegatedCompletion"
  | "notification"
  | "scheduledTaskId"
>;

/** Unstarted runs have no lost work to continue, except prepared continuations carrying a source run. */
export function neverStarted(run: StartableRun): boolean {
  return run.startedAt === null && run.restartContinuationOfRunId === undefined;
}

/** Restart-cancelled unstarted runs supersede nothing; user-stopped unstarted runs do. */
export function cancelledBeforeStart(
  run: Pick<OrchestrationV2Run, "status" | "startedAt" | "restartContinuationOfRunId">,
): boolean {
  return run.status === "cancelled" && neverStarted(run);
}

export function continuationParentRunId(run: ContinuationRun): RunId | undefined {
  return (
    run.restartContinuationOfRunId ??
    run.usageLimitContinuationOfRunId ??
    run.manualContinuationOfRunId
  );
}

function isLiveRunStatus(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "queued" ||
    status === "preparing" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

export function isNonConversationWakeMessage(message: BoundaryMessage | undefined): boolean {
  if (message === undefined) return false;
  return (
    message.delegatedCompletion !== undefined ||
    message.notification !== undefined ||
    idleCompactionOf(message) !== undefined
  );
}

/** The schedule that sent the run's prompt, when one did. */
export function scheduledRunTaskId(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  turnItems: ReadonlyArray<BoundaryTurnItem>,
  messages?: ReadonlyArray<Pick<BoundaryMessage, "id" | "scheduledTaskId">> | undefined,
): ScheduledTaskId | undefined {
  // A steering restart replaces userMessageId; the run's first prompt still records its origin.
  // A compacted thread's command read loads these prompts for every fresh-context run.
  let prompt: BoundaryTurnItem | undefined;
  for (const item of turnItems) {
    if (item.type !== "user_message") continue;
    if (item.runId === run.id) {
      if (prompt?.runId !== run.id || item.ordinal < prompt.ordinal) prompt = item;
    } else if (prompt === undefined && item.messageId === run.userMessageId) {
      prompt = item;
    }
  }
  if (prompt?.type === "user_message") {
    return (prompt.scheduledTaskId ?? undefined) as ScheduledTaskId | undefined;
  }
  if (messages === undefined) return undefined;
  const message = messages.find((candidate) => candidate.id === run.userMessageId);
  return (message?.scheduledTaskId ?? undefined) as ScheduledTaskId | undefined;
}

/** A fresh-session schedule run starts a side conversation; the thread's own one continues past it. */
export function isScheduledFreshRun(
  run: Pick<OrchestrationV2Run, "id" | "freshContext" | "userMessageId">,
  turnItems: ReadonlyArray<BoundaryTurnItem>,
  messages?: ReadonlyArray<Pick<BoundaryMessage, "id" | "scheduledTaskId">> | undefined,
): boolean {
  return run.freshContext === true && scheduledRunTaskId(run, turnItems, messages) !== undefined;
}

/** Ordinal of the latest started fresh-context run. Runs before it never reach a provider again. */
export function contextBoundaryOrdinal(projection: {
  readonly runs: ReadonlyArray<BoundaryRun>;
  readonly turnItems: ReadonlyArray<BoundaryTurnItem>;
  readonly messages?: ReadonlyArray<Pick<BoundaryMessage, "id" | "scheduledTaskId">> | undefined;
}): number {
  let boundary = 0;
  for (const run of projection.runs) {
    if (
      run.freshContext === true &&
      run.status !== "queued" &&
      !cancelledBeforeStart(run) &&
      run.ordinal > boundary &&
      !isScheduledFreshRun(run, projection.turnItems, projection.messages)
    ) {
      boundary = run.ordinal;
    }
  }
  return boundary;
}

export function isCountedActiveTurnRun(
  run: CountableRun,
  projection: {
    readonly turnItems: ReadonlyArray<BoundaryTurnItem>;
    readonly messages?: ReadonlyArray<BoundaryMessage> | undefined;
  },
  messageById?: ReadonlyMap<string, BoundaryMessage>,
): boolean {
  if (run.status === "rolled_back" || run.status === "queued") return false;
  if (neverStarted(run)) return false;
  if (continuationParentRunId(run) !== undefined) return false;
  if (isScheduledFreshRun(run, projection.turnItems, projection.messages)) return false;
  const message =
    messageById !== undefined
      ? messageById.get(String(run.userMessageId))
      : projection.messages?.find((candidate) => candidate.id === run.userMessageId);
  if (isNonConversationWakeMessage(message)) return false;
  return true;
}

/**
 * Computes the settled active-turn baseline for a full projection, matching the SQL summary
 * produced by bounded snapshot reads: all runs strictly before the earliest live/queued run.
 */
export function computeActiveTurnSummary(projection: {
  readonly runs: ReadonlyArray<CountableRun>;
  readonly turnItems: ReadonlyArray<BoundaryTurnItem>;
  readonly messages?: ReadonlyArray<BoundaryMessage> | undefined;
}): OrchestrationV2ActiveTurnSummary {
  let minLiveOrdinal: number | null = null;
  for (const run of projection.runs) {
    if (isLiveRunStatus(run.status)) {
      if (minLiveOrdinal === null || run.ordinal < minLiveOrdinal) {
        minLiveOrdinal = run.ordinal;
      }
    }
  }
  const settledRuns =
    minLiveOrdinal === null
      ? projection.runs
      : projection.runs.filter((run) => run.ordinal < minLiveOrdinal);
  let throughRunOrdinal = 0;
  for (const run of settledRuns) {
    if (run.ordinal > throughRunOrdinal) throughRunOrdinal = run.ordinal;
  }
  const boundary = contextBoundaryOrdinal({
    runs: settledRuns,
    turnItems: projection.turnItems,
    messages: projection.messages,
  });
  const messageById =
    projection.messages === undefined
      ? undefined
      : new Map(projection.messages.map((message) => [String(message.id), message]));
  let count = 0;
  for (const run of settledRuns) {
    if (run.ordinal < boundary) continue;
    if (isCountedActiveTurnRun(run, projection, messageById)) count += 1;
  }
  return { count, throughRunOrdinal };
}

/** Rows of runs from the latest context boundary on; all rows when nothing was cleared. */
export function turnItemsSinceContextBoundary<
  TItem extends BoundaryTurnItem,
  TRun extends BoundaryRun = BoundaryRun,
>(projection: {
  readonly runs: ReadonlyArray<TRun>;
  readonly turnItems: ReadonlyArray<TItem>;
}): { readonly boundary: number; readonly turnItems: ReadonlyArray<TItem> } {
  const boundary = contextBoundaryOrdinal(projection);
  if (boundary === 0) return { boundary, turnItems: projection.turnItems };
  const kept = new Set(
    projection.runs.filter((run) => run.ordinal >= boundary).map((run) => run.id),
  );
  return {
    boundary,
    turnItems: projection.turnItems.filter((item) => item.runId !== null && kept.has(item.runId)),
  };
}
