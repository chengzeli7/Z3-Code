import type { OrchestrationV2ThreadProjection, RunId } from "@t3tools/contracts";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";

type Projection = Pick<
  OrchestrationV2ThreadProjection,
  "plans" | "runs" | "runtimeRequests" | "providerTurns"
>;

export function deriveComposerTaskProgress(
  projection: Projection | null,
  usageLimitRunId: RunId | null,
) {
  if (projection === null) return null;
  const run = latestExecutedRun(projection.runs);
  if (run === null || run.status === "rolled_back") return null;
  const rolledBackRunIds = new Set(
    projection.runs
      .filter((candidate) => candidate.status === "rolled_back")
      .map((candidate) => candidate.id),
  );
  const currentRunPlan = projection.plans.findLast(
    (plan) => plan.kind === "todo_list" && plan.runId === run.id && plan.status !== "superseded",
  );
  const plan =
    currentRunPlan ??
    projection.plans.findLast(
      (candidate) =>
        candidate.kind === "todo_list" &&
        candidate.status !== "superseded" &&
        (candidate.runId === null || !rolledBackRunIds.has(candidate.runId)),
    );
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
  const status =
    run.id === usageLimitRunId
      ? "blocked"
      : run.status === "failed" || run.status === "interrupted" || run.status === "cancelled"
        ? "failed"
        : run.status === "completed"
          ? "unfinished"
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
