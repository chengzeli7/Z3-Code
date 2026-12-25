import { CommandId, MessageId, ProjectId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { guaguaDotEnabled, workRequestsEnabled } from "./enabled.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { makeGuaguaManagerRoleResolver } from "../orchestration-v2/guaguaManagerRole.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import {
  type Delivery,
  type Execution,
  type WorkBinding,
  isShortCommit,
  workMessage,
} from "./workDelegation.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { type Handoff, type Notice, startBridge } from "./bridge.ts";

export const makeNotices = Effect.fn("GuaguaDot.makeNotices")(function* (root: string) {
  const roles = yield* makeGuaguaManagerRoleResolver;
  const projects = yield* ProjectStoreV2;
  const projections = yield* ProjectionStoreV2;
  const sink = yield* EventSinkV2;
  const ids = yield* IdAllocatorV2;
  const manager = Effect.gen(function* () {
    const project = yield* projects.findActiveByWorkspaceRoot(root);
    if (Option.isNone(project) || project.value.archivedAt !== null) return null;
    const identity = yield* roles.resolveManagerIdentity({
      project: project.value,
      findThread: projections.findThread,
    });
    if (!identity?.threadId) return null;
    return yield* projections.getThreadShell(ThreadId.make(identity.threadId));
  });

  // Timeline-only events. Never enqueue a user message, run, wake or provider operation.
  const publish = Effect.fn("GuaguaDot.publish")(function* (notice: Notice) {
    const target = yield* manager;
    if (!target) return yield* Effect.fail("manager_unavailable");
    const threadId = target.id;
    const runId = target.latestRunId;
    const accepted = notice.status === "accepted";
    const itemId = TurnItemId.make(`dot:${notice.taskId}:${accepted ? "receipt" : "result"}`);
    if (yield* projections.getTurnItem({ threadId, itemId })) return;
    const now = yield* DateTime.now;
    const message = `Dot · ${notice.projectScope} · ${notice.taskId.slice(0, 8)} · ${accepted ? "已接单" : notice.status} · ${notice.summary ?? notice.goal}`;
    yield* sink.write({
      events: [
        {
          id: yield* ids.allocate.event({ threadId }),
          type: "turn-item.updated",
          threadId,
          ...(runId === null ? {} : { runId }),
          occurredAt: now,
          payload: {
            id: itemId,
            threadId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 0,
            status: "completed",
            title: "Dot",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "system_notice",
            level: "info",
            message,
          },
        },
      ],
    });
  });
  // Freeze the destination before acceptance. Unlike a dispatch status notice, a
  // handoff must never follow a later change to main_thread.json.
  const resolveHandoffTarget = manager.pipe(
    Effect.map((target) =>
      target === null
        ? null
        : {
            threadId: target.id,
            projectId: target.projectId,
            runId: target.latestRunId,
          },
    ),
  );
  const publishHandoff = Effect.fn("GuaguaDot.publishHandoff")(function* (handoff: Handoff) {
    const threadId = ThreadId.make(handoff.target.threadId);
    const itemId = TurnItemId.make(`dot:handoff:${handoff.handoffId}`);
    if (yield* projections.getTurnItem({ threadId, itemId })) return "delivered" as const;
    const project = yield* projects.findActiveByWorkspaceRoot(root);
    const target = yield* projections.findThread(threadId);
    if (
      Option.isNone(project) ||
      project.value.archivedAt !== null ||
      project.value.projectId !== handoff.target.projectId ||
      target === null ||
      target.projectId !== handoff.target.projectId ||
      target.deletedAt !== null ||
      target.archivedAt !== null
    )
      return "blocked" as const;
    const runId = handoff.target.runId === null ? null : RunId.make(handoff.target.runId);
    const now = yield* DateTime.now;
    const label = { plan: "计划", suggestion: "建议", todo: "待办提议" }[handoff.kind];
    yield* sink.write({
      events: [
        {
          id: yield* ids.allocate.event({ threadId }),
          type: "turn-item.updated",
          threadId,
          ...(runId === null ? {} : { runId }),
          occurredAt: now,
          payload: {
            id: itemId,
            threadId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 0,
            status: "completed",
            title: "Dot 转交（仅供参考）",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "system_notice",
            level: "info",
            message: `Dot 转交 · ${label}（仅供参考，未授权执行或创建待办）\n${handoff.text}`,
          },
        },
      ],
    });
    return "delivered" as const;
  });
  return { manager, publish, resolveHandoffTarget, publishHandoff };
});

class InboxStartError extends Schema.TaggedError<InboxStartError>()("GuaguaDotInboxStartError", {
  cause: Schema.Defect(),
}) {}

export const openInbox = Effect.fn("GuaguaDot.openInbox")(function* (
  root: string,
  stateDir: string,
  uid: number,
) {
  const { manager, publish, resolveHandoffTarget, publishHandoff } = yield* makeNotices(root);
  const enabled = yield* workRequestsEnabled;
  const threads = yield* ThreadManagementService;
  const projections = yield* ProjectionStoreV2;
  const deliver = Effect.fn("GuaguaDot.deliver")(function* (delivery: Delivery) {
    const threadId = ThreadId.make(delivery.threadId);
    const key = `dot:voice:${delivery.workRequestId}`;
    const messageId = MessageId.make(key);
    // A restart can fall between the orchestration commit and the ledger update.
    const prior = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageIds: [messageId],
    });
    if (prior.messages.some((message) => message.id === messageId)) return "delivered" as const;
    const target = yield* manager;
    if (target?.id !== threadId || target.projectId !== delivery.projectId)
      return "blocked" as const;
    yield* threads.sendToThread({
      threadId,
      projectId: ProjectId.make(delivery.projectId),
      commandId: CommandId.make(key),
      messageId,
      mode: "queue",
      createdBy: "agent",
      creationSource: "server",
      attachments: [],
      text: workMessage(delivery),
    });
    return "delivered" as const;
  });
  // Only the durable user-message link may establish ownership. Never use
  // the manager's latest turn, a time window or a matching reply.
  const observe = Effect.fn("GuaguaDot.observe")(function* (binding: WorkBinding) {
    const threadId = ThreadId.make(binding.threadId);
    const messageId = MessageId.make(`dot:voice:${binding.workRequestId}`);
    const source =
      binding.runId === null
        ? (yield* projections.getThreadRecords(threadId, ["runs"], { runForMessageId: messageId }))
            .runs[0]
        : yield* projections.getRun(threadId, RunId.make(binding.runId));
    if (!source || source.threadId !== threadId || source.userMessageId !== messageId) return;
    const runId = source.id;
    let record = source;
    if (source.status === "completed" || source.status === "interrupted") {
      // A finished parent may still owe a delegated answer. Keep the original
      // binding even when a linked completion wake writes the final response.
      const settled = yield* threads.inspectDelegatedWorkSettlement({
        threadId,
        projectId: ProjectId.make(binding.projectId),
        runId,
      });
      if (settled.timedOut || !settled.resultRun)
        return { runId, status: "waiting", started: true } satisfies Execution;
      let ancestor = settled.resultRun;
      const seen = new Set<RunId>();
      while (ancestor.id !== runId) {
        if (seen.has(ancestor.id) || ancestor.threadId !== threadId) return;
        seen.add(ancestor.id);
        const message = ancestor.restartContinuationOfRunId
          ? undefined
          : yield* projections.getRunMessage(threadId, ancestor.id);
        const parentId =
          ancestor.restartContinuationOfRunId ??
          message?.delegatedCompletion?.parentRunId ??
          message?.notification?.sourceRunId;
        if (!parentId) return;
        const parent = yield* projections.getRun(threadId, parentId);
        if (!parent) return;
        ancestor = parent;
      }
      record = settled.resultRun;
    }
    const started = source.startedAt !== null || record.startedAt !== null;
    switch (record.status) {
      case "starting":
      case "preparing":
      case "queued":
        return { runId, status: "delivered", started: false } satisfies Execution;
      case "waiting":
      case "running":
        return { runId, status: record.status, started: true } satisfies Execution;
      case "cancelled":
      case "interrupted":
      case "rolled_back":
        return { runId, status: "cancelled", started } satisfies Execution;
      case "failed":
        return { runId, status: "failed", started } satisfies Execution;
      case "completed": {
        // A bare short commit is the only free-form answer we can release.
        // Never persist a transcript, tool output, provider error or attachment.
        const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
          messageRunIds: [record.id],
          messageRoles: ["assistant"],
          recentMessageLimit: 1,
        });
        const answer = messages[0];
        const commit = answer?.runId === record.id && !answer.streaming ? answer.text.trim() : "";
        return {
          runId,
          status: "succeeded",
          started: true,
          ...(isShortCommit(commit) ? { commit } : {}),
        } satisfies Execution;
      }
    }
  });
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const inbox = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        startBridge({
          stateDir,
          root,
          uid,
          workRequestsEnabled: enabled,
          work: {
            resolveTarget: () => run(resolveHandoffTarget),
            deliver: (delivery) => run(deliver(delivery)),
            sequence: (id) => run(threads.getThreadEventSequence(ThreadId.make(id))),
            observe: (binding) => run(observe(binding)),
          },
          ready: () => run(manager.pipe(Effect.map((thread) => thread !== null))),
          publish: (notice) => run(publish(notice)),
          handoff: {
            resolveTarget: () => run(resolveHandoffTarget),
            publish: (handoff) => run(publishHandoff(handoff)),
          },
        }),
      catch: (cause) => new InboxStartError({ cause }),
    }),
    (inbox) => Effect.sync(inbox.close),
  );
  yield* Effect.sleep("3 seconds").pipe(
    Effect.andThen(Effect.sync(inbox.retryPending)),
    Effect.forever,
    Effect.forkScoped,
  );
});

export const serve = Effect.gen(function* () {
  if (!(yield* guaguaDotEnabled)) return;
  const uid = yield* HostProcess.UserId;
  if (uid === undefined) return;
  const path = yield* Path.Path;
  const root = path.join(yield* HostProcess.HomeDirectory, ".z3-code-dot");
  const { stateDir } = yield* ServerConfig;
  const startup = yield* ServerRuntimeStartup;
  yield* startup.awaitCommandReady;
  yield* openInbox(root, stateDir, uid);
  return yield* Effect.never;
}).pipe(Effect.catchCause((cause) => Effect.logWarning("Guagua Dot unavailable", { cause })));
