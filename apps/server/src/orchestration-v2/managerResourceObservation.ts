import type { ManagerBackgroundResourceClass, OrchestrationV2Subagent } from "@t3tools/contracts";

/** A conservative observation of active local delegates in one manager thread, not a host lease. */
export function observeManagerResources(
  requested: ManagerBackgroundResourceClass,
  tasks: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "origin" | "status" | "managerCompletionReceipt">
  >,
) {
  let heavy = 0;
  let light = 0;
  let unclassified = 0;
  for (const task of tasks) {
    if (
      task.origin !== "app_owned" ||
      (task.status !== "pending" && task.status !== "running") ||
      task.managerCompletionReceipt === undefined ||
      task.managerCompletionReceipt.source !== "delegate" ||
      task.managerCompletionReceipt.status !== "running" ||
      task.managerCompletionReceipt.environmentId !== undefined
    )
      continue;
    switch (task.managerCompletionReceipt.resourceClass) {
      case "heavy":
        heavy++;
        break;
      case "light":
        light++;
        break;
      default:
        unclassified++;
    }
  }
  return {
    heavy,
    light,
    unclassified,
    decision: (requested === "heavy" ? heavy >= 1 : light >= 15)
      ? ("would_wait" as const)
      : unclassified > 0
        ? ("unknown" as const)
        : ("within_limit" as const),
  };
}
