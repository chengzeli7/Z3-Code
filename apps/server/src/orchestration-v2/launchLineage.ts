import {
  canonicalJsonDigest,
  type EnvironmentId,
  type ManagerCompletionReceipt,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";

export function launchNoticeKey(
  parent: ThreadId,
  environment: EnvironmentId | undefined,
  child: ThreadId,
  result: RunId,
) {
  return [parent, environment ?? "", child, result].map(encodeURIComponent).join(":");
}

export function launchReceiptsFor(
  parent: { threadId: ThreadId; projectId: ProjectId },
  items: readonly OrchestrationV2TurnItem[],
) {
  return items.flatMap((item) => {
    const receipt = item.type === "system_notice" ? item.managerCompletionReceipt : undefined;
    if (
      !receipt ||
      receipt.source !== "launch" ||
      item.threadId !== parent.threadId ||
      receipt.parentThreadId !== parent.threadId ||
      receipt.parentProjectId !== parent.projectId ||
      !item.runId ||
      receipt.parentRunId !== item.runId ||
      !receipt.childThreadId ||
      !receipt.requestedRunId ||
      receipt.key !==
        canonicalJsonDigest([
          receipt.environmentId ?? null,
          receipt.childThreadId,
          receipt.requestedRunId,
        ])
    )
      return [];
    return [receipt];
  });
}

// The queue stamp keeps batches separate. Verify the full receipt even
// when stamped, and accept legacy notices that predate the stamp.
export function wakeParent(
  message: OrchestrationV2ConversationMessage | undefined,
  launches: readonly ManagerCompletionReceipt[],
) {
  if (!message || message.creationSource !== "server" || message.createdBy !== "agent") return;
  if (!message.id.startsWith("message:launch-notice:"))
    return message.delegatedCompletion?.parentRunId ?? message.notification?.sourceRunId;
  if (message.notification?.source.kind !== "system") return;
  return (
    launches.find(
      (r) =>
        r.childThreadId &&
        r.resultRunId &&
        r.parentThreadId === message.threadId &&
        (message.notification?.sourceRunId === undefined ||
          message.notification.sourceRunId === r.parentRunId) &&
        r.status === message.notification?.outcome &&
        message.id ===
          "message:launch-notice:" +
            launchNoticeKey(r.parentThreadId, r.environmentId, r.childThreadId, r.resultRunId),
    )?.parentRunId ?? undefined
  );
}
