import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  RunId,
} from "@t3tools/contracts";
import { latestExecutedRun, runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";

type Projection = Pick<
  OrchestrationV2ThreadProjection,
  "plans" | "runs" | "runtimeRequests" | "providerTurns"
>;

function isActiveRunStatus(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "preparing" || status === "starting" || status === "running" || status === "waiting"
  );
}

function previousExecutedRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  current: OrchestrationV2Run,
): OrchestrationV2Run | null {
  let previous: OrchestrationV2Run | null = null;
  for (const candidate of runs) {
    if (candidate.id === current.id) continue;
    if (candidate.status === "queued" || candidate.status === "rolled_back") continue;
    if (candidate.status === "cancelled" && candidate.startedAt === null) continue;
    if (previous === null || runRanAfter(candidate, previous)) previous = candidate;
  }
  return previous;
}

export function deriveComposerTaskProgress(
  projection: Projection | null,
  usageLimitRunId: RunId | null,
) {
  if (projection === null) return null;
  const run = latestExecutedRun(projection.runs);
  if (run === null || run.status === "rolled_back") return null;

  const isUsageLimitBlocked = run.id === usageLimitRunId;
  if (run.status === "completed" && !isUsageLimitBlocked) return null;

  const findRunPlan = (runId: RunId) =>
    projection.plans.findLast(
      (plan) => plan.kind === "todo_list" && plan.runId === runId && plan.status !== "superseded",
    );

  const currentRunPlan = findRunPlan(run.id);
  const continuationRunId =
    run.restartContinuationOfRunId ??
    run.manualContinuationOfRunId ??
    run.usageLimitContinuationOfRunId ??
    null;
  const plan =
    currentRunPlan ??
    (isActiveRunStatus(run.status)
      ? ((continuationRunId !== null ? findRunPlan(continuationRunId) : undefined) ??
        (() => {
          const previous = previousExecutedRun(projection.runs, run);
          return previous === null ? undefined : findRunPlan(previous.id);
        })())
      : undefined);
  if (plan?.kind !== "todo_list") return null;

  const activeIndex = plan.steps.findIndex((step) => step.status === "running");
  const index =
    activeIndex === -1 ? plan.steps.findIndex((step) => step.status === "pending") : activeIndex;
  const step = plan.steps[index];
  if (step === undefined) return null;

  const hasPendingRequest =
    run.activeAttemptId !== null &&
    projection.runtimeRequests.some(
      (request) =>
        request.status === "pending" &&
        request.kind !== "dynamic_tool_call" &&
        projection.providerTurns.some(
          (turn) => turn.id === request.providerTurnId && turn.runAttemptId === run.activeAttemptId,
        ),
    );
  const status = isUsageLimitBlocked
    ? "blocked"
    : run.status === "failed" || run.status === "interrupted" || run.status === "cancelled"
      ? "failed"
      : run.status === "waiting" || hasPendingRequest
        ? "blocked"
        : activeIndex === -1
          ? "pending"
          : "running";
  return { plan, index, step, status } as const;
}

const titleSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function truncateTaskTitle(title: string) {
  let prefix = "";
  let count = 0;
  for (const { segment } of titleSegmenter.segment(title)) {
    if (count === 10) return prefix + "...";
    prefix += segment;
    count += 1;
  }
  return title;
}
