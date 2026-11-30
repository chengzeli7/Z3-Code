import type { OrchestrationV2Run, OrchestrationV2TurnItem } from "@t3tools/contracts";

type StartableRun = Pick<OrchestrationV2Run, "startedAt" | "restartContinuationOfRunId">;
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
type BoundaryTurnItem = Pick<OrchestrationV2TurnItem, "type" | "runId" | "ordinal"> & {
  readonly messageId?: string | null | undefined;
  readonly scheduledTaskId?: string | null | undefined;
};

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

/** A fresh-session schedule run starts a side conversation; the thread's own one continues past it. */
export function isScheduledFreshRun(
  run: Pick<OrchestrationV2Run, "id" | "freshContext" | "userMessageId">,
  turnItems: ReadonlyArray<BoundaryTurnItem>,
): boolean {
  if (run.freshContext !== true) return false;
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
  return prompt?.type === "user_message" && prompt.scheduledTaskId != null;
}

/** Ordinal of the latest started fresh-context run. Runs before it never reach a provider again. */
export function contextBoundaryOrdinal(projection: {
  readonly runs: ReadonlyArray<BoundaryRun>;
  readonly turnItems: ReadonlyArray<BoundaryTurnItem>;
}): number {
  let boundary = 0;
  for (const run of projection.runs) {
    if (
      run.freshContext === true &&
      run.status !== "queued" &&
      !cancelledBeforeStart(run) &&
      run.ordinal > boundary &&
      !isScheduledFreshRun(run, projection.turnItems)
    ) {
      boundary = run.ordinal;
    }
  }
  return boundary;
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
