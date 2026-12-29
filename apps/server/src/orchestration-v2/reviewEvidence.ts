import type { OrchestrationV2Subagent, RunId, ThreadId } from "@t3tools/contracts";

export function snapshotOf(text: string) {
  const matches = [...text.matchAll(/^SNAPSHOT ([a-f0-9]{40}|[a-f0-9]{64})\r?$/gm)];
  return matches.length === 1 ? matches[0]?.[1] : undefined;
}

// The coordinator cannot supply a review by quoting a verdict. Match an app-owned
// result committed by the orchestrator, from this review turn and a separate child.
export function independentReview(
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
  author: Pick<OrchestrationV2Subagent, "driver" | "childThreadId">,
  parent: ThreadId,
  run: RunId,
  snapshot: string | undefined,
  report: string,
) {
  if (!snapshot || snapshotOf(report) !== snapshot) return false;
  const verdict = report.trim().split("\n").at(-1)?.trim();
  if (verdict !== "PASS" && verdict !== "CHANGES_REQUESTED") return false;
  const matches = tasks.filter(
    (t) =>
      t.threadId === parent &&
      t.runId === run &&
      t.origin === "app_owned" &&
      t.status === "completed" &&
      !t.cancelledRunId &&
      t.completionDelivery?.state !== "disposed" &&
      t.prompt.startsWith("Act as the review sub-agent for this task.\n"),
  );
  if (matches.length !== 1) return false;
  const task = matches[0]!;
  if (
    !task.childThreadId ||
    task.childThreadId === parent ||
    task.childThreadId === author.childThreadId ||
    task.remoteChild ||
    !task.completedAt ||
    !task.result ||
    snapshotOf(task.prompt) !== snapshot ||
    snapshotOf(task.result) !== snapshot ||
    task.result.trim().split("\n").at(-1)?.trim() !== verdict
  )
    return false;
  const selected = task.modelSelection;
  const actual = task.executedModel ?? task.model;
  if (
    !selected ||
    selected.instanceId !== task.providerInstanceId ||
    (actual !== selected.model &&
      !(selected.model === "gemini-4-neon" && actual === "gemini-4-neon-high"))
  )
    return false;
  if (author.driver === "codex") {
    return (
      task.driver === "antigravity" &&
      selected.instanceId === "antigravity" &&
      selected.model === "gemini-4-neon" &&
      selected.options?.some((o) => o.id === "thought_level" && o.value === "high") === true
    );
  }
  return (
    author.driver === "antigravity" &&
    task.driver === "codex" &&
    selected.instanceId === "codex" &&
    selected.model === "gpt-6.3-astra" &&
    selected.options?.some((o) => o.id === "reasoningEffort" && o.value === "xhigh") === true
  );
}
