import {
  type ManagerCompletionReceipt as Receipt,
  type NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import { guaguaDotEnabled } from "../guaguaDot/enabled.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Option from "effect/Option";
import { EventSinkV2 } from "./EventSink.ts";
import { makeGuaguaManagerRoleResolver } from "./guaguaManagerRole.ts";
import { ProjectStoreV2 } from "./ProjectStore.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ThreadCommandExecutor } from "./ThreadCommandExecutor.ts";

type Parent = Pick<
  OrchestrationV2AppThread,
  "id" | "projectId" | "pinnedAt" | "archivedAt" | "deletedAt" | "lineage" | "delegatedFrom"
>;
export function receiptStatus(status: string): Receipt["status"] {
  switch (status) {
    case "interrupted":
    case "rolled_back":
    case "cancelled":
      return "cancelled";
    case "completed":
    case "failed":
      return status;
    default:
      return "updated";
  }
}

// Leave blocking waits to the delivery planner: they can time out or lose their parent turn.
export function isManagerDelegateWake(task: OrchestrationV2Subagent): boolean {
  return (
    task.managerCompletionReceipt?.source === "delegate" &&
    task.managerCompletionReceipt.followUpOwnership === undefined &&
    (task.status === "completed" || task.status === "failed")
  );
}

// Terminal delegates cannot resume a paused stage or own a runtime request.
export function closeManagerRequest(receipt: Receipt): Receipt {
  const cursor = receipt.followUpOwnership;
  return {
    ...receipt,
    requestId: undefined,
    ...(cursor?.pausedRunId ? { followUpOwnership: { ...cursor, pausedRunId: undefined } } : {}),
  };
}

// Commit the result with the task and its existing timeline item. Never infer a parent outcome.
export function finishManagerTask(
  parent: Parent,
  task: OrchestrationV2Subagent,
  resultRunId?: RunId,
): OrchestrationV2Subagent | undefined {
  const receipt = task.managerCompletionReceipt;
  if (
    !receipt ||
    receipt.source !== "delegate" ||
    receipt.key !== task.id ||
    task.origin !== "app_owned" ||
    receipt.parentThreadId !== parent.id ||
    task.threadId !== parent.id ||
    receipt.parentProjectId !== parent.projectId ||
    receipt.parentRunId !== task.runId ||
    receipt.childThreadId !== (task.childThreadId ?? task.remoteChild?.threadId) ||
    receipt.environmentId !== task.remoteChild?.environmentId
  )
    return;
  const status = receiptStatus(task.status);
  if (status === "updated") return;
  return {
    ...task,
    managerCompletionReceipt: {
      ...closeManagerRequest(receipt),
      status: status === "completed" && !task.result?.trim() ? "updated" : status,
      resultRunId: resultRunId ?? task.remoteChild?.runId ?? receipt.resultRunId,
    },
  };
}

const receiptItemId = (receipt: Pick<Receipt, "source" | "parentThreadId" | "key">) =>
  TurnItemId.make(
    "manager-receipt:" + JSON.stringify([receipt.parentThreadId, receipt.source, receipt.key]),
  );
const labels = {
  running: "进行中",
  approval_pending: "等待审批或答复",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  updated: "有更新",
};
export const makeManagerReceipts = Effect.gen(function* () {
  const enabled = yield* guaguaDotEnabled;
  const projects = yield* ProjectStoreV2;
  const projections = yield* ProjectionStoreV2;
  const roles = yield* makeGuaguaManagerRoleResolver;
  const locks = yield* ThreadCommandExecutor;
  const sink = yield* EventSinkV2;
  const ids = yield* IdAllocatorV2;
  // Explicit watches must survive a restart that changes the bridge flag.
  const wakePending = yield* Latch.make(true);
  const owns = Effect.fn("ManagerReceipts.owns")(function* (parent: Parent, explicitWake = false) {
    if (
      (!enabled && !explicitWake) ||
      parent.pinnedAt == null ||
      parent.archivedAt != null ||
      parent.deletedAt != null
    )
      return false;
    const project = Option.getOrUndefined(yield* projects.get(parent.projectId));
    if (
      !project ||
      project.archivedAt != null ||
      !project.workspaceRoot?.replace(/\/+$/, "").endsWith("/.z3-code-dot")
    )
      return false;
    const identity = yield* roles.resolveManagerIdentity({ thread: parent, project });
    return identity?.threadId === parent.id && identity.projectId === parent.projectId;
  });
  // A manager-bound schedule runs in an isolated thread. Verify its exact fire
  // receipt, not just the project or the schedule id (which can be rebound).
  const scheduledOwner = Effect.fn("ManagerReceipts.scheduledOwner")(function* (
    caller: Pick<OrchestrationV2AppThread, "id" | "projectId" | "originScheduledTaskId">,
  ) {
    if (!enabled || !caller.originScheduledTaskId) return;
    const project = Option.getOrUndefined(yield* projects.get(caller.projectId));
    const identity = yield* roles.resolveManagerIdentity({ project });
    if (!identity?.threadId) return;
    const parent = yield* projections.getThreadShell(ThreadId.make(identity.threadId));
    if (!parent || parent.projectId !== caller.projectId || !(yield* owns(parent))) return;
    const {
      messages: [first],
    } = yield* projections.getThreadRecords(caller.id, ["messages"], {
      messageRoles: ["user"],
      earliestMessageLimit: 1,
    });
    const prefix = "scheduled-task-message:";
    if (first?.scheduledTaskId !== caller.originScheduledTaskId || !first.id.startsWith(prefix))
      return;
    const item = yield* projections.getTurnItem({
      threadId: parent.id,
      itemId: receiptItemId({
        parentThreadId: parent.id,
        source: "scheduled",
        key: first.id.slice(prefix.length),
      }),
    });
    const receipt = item?.type === "system_notice" ? item.managerCompletionReceipt : undefined;
    if (
      receipt?.source === "scheduled" &&
      receipt.parentThreadId === parent.id &&
      receipt.parentProjectId === parent.projectId &&
      receipt.childThreadId === caller.id &&
      receipt.requestedRunId === first.runId
    )
      return parent;
  });
  const registered = Effect.fn("ManagerReceipts.registered")(function* (
    threadId: ThreadId,
    key: string,
    source: "launch" | "background" = "launch",
  ) {
    const itemId = receiptItemId({ parentThreadId: threadId, key, source });
    const item = yield* projections.getTurnItem({ threadId, itemId });
    return (
      item?.type === "system_notice" &&
      item.managerCompletionReceipt?.parentThreadId === threadId &&
      item.managerCompletionReceipt.source === source &&
      item.managerCompletionReceipt.key === key
    );
  });
  const delegate = Effect.fn("ManagerReceipts.delegate")(function* (
    parent: Parent,
    runId: RunId,
    key: NodeId,
    childThreadId: ThreadId,
    remote?: OrchestrationV2RemoteTaskChild,
  ) {
    const managerCompletionReceipt: Receipt | undefined = (yield* owns(parent))
      ? {
          source: "delegate",
          key,
          parentThreadId: parent.id,
          parentProjectId: parent.projectId,
          parentRunId: runId,
          childThreadId,
          environmentId: remote?.environmentId,
          requestedRunId: remote?.runId,
          status: "running",
        }
      : undefined;
    return managerCompletionReceipt ? { managerCompletionReceipt } : {};
  });
  // All waits and peer calls happen outside this short read/compare/append section.
  const publish = Effect.fn("ManagerReceipts.publish")(function* (
    receipt: Receipt,
    detail: string,
    existingItemId?: TurnItemId,
  ) {
    if (!enabled && (receipt.source !== "launch" || receipt.launchNoticeLink === undefined)) return;
    const itemId = existingItemId ?? receiptItemId(receipt);
    const threadId = receipt.parentThreadId;
    yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        const parent = yield* projections.findThread(threadId);
        if (!parent || parent.deletedAt !== null || parent.projectId !== receipt.parentProjectId)
          return;
        const item = yield* projections.getTurnItem({ threadId, itemId });
        const old =
          item?.type === "system_notice" || item?.type === "subagent"
            ? item.managerCompletionReceipt
            : undefined;
        // Serialize upgrades with reconciliation. A stale worker must re-read the
        // new delivery preference before it can close the pending item.
        // A transport alarm has no child. Only recovery of that very batch can close it.
        const recovered =
          old?.status === "failed" &&
          old.source === "background" &&
          old.internalDelivery?.origin === "ledger" &&
          old.childThreadId === undefined &&
          old.key.startsWith("ledger-failure:") &&
          receipt.status === "completed" &&
          receipt.internalDelivery?.origin === "ledger";
        const registration = existingItemId === undefined && receipt.source === "launch";
        const upgrade =
          registration &&
          receipt.noticeSend !== undefined &&
          old?.noticeSend?.messageId !== receipt.noticeSend.messageId &&
          (old?.noticeSend?.sentAt ?? 0) <= receipt.noticeSend.sentAt;
        // The worker can finish a silent run while the explicit steer is in transit.
        // Only a previously silent result can be reopened for delivery.
        const reopen =
          upgrade &&
          old?.launchNoticeLink === undefined &&
          (old?.status === "completed" || old?.status === "failed");
        // A dormant coordinator is still subscribed to real requests. Never reopen a final item.
        const dormant =
          item?.type === "subagent" &&
          item.status === "waiting" &&
          old?.status === "updated" &&
          old.followUpOwnership?.pausedRunId !== undefined;
        if (
          item &&
          (!old ||
            old.key !== receipt.key ||
            old.parentThreadId !== threadId ||
            old.source !== receipt.source ||
            old.followUpOwnership?.afterRunId !== receipt.followUpOwnership?.afterRunId ||
            old.followUpOwnership?.pausedRunId !== receipt.followUpOwnership?.pausedRunId ||
            old.childThreadId !== receipt.childThreadId ||
            old.requestedRunId !== receipt.requestedRunId ||
            old.environmentId !== receipt.environmentId ||
            (!recovered &&
              !reopen &&
              !dormant &&
              old.status !== "running" &&
              old.status !== "approval_pending") ||
            (!upgrade &&
              (registration ||
                old.noticeSend?.messageId !== receipt.noticeSend?.messageId ||
                (old.status === receipt.status && old.requestId === receipt.requestId))))
        )
          return;
        if (!item && receipt.source === "delegate") return;
        const now = yield* DateTime.now;
        const runId = old ? old.parentRunId : receipt.parentRunId;
        const managerCompletionReceipt =
          old && upgrade && !reopen
            ? { ...old, launchNoticeLink: receipt.launchNoticeLink, noticeSend: receipt.noticeSend }
            : { ...receipt, parentRunId: runId };
        const waiting = receipt.status === "approval_pending";
        const active = waiting || receipt.status === "running";
        const payload: OrchestrationV2TurnItem =
          item?.type === "system_notice" && upgrade && !reopen
            ? { ...item, managerCompletionReceipt, updatedAt: now }
            : item?.type === "subagent"
              ? {
                  ...item,
                  managerCompletionReceipt,
                  updatedAt: now,
                  progress: waiting || receipt.followUpOwnership ? detail : undefined,
                }
              : {
                  id: itemId,
                  threadId,
                  runId,
                  nodeId: null,
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: item?.ordinal ?? 0,
                  status: waiting
                    ? "waiting"
                    : receipt.status === "updated"
                      ? "completed"
                      : receipt.status,
                  startedAt: item?.startedAt ?? now,
                  updatedAt: now,
                  completedAt: active ? null : now,
                  type: "system_notice",
                  title: "后台任务",
                  level: waiting || receipt.status === "failed" ? "warning" : "info",
                  message: "[" + labels[receipt.status] + "] " + detail,
                  managerCompletionReceipt,
                };
        yield* sink.write({
          events: [
            {
              id: yield* ids.allocate.event({ threadId }),
              threadId,
              type: "turn-item.updated",
              ...(runId === null ? {} : { runId }),
              occurredAt: now,
              payload,
            },
          ],
        });
        if (!enabled && active) yield* wakePending.open;
      }),
    );
  });
  const question = Effect.fn("ManagerReceipts.question")(function* (
    task: OrchestrationV2Subagent,
    requestId: string,
    detail: string,
  ) {
    const receipt = task.managerCompletionReceipt;
    if (!enabled || !receipt) return false;
    const { turnItems } = yield* projections.getThreadRecords(task.threadId, ["turnItems"], {
      turnItemTypes: ["subagent"],
      turnItemNodeIds: [task.id],
    });
    const item = turnItems.find((i) => i.type === "subagent" && i.subagentId === task.id);
    if (!item) return false;
    yield* publish({ ...receipt, status: "approval_pending", requestId }, detail, item.id);
    return true;
  });
  return { enabled, wakePending, owns, scheduledOwner, delegate, publish, question, registered };
});
export type ManagerReceipts = Effect.Success<typeof makeManagerReceipts>;
