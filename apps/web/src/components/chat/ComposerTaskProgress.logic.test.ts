import {
  NodeId,
  PlanId,
  RunId,
  ThreadId,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { deriveComposerTaskProgress } from "./ComposerTaskProgress.logic";

const THREAD_ID = ThreadId.make("thread-task-progress");

function makeRun(
  id: string,
  ordinal: number,
  status: OrchestrationV2Run["status"],
): OrchestrationV2Run {
  const requestedAt = DateTime.makeUnsafe(`2026-12-03T09:0${ordinal}:00.000Z`);
  const startedAt = DateTime.makeUnsafe(`2026-12-03T09:0${ordinal}:01.000Z`);
  const completedAt =
    status === "running" || status === "waiting"
      ? null
      : DateTime.makeUnsafe(`2026-12-03T09:0${ordinal}:30.000Z`);
  return {
    id: RunId.make(id),
    threadId: THREAD_ID,
    ordinal,
    status,
    activeAttemptId: null,
    latestAttemptId: null,
    trigger: { kind: "user_message", messageId: null },
    modelSelection: null,
    runtimeMode: "full-access",
    interactionMode: "default",
    requestedAt,
    startedAt,
    completedAt,
    error: null,
  } as unknown as OrchestrationV2Run;
}

type TodoPlanArtifact = Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }>;

function makeTodoPlan(
  id: string,
  runId: string,
  steps: TodoPlanArtifact["steps"],
): TodoPlanArtifact {
  return {
    id: PlanId.make(id),
    threadId: THREAD_ID,
    runId: RunId.make(runId),
    nodeId: NodeId.make(`node-${id}`),
    kind: "todo_list",
    status: "active",
    steps,
  };
}

describe("deriveComposerTaskProgress", () => {
  it("carries over the latest unfinished todo_list when a subsequent run has not created a new one", () => {
    const run1 = makeRun("run-1", 1, "completed");
    const run2 = makeRun("run-2", 2, "running");
    const plan1 = makeTodoPlan("plan-1", "run-1", [
      { id: "s1", text: "Map scope", status: "completed" },
      { id: "s2", text: "Sol fixes", status: "running" },
      { id: "s3", text: "Astra audit", status: "pending" },
    ]);

    const result = deriveComposerTaskProgress(
      {
        runs: [run1, run2],
        plans: [plan1],
        runtimeRequests: [],
        providerTurns: [],
      },
      null,
    );

    expect(result).not.toBeNull();
    expect(result?.plan.id).toBe(plan1.id);
    expect(result?.index).toBe(1);
    expect(result?.step.text).toBe("Sol fixes");
    expect(result?.status).toBe("running");
  });

  it("prefers the current run todo_list and hides the pill once all steps are completed", () => {
    const run1 = makeRun("run-1", 1, "completed");
    const run2 = makeRun("run-2", 2, "running");
    const plan1 = makeTodoPlan("plan-1", "run-1", [
      { id: "s1", text: "Old step", status: "running" },
    ]);
    const plan2 = makeTodoPlan("plan-2", "run-2", [
      { id: "s1", text: "Old step", status: "completed" },
      { id: "s2", text: "Final check", status: "completed" },
    ]);

    const result = deriveComposerTaskProgress(
      {
        runs: [run1, run2],
        plans: [plan1, plan2],
        runtimeRequests: [],
        providerTurns: [],
      },
      null,
    );

    expect(result).toBeNull();
  });

  it("ignores unfinished todo_list plans belonging to rolled_back runs", () => {
    const run1 = makeRun("run-1", 1, "rolled_back");
    const run2 = makeRun("run-2", 2, "running");
    const plan1 = makeTodoPlan("plan-1", "run-1", [
      { id: "s1", text: "Rolled back step", status: "running" },
    ]);

    const result = deriveComposerTaskProgress(
      {
        runs: [run1, run2],
        plans: [plan1],
        runtimeRequests: [],
        providerTurns: [],
      },
      null,
    );

    expect(result).toBeNull();
  });

  it("hides automatically once the latest run completes even if steps were left unfinished", () => {
    const run1 = makeRun("run-1", 1, "completed");
    const plan1 = makeTodoPlan("plan-1", "run-1", [
      { id: "s1", text: "Step one", status: "completed" },
      { id: "s2", text: "Step two", status: "pending" },
    ]);

    const result = deriveComposerTaskProgress(
      {
        runs: [run1],
        plans: [plan1],
        runtimeRequests: [],
        providerTurns: [],
      },
      null,
    );

    expect(result).toBeNull();
  });

  it("keeps showing blocked when a completed run hit a usage limit", () => {
    const run1 = makeRun("run-1", 1, "completed");
    const plan1 = makeTodoPlan("plan-1", "run-1", [
      { id: "s1", text: "Step one", status: "completed" },
      { id: "s2", text: "Step two", status: "running" },
    ]);

    const result = deriveComposerTaskProgress(
      {
        runs: [run1],
        plans: [plan1],
        runtimeRequests: [],
        providerTurns: [],
      },
      run1.id,
    );

    expect(result?.status).toBe("blocked");
    expect(result?.step.text).toBe("Step two");
  });

  it("does not resurrect an older unfinished todo_list after an intervening run completed without one", () => {
    const run1 = makeRun("run-1", 1, "completed");
    const run2 = makeRun("run-2", 2, "completed");
    const run3 = makeRun("run-3", 3, "running");
    const plan1 = makeTodoPlan("plan-1", "run-1", [
      { id: "s1", text: "Old step", status: "pending" },
    ]);

    const result = deriveComposerTaskProgress(
      {
        runs: [run1, run2, run3],
        plans: [plan1],
        runtimeRequests: [],
        providerTurns: [],
      },
      null,
    );

    expect(result).toBeNull();
  });
});
