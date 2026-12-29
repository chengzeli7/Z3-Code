import type { ManagerCompletionReceipt, ThreadId, ProjectId } from "@t3tools/contracts";

// An explicit send is a subscription to one run. Only a launch establishes ownership.
export function matchesLaunchOwner(
  receipt: ManagerCompletionReceipt | undefined,
  parent: { id: ThreadId; projectId: ProjectId },
  child: { id: ThreadId; projectId: ProjectId },
) {
  return (
    receipt?.source === "launch" &&
    receipt.noticeSend === undefined &&
    receipt.launchNoticeLink !== undefined &&
    receipt.environmentId === undefined &&
    receipt.requestedRunId !== undefined &&
    receipt.parentThreadId === parent.id &&
    receipt.parentProjectId === parent.projectId &&
    receipt.childThreadId === child.id &&
    receipt.childProjectId === child.projectId
  );
}
