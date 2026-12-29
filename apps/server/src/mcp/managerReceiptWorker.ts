import {
  type EnvironmentId,
  type ThreadId,
  isOrchestrationV2WorkActive,
  type OrchestratorMcpFailure,
  type ManagerCompletionReceipt as Receipt,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { runOutcome } from "../orchestration-v2/RestartBackgroundNote.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { receiptStatus } from "../orchestration-v2/managerReceipts.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { dispatchCompletionNotice } from "./completionNotice.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

const missingRemoteTarget = (error: OrchestratorMcpFailure) =>
  error.code === "thread_not_found" || error.code === "run_not_found";

// Only store sequence numbers. Rebuild from durable pending items on boot or after a missed event.
type ReceiptChecks = Map<
  ThreadId,
  {
    sequences: Map<ThreadId, number>;
    due: number;
    failures: number;
    keepAwake: boolean;
  }
>;
export const reconcileManagerReceipts = Effect.fn("ManagerReceipts.reconcile")(function* (
  here: EnvironmentId,
  checks?: ReceiptChecks,
) {
  const threads = yield* ThreadManagementService;
  const receipts = threads.managerReceipts;
  if (!receipts) return;
  const projections = yield* ProjectionStoreV2;
  const peer = yield* Effect.serviceOption(PeerForwarding);
  const reconcile = Effect.fn("ManagerReceipts.check")(function* (
    item: OrchestrationV2TurnItem,
    track: (
      id: ThreadId,
    ) => Effect.Effect<void, Effect.Error<ReturnType<typeof threads.getThreadEventSequence>>>,
    poll: { remote: boolean; keepAwake: boolean },
    retry: () => void,
  ) {
    const receipt =
      item.type === "system_notice" || item.type === "subagent"
        ? item.managerCompletionReceipt
        : undefined;
    if (!receipt || receipt.parentThreadId !== item.threadId || !receipt.childThreadId) return;
    if (!receipts.enabled) {
      if (receipt.source !== "launch" || receipt.launchNoticeLink === undefined) return;
      poll.keepAwake = true;
      yield* receipts.wakePending.open;
    }
    const { childThreadId: threadId, requestedRunId: runId, environmentId } = receipt;
    const progress = (requestId: string | undefined, title: string) => {
      const status = requestId ? "approval_pending" : "running";
      if (receipt.status === status && receipt.requestId === requestId) return Effect.void;
      return receipts.publish(
        { ...receipt, status, requestId },
        requestId ? "等待审批或答复 · " + title + " · " + threadId + " · " + requestId : title,
        item.id,
      );
    };
    const finish = Effect.fnUntraced(function* (
      status: string,
      resultRunId: Receipt["resultRunId"],
      text: string,
      startedAt?: number,
    ) {
      const outcome = receiptStatus(status);
      if (!resultRunId || outcome === "updated") return;
      // Keep the watch pending until the queue accepts the wake. If the process
      // stops between these writes the same command is safe to replay.
      const ledgerBatch =
        receipt.source === "background" &&
        receipt.internalDelivery?.origin === "ledger" &&
        /^ledger:[a-f0-9]{64}$/.test(receipt.key) &&
        receipt.environmentId === undefined &&
        receipt.childProjectId === receipt.parentProjectId;
      const link = ledgerBatch
        ? threadId
        : receipt.source === "launch"
          ? receipt.launchNoticeLink
          : undefined;
      if (
        link !== undefined &&
        startedAt !== undefined &&
        runId &&
        (outcome === "completed" || outcome === "failed")
      ) {
        const parent = yield* threads.getThreadShell(item.threadId);
        if (
          parent &&
          parent.projectId === receipt.parentProjectId &&
          (yield* receipts.owns(parent, true))
        ) {
          yield* dispatchCompletionNotice({
            target: {
              kind: receipt.noticeSend ? "send" : "launch",
              threadId,
              link,
              ...(receipt.noticeSend && { sentAt: receipt.noticeSend.sentAt }),
            },
            callerId: item.threadId,
            parentRunId: receipt.parentRunId,
            runId,
            environmentId,
            finalRunId: resultRunId,
            status: outcome,
            startedAt,
            durable: true,
          });
        }
      }
      const completed = { ...receipt, status: outcome, resultRunId, requestId: undefined };
      // Archive first so the pending receipt can recover a crash between the two commits.
      if (
        outcome === "completed" &&
        receipt.internalDelivery?.origin === "ledger" &&
        threads.archiveLedgerBatch
      ) {
        const requestId = yield* threads
          .archiveLedgerBatch(completed)
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Ledger batch archive failed", { threadId, cause }),
            ),
          );
        if (requestId) return yield* progress(requestId, text);
      }
      yield* receipts.publish(completed, text + " · " + threadId, item.id);
    });
    if (environmentId !== undefined) {
      poll.remote = true;
      if (Option.isNone(peer)) return;
      const parent = yield* threads.getThreadShell(item.threadId);
      if (!parent) return;
      const scope: McpInvocationScope = {
        environmentId: here,
        thread: {
          threadId: item.threadId,
          providerSessionId: "manager-receipt:" + threadId,
          providerInstanceId: parent.providerInstanceId,
        },
        requestNamespace: "manager-receipt:" + item.threadId,
        capabilities: new Set(["orchestration"]),
        issuedAt: 0,
        client: undefined,
      };
      const remote = yield* peer.value
        .readThread(scope, environmentId, {
          threadId,
          limit: 1,
          runLimit: 0,
        })
        .pipe(Effect.catchIf(missingRemoteTarget, () => Effect.succeed(null)));
      // The remote delegation follower owns its terminal task and node transaction.
      if (!remote)
        return receipt.source === "delegate"
          ? undefined
          : yield* finish("cancelled", runId, "远端任务已删除");
      if (remote.thread.pendingRequestCount > 0)
        return yield* progress(
          remote.thread.pendingQuestionRequestIds?.[0] ?? "pending",
          remote.thread.title,
        );
      if (receipt.source === "delegate" || !runId)
        return yield* progress(undefined, remote.thread.title);
      const waited = yield* peer.value
        .waitForThread(scope, environmentId, {
          threadId,
          runId,
          timeoutMs: 100,
          untilDelegatedWorkSettled: true,
        })
        .pipe(Effect.catchIf(missingRemoteTarget, () => Effect.succeed(null)));
      if (!waited) return yield* finish("cancelled", runId, "远端任务已删除");
      if (waited.timedOut) return yield* progress(undefined, remote.thread.title);
      return yield* finish(
        waited.resultRun?.status ?? waited.status,
        waited.resultRun?.runId ?? waited.runId ?? undefined,
        remote.thread.title,
        remote.thread.archived || remote.thread.settled
          ? undefined
          : waited.startedAt
            ? DateTime.toEpochMillis(DateTime.makeUnsafe(waited.startedAt))
            : 0,
      );
    }
    yield* track(threadId);
    const child = yield* threads.getThreadShell(threadId);
    if (!child) return retry();
    if (child.deletedAt !== null) return yield* finish("cancelled", runId, "任务已删除");
    if (child.pendingRuntimeRequest)
      return yield* progress(child.pendingRuntimeRequest.id, child.title);
    // Independent reviewers run under the coordinator. Their approvals must remain
    // visible even while the coordinator is idle waiting for a nested completion.
    if (receipt.followUpOwnership && item.type === "subagent") {
      const { subagents } = yield* threads.getThreadRecords(threadId, ["subagents"], {
        omitSettledSubagents: true,
      });
      for (const task of subagents) {
        if (
          !task.childThreadId ||
          task.origin !== "app_owned" ||
          !isOrchestrationV2WorkActive(task.status)
        )
          continue;
        yield* track(task.childThreadId);
        const nested = yield* threads.getThreadShell(task.childThreadId);
        if (nested?.pendingRuntimeRequest)
          return yield* progress(
            nested.pendingRuntimeRequest.id,
            nested.title + " · " + task.childThreadId,
          );
      }
      // Pausing between stages is a workflow gate. Ledger questions have their own feed.
      // Repair legacy notices and withdraw resolved requests without advancing the coordinator.
      const paused = receipt.followUpOwnership.pausedRunId !== undefined;
      if (receipt.status === "approval_pending" || (paused && receipt.status !== "updated")) {
        const { subagents: parentTasks } = yield* threads.getThreadRecords(
          item.threadId,
          ["subagents"],
          {
            subagentIds: [item.subagentId],
          },
        );
        const detail = parentTasks[0]?.progress ?? child.title;
        return paused
          ? yield* receipts.publish(
              { ...receipt, status: "updated", requestId: undefined },
              detail,
              item.id,
            )
          : yield* progress(undefined, detail);
      }
      if (paused) return;
    }
    // Delegated terminal results are written atomically by the orchestrator.
    if (receipt.source === "delegate" || !runId || child.projectId !== receipt.childProjectId)
      return yield* progress(undefined, child.title);
    const waited = yield* threads.inspectDelegatedWorkSettlement({
      projectId: child.projectId,
      threadId,
      runId,
      launchReceipt: receipt,
    });
    const result = waited.resultRun ?? waited.run;
    if (waited.timedOut || !result) return yield* progress(undefined, child.title);
    const { messages, turnItems } = yield* threads.getThreadRecords(
      threadId,
      ["messages", "turnItems"],
      {
        turnItemRunIds: [result.id],
        turnItemTypes: ["assistant_message", "error"],
        messageRoles: ["assistant"],
        messageRunIds: [result.id],
      },
    );
    const answerItem = turnItems.at(-1);
    const text =
      answerItem?.type === "error"
        ? answerItem.failure.message
        : (messages.at(-1)?.text.trim() ??
          (answerItem?.type === "assistant_message" ? answerItem.text.trim() : undefined));
    const blocked =
      receipt.source === "launch" &&
      runOutcome(result) === "completed" &&
      text?.split("\n").at(-1)?.trim() === "BLOCKED";
    const summary = text ? child.title + " · " + text.slice(0, 360) : child.title;
    yield* finish(
      blocked ? "failed" : runOutcome(result),
      result.id,
      blocked ? "受阻 · " + summary : summary,
      child.archivedAt !== null || child.settledOverride === "settled" || child.settledAt !== null
        ? undefined
        : DateTime.toEpochMillis(
            waited.run?.startedAt ?? waited.run?.requestedAt ?? result.requestedAt,
          ),
    );
  });
  const parents = yield* projections.getRecoveryThreadIds("manager-receipts");
  const live = new Set(parents);
  if (checks) for (const id of checks.keys()) if (!live.has(id)) checks.delete(id);
  const now = yield* Clock.currentTimeMillis;
  for (const threadId of parents) {
    // A local child or nested reviewer can change while its parent stays idle.
    const last = checks?.get(threadId);
    if (last && now < last.due) {
      let dirty = false;
      for (const [id, sequence] of last.sequences) {
        if ((yield* threads.getThreadEventSequence(id)) !== sequence) {
          dirty = true;
          break;
        }
      }
      if (!dirty) {
        if (!receipts.enabled && last.keepAwake) yield* receipts.wakePending.open;
        continue;
      }
    }
    const sequences = new Map<ThreadId, number>();
    const track = Effect.fnUntraced(function* (id: ThreadId) {
      if (!checks || sequences.has(id)) return;
      const version = yield* threads.getThreadEventSequence(id);
      if (!sequences.has(id)) sequences.set(id, version);
    });
    yield* track(threadId);
    const poll = { remote: false, keepAwake: false };
    let failed = false;
    const retry = () => {
      failed = true;
    };
    const records = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["system_notice", "subagent"],
      turnItemStatuses: ["pending", "running", "waiting"],
    });
    yield* Effect.forEach(
      records.turnItems,
      (item) =>
        reconcile(item, track, poll, retry).pipe(
          Effect.timeout("8 seconds"),
          Effect.tapCause(() => Effect.sync(retry)),
          Effect.ignoreCause({ log: true }),
        ),
      { concurrency: 4, discard: true },
    );
    // Remote peers have no local sequence. Keep their independent polling cadence.
    const failures = failed ? Math.min(5, (last?.failures ?? 0) + 1) : 0;
    const delay = failed ? Math.min(60_000, 3000 * 2 ** failures) : poll.remote ? 0 : 60_000;
    checks?.set(threadId, { sequences, due: now + delay, failures, keepAwake: poll.keepAwake });
  }
});

export const startManagerReceipts = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const receipts = threads.managerReceipts;
  if (!receipts) return;
  const here = yield* (yield* ServerEnvironment).getEnvironmentId;
  const checks: ReceiptChecks = new Map();
  // Without Dot, scan once on boot, then sleep until an explicit watch is registered.
  yield* Effect.gen(function* () {
    if (!receipts.enabled) {
      yield* receipts.wakePending.await;
      yield* receipts.wakePending.close;
    }
    yield* reconcileManagerReceipts(here, checks).pipe(
      Effect.tapCause(() => receipts.wakePending.open),
    );
  }).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.andThen(Effect.sleep("3 seconds")),
    Effect.forever,
    Effect.forkScoped,
  );
});
