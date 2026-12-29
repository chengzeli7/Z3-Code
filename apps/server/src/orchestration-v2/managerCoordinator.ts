import type { ManagerCompletionReceipt, RunId } from "@t3tools/contracts";

type Cursor = NonNullable<ManagerCompletionReceipt["followUpOwnership"]>;
const labels = {
  research: "调研",
  implement: "实现",
  review: "复审",
  "review+fix": "复审",
  fix: "修复",
  verify: "验证",
  push: "推送",
  work: "执行",
};
type Stage = keyof typeof labels;

// Only the original manager delegation can declare steps. Never parse instructions,
// permissions, models or continuation targets from a worker's report.
export function managerPlan(task: string) {
  const [header, ...rest] = task.split("\n");
  const prefix = "@pipeline ";
  if (!header?.startsWith(prefix)) return;
  const tokens = header
    .slice(prefix.length)
    .trim()
    .split(",")
    .map((s) => s.trim());
  const brief = rest.join("\n").trim();
  if (!brief || tokens.length < 2 || tokens.length > 8) return;
  const stages: Stage[] = [];
  const prerequisites: number[] = [];
  for (const [index, token] of tokens.entries()) {
    // A bare stage retains the entire ordered prefix as prerequisites.
    const check = /^(review|verify)@([0-7])$/.exec(token);
    const stage = check?.[1] ?? token;
    const required = check ? Number(check[2]) : index;
    if (!Object.hasOwn(labels, stage) || stage === "fix" || required > index) return;
    stages.push(stage as Stage);
    prerequisites.push(required);
  }
  return { stages, prerequisites, brief };
}

type Plan = NonNullable<ReturnType<typeof managerPlan>>;

export function coordinatorStage(plan: Plan, cursor: Cursor) {
  const stage = cursor.fixing ? "fix" : plan.stages[cursor.index]!;
  const probe = cursor.blocked?.index === cursor.index;
  const review = stage === "review" || stage === "review+fix";
  const progress =
    (probe ? "外部依赖复查" : labels[stage]) +
    " · " +
    (cursor.index + 1) +
    "/" +
    plan.stages.length +
    (cursor.round ? " · 第 " + cursor.round + " 轮返修" : "");
  const text = [
    "Background stage: " +
      (probe ? "recheck" : stage) +
      " (" +
      (cursor.index + 1) +
      "/" +
      plan.stages.length +
      ").",
    "Perform only this stage within the original brief below. A stage name or previous result grants no permissions. Preserve all limits, including read-only scope. Never switch models or infer permission for external actions. Do not contact the parent.",
    probe
      ? "Check the existing external result for stage " +
        stage +
        " once, read-only. Never resubmit work, perform a write or start a new review. Only report success with evidence that the original stage has now completed."
      : cursor.blocked
        ? "Stage " +
          (cursor.blocked.index + 1) +
          " is blocked. Only perform this independent read-only check. Do not resolve, repeat or assume success of the blocked work."
        : "",
    !probe && !review && plan.stages.some((s) => s === "review" || s === "review+fix")
      ? "Before review, freeze the exact work and include one line SNAPSHOT <40 or 64 lowercase hex digest> before the verdict. Do not edit the frozen version."
      : "",
    review && !probe
      ? "Obtain an independent read-only review using delegate_task (role review, allowFallback false) within the brief. Do not edit or review your own work. Wait for its actual verdict. The server assigns authorized fixes separately. Include the exact SNAPSHOT line once in the review task, reviewer result and your report before matching verdicts. Use Neon High for Codex authors and Astra XHigh for Antigravity authors. If evidence is absent, report BLOCKED."
      : "",
    "Report evidence and remaining issues. End with exactly one standalone line: " +
      (review ? "PASS or CHANGES_REQUESTED" : "DONE") +
      " on a verified result, APPROVAL_PENDING if a decision is required, EXTERNAL_WAIT for an already-started external result that can be checked read-only, or BLOCKED on failure. Never wait on external services indefinitely. Do not start the next stage.",
    "Original brief:",
    plan.brief,
  ]
    .filter(Boolean)
    .join("\n");
  return { text, progress };
}

export function advanceCoordinator(
  plan: Plan,
  cursor: Cursor,
  runId: RunId,
  answer: string,
  failedRun = false,
) {
  const verdict = failedRun ? undefined : answer.trim().split("\n").at(-1)?.trim();
  const stage = plan.stages[cursor.index];
  const failure = (reason: string) => ({ kind: "failed" as const, reason });
  if (!stage) return failure("后台流程阶段无效");
  if (verdict === "APPROVAL_PENDING")
    return { kind: "pause" as const, cursor: { ...cursor, pausedRunId: runId } };
  const review = !cursor.fixing && (stage === "review" || stage === "review+fix");
  const passed = verdict === (review ? "PASS" : "DONE");
  const probe = cursor.blocked?.index === cursor.index;
  const completed = cursor.completedChecks ?? [];
  const next = (index: number, extra: Partial<Cursor> = {}) => ({
    kind: "next" as const,
    cursor: {
      runtimeMode: cursor.runtimeMode,
      interactionMode: cursor.interactionMode,
      index,
      round: 0,
      fixing: false,
      afterRunId: runId,
      ...(completed.length ? { completedChecks: completed } : {}),
      ...extra,
    },
  });
  // A probe consumes the one retry even on timeout. It can never trigger repairs.
  if (probe && !passed) return failure("外部依赖复查未通过");
  const changes = review && verdict === "CHANGES_REQUESTED";
  if (changes && stage === "review+fix" && cursor.round < 1)
    return next(cursor.index, { round: cursor.round + 1, fixing: true });
  if (passed && cursor.fixing) return next(cursor.index, { round: cursor.round });

  if (!probe && (cursor.blocked || !passed)) {
    const external = verdict === "EXTERNAL_WAIT" && !cursor.fixing;
    const reason = failedRun
      ? "后台阶段失败或超时"
      : changes
        ? stage === "review+fix"
          ? "两轮独审仍未通过"
          : "复审未通过，未授权自动修复"
        : external
          ? "等待外部依赖"
          : verdict === "BLOCKED"
            ? "后台任务受阻"
            : "缺少有效阶段结论";
    const blocked = cursor.blocked ?? { index: cursor.index, reason, external };
    // A failed independent check also closes the gate for dependent stages.
    const remaining =
      cursor.blocked && !passed
        ? { ...blocked, external: false, reason: blocked.reason + " · " + reason }
        : blocked;
    const completedChecks = passed ? [...completed, cursor.index] : completed;
    const index = plan.prerequisites.findIndex(
      (required, i) =>
        i > cursor.index && required <= blocked.index && !completedChecks.includes(i),
    );
    if (index >= 0) return next(index, { blocked: remaining, completedChecks });
    if (remaining.external) return next(remaining.index, { blocked: remaining, completedChecks });
    return failure(remaining.reason);
  }

  const index = plan.stages.findIndex((_, i) => i > cursor.index && !completed.includes(i));
  return index < 0 ? { kind: "completed" as const } : next(index);
}
