import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";

import { isPendingQuickSendCaughtUp } from "./chatViewSend";
import { hasQueuedManagerUserMessage, queuedManagerTurnItems } from "./useManagerQueueDelivery";

const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");

function makeQueuedReportProjection(includeVisibleRow: boolean): OrchestrationV2ThreadProjection {
  const threadId = ThreadId.make("manager-thread");
  const runId = RunId.make("queued-report-run");
  const messageId = MessageId.make("queued-report-msg");
  const itemId = TurnItemId.make("queued-report-item");
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("z3-dot"),
      title: "总管",
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "main",
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: AT,
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 2,
        status: "queued",
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        userMessageId: messageId,
        providerThreadId: null,
        rootNodeId: null,
        activeAttemptId: null,
        queuePosition: 1,
        requestedAt: AT,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId: null,
        role: "user",
        text: "汇报",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: includeVisibleRow
      ? [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: threadId,
            sourceItemId: itemId,
            item: {
              id: itemId,
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "pending",
              title: null,
              startedAt: null,
              completedAt: null,
              updatedAt: AT,
              type: "user_message",
              messageId,
              inputIntent: "queued_turn",
              text: "汇报",
              attachments: [],
              createdBy: "user",
              creationSource: "web",
            },
          },
        ]
      : [],
    updatedAt: AT,
  };
}

describe("quick report guards", () => {
  it("detects a queued manager report even when its message already has a visible timeline row", () => {
    const withoutVisibleRow = makeQueuedReportProjection(false);
    const withVisibleRow = makeQueuedReportProjection(true);

    // Timeline projection intentionally omits the visible duplicate, while dedupe must still see it.
    expect(queuedManagerTurnItems(withoutVisibleRow)).toHaveLength(1);
    expect(queuedManagerTurnItems(withVisibleRow)).toHaveLength(0);

    expect(hasQueuedManagerUserMessage(withoutVisibleRow, "汇报")).toBe(true);
    expect(hasQueuedManagerUserMessage(withVisibleRow, "汇报")).toBe(true);
    expect(hasQueuedManagerUserMessage(withVisibleRow, "其他消息")).toBe(false);
  });

  it("unlocks a pending quick send once the thread sequence catches up even if the message was paged out", () => {
    const write = { messageId: MessageId.make("paged-out-report"), sequence: 12 };
    expect(
      isPendingQuickSendCaughtUp(write, {
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        sequence: 11,
        data: Option.none(),
      }),
    ).toBe(false);
    expect(
      isPendingQuickSendCaughtUp(write, {
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        sequence: 12,
        data: Option.none(),
      }),
    ).toBe(true);
  });
});
