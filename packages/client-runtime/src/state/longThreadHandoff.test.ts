import {
  MessageId,
  OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  LONG_THREAD_HANDOFF_TURN_THRESHOLD,
  THREAD_HANDOFF_REQUEST_PROMPT,
  activeTurnsSinceContextBoundary,
  buildNewThreadHandoffDraft,
  deriveLongThreadHandoffState,
  isEligibleForLongThreadHandoff,
  isThreadHandoffRequest,
  latestHandoffSummaryRun,
  longThreadHandoffMilestone,
} from "./longThreadHandoff.ts";
import type { ThreadStructure, ThreadStructureTurnItem } from "./models.ts";

const AT = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const THREAD_ID = ThreadId.make("thread-long");

function makeRun(ordinal: number, overrides: Partial<OrchestrationV2Run> = {}): OrchestrationV2Run {
  const id = RunId.make(`run-${ordinal}`);
  return {
    id,
    threadId: THREAD_ID,
    ordinal,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
    providerThreadId: null,
    userMessageId: MessageId.make(`msg-${ordinal}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: AT,
    startedAt: AT,
    completedAt: AT,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  };
}

function makeUserItem(
  ordinal: number,
  text: string,
  scheduledTaskId?: Extract<
    ThreadStructureTurnItem,
    { readonly type: "user_message" }
  >["scheduledTaskId"],
): ThreadStructureTurnItem {
  return {
    id: TurnItemId.make(`item-user-${ordinal}`),
    threadId: THREAD_ID,
    runId: RunId.make(`run-${ordinal}`),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: ordinal * 2 - 1,
    status: "completed",
    title: null,
    startedAt: AT,
    completedAt: AT,
    updatedAt: AT,
    type: "user_message",
    inputIntent: "turn_start",
    messageId: MessageId.make(`msg-${ordinal}`),
    createdBy: "user",
    creationSource: "web",
    text,
    attachments: [],
    ...(scheduledTaskId !== undefined ? { scheduledTaskId } : {}),
  };
}

function makeAssistantItem(ordinal: number): ThreadStructureTurnItem {
  return {
    id: TurnItemId.make(`item-assistant-${ordinal}`),
    threadId: THREAD_ID,
    runId: RunId.make(`run-${ordinal}`),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: ordinal * 2,
    status: "completed",
    title: null,
    startedAt: AT,
    completedAt: AT,
    type: "assistant_message",
    streaming: false,
    messageId: MessageId.make(`assistant-msg-${ordinal}`),
  };
}

function makeThread(overrides: Partial<ThreadStructure["thread"]> = {}): ThreadStructure["thread"] {
  return {
    id: THREAD_ID,
    projectId: "project-1" as ThreadStructure["thread"]["projectId"],
    title: "Long feature thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    activeProviderThreadId: null,
    createdBy: "user",
    creationSource: "web",
    historyOrigin: "native",
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: THREAD_ID,
    },
    forkedFrom: null,
    createdAt: AT,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastSnoozeWakeAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    autoSettleDisabledAt: null,
    guestShare: null,
    opens: null,
    deletedAt: null,
    titleRegeneration: null,
    titleRenamed: false,
    ...overrides,
  };
}

function makeTurns(count: number): {
  runs: Array<OrchestrationV2Run>;
  turnItems: Array<ThreadStructureTurnItem>;
} {
  const runs: Array<OrchestrationV2Run> = [];
  const turnItems: Array<ThreadStructureTurnItem> = [];
  for (let i = 1; i <= count; i++) {
    runs.push(makeRun(i));
    turnItems.push(makeUserItem(i, `Turn ${i}`), makeAssistantItem(i));
  }
  return { runs, turnItems };
}

describe("longThreadHandoff", () => {
  it("counts active turns since the latest manual /clear boundary and ignores noise runs", () => {
    const base = makeTurns(10);
    const runs: Array<OrchestrationV2Run> = [
      ...base.runs,
      // Manual /clear at ordinal 11 starts a new boundary.
      makeRun(11, { freshContext: true }),
      makeRun(12),
      // Ignored: rolled back, queued, never started, restart continuation, scheduled fresh run.
      makeRun(13, { status: "rolled_back" }),
      makeRun(14, { status: "queued", startedAt: null }),
      makeRun(15, { status: "cancelled", startedAt: null }),
      makeRun(16, { restartContinuationOfRunId: RunId.make("run-12") }),
      makeRun(17, { freshContext: true }),
      makeRun(18, { manualContinuationOfRunId: RunId.make("run-12") }),
      makeRun(19),
    ];
    const turnItems: Array<ThreadStructureTurnItem> = [
      ...base.turnItems,
      makeUserItem(11, "fresh start"),
      makeUserItem(12, "second turn after clear"),
      makeUserItem(17, "daily cron", "sched-1" as never),
      makeUserItem(19, "third turn after clear"),
    ];

    expect(activeTurnsSinceContextBoundary({ runs, turnItems })).toBe(3);
  });

  it("does not let paged-out scheduled freshContext runs falsely reset the turn count", () => {
    // Runs stay whole on the client, while older turnItems are paged out by bounded snapshots.
    const runs: Array<OrchestrationV2Run> = [];
    for (let i = 1; i <= 42; i++) {
      runs.push(makeRun(i, i === 25 ? { freshContext: true } : {}));
    }
    // Only the latest 10 turns' items are loaded; run 25's prompt is outside the client window.
    const turnItems: Array<ThreadStructureTurnItem> = [];
    for (let i = 33; i <= 42; i++) {
      turnItems.push(makeUserItem(i, `Turn ${i}`), makeAssistantItem(i));
    }

    expect(activeTurnsSinceContextBoundary({ runs, turnItems })).toBe(42);
  });

  it("computes milestones at 40, 60, 80 and offers handoff only past dismissed milestone", () => {
    expect(longThreadHandoffMilestone(39)).toBeNull();
    expect(longThreadHandoffMilestone(40)).toBe(40);
    expect(longThreadHandoffMilestone(59)).toBe(40);
    expect(longThreadHandoffMilestone(60)).toBe(60);
    expect(longThreadHandoffMilestone(85)).toBe(80);

    const forty = makeTurns(LONG_THREAD_HANDOFF_TURN_THRESHOLD);
    const projection = { thread: makeThread(), ...forty };

    expect(
      deriveLongThreadHandoffState({
        projection,
        canOperateThread: true,
        dismissedMilestone: null,
      }),
    ).toEqual({ kind: "offer", turnCount: 40, milestone: 40 });

    expect(
      deriveLongThreadHandoffState({
        projection,
        canOperateThread: true,
        dismissedMilestone: 40,
      }),
    ).toEqual({ kind: "none", turnCount: 40 });

    const sixty = makeTurns(60);
    expect(
      deriveLongThreadHandoffState({
        projection: { thread: makeThread(), ...sixty },
        canOperateThread: true,
        dismissedMilestone: 40,
      }),
    ).toEqual({ kind: "offer", turnCount: 60, milestone: 60 });
  });

  it("rejects side chats, subagents, delegated tasks, workflow runs, and archived threads", () => {
    expect(isEligibleForLongThreadHandoff(makeThread())).toBe(true);
    expect(
      isEligibleForLongThreadHandoff(
        makeThread({
          lineage: {
            parentThreadId: THREAD_ID,
            relationshipToParent: "fork",
            rootThreadId: THREAD_ID,
            sideChat: true,
          },
        }),
      ),
    ).toBe(false);
    expect(
      isEligibleForLongThreadHandoff(
        makeThread({
          lineage: {
            parentThreadId: THREAD_ID,
            relationshipToParent: "subagent",
            rootThreadId: THREAD_ID,
          },
        }),
      ),
    ).toBe(false);
    expect(isEligibleForLongThreadHandoff(makeThread({ archivedAt: AT }))).toBe(false);
  });

  it("derives summarizing and ready states from the latest handoff request turn", () => {
    expect(isThreadHandoffRequest(THREAD_HANDOFF_REQUEST_PROMPT)).toBe(true);
    expect(isThreadHandoffRequest("regular question")).toBe(false);

    const base = makeTurns(40);
    const summarizingProjection = {
      thread: makeThread(),
      runs: [...base.runs, makeRun(41, { status: "running", completedAt: null })],
      turnItems: [...base.turnItems, makeUserItem(41, THREAD_HANDOFF_REQUEST_PROMPT)],
    };
    expect(latestHandoffSummaryRun(summarizingProjection)).toEqual({
      status: "summarizing",
      runId: RunId.make("run-41"),
    });
    expect(
      deriveLongThreadHandoffState({
        projection: summarizingProjection,
        canOperateThread: true,
        dismissedMilestone: 40,
      }),
    ).toEqual({ kind: "summarizing", turnCount: 41, runId: RunId.make("run-41") });

    const readyProjection = {
      thread: makeThread(),
      runs: [...base.runs, makeRun(41, { status: "completed" })],
      turnItems: [
        ...base.turnItems,
        makeUserItem(41, THREAD_HANDOFF_REQUEST_PROMPT),
        makeAssistantItem(41),
      ],
    };
    expect(
      deriveLongThreadHandoffState({
        projection: readyProjection,
        canOperateThread: true,
        dismissedMilestone: 40,
      }),
    ).toEqual({
      kind: "ready",
      turnCount: 41,
      runId: RunId.make("run-41"),
      assistantItemId: TurnItemId.make("item-assistant-41"),
    });

    // A background subagent completion wake does not erase a ready handoff summary.
    const wakeProjection = {
      thread: makeThread(),
      runs: [
        ...readyProjection.runs,
        makeRun(42, {
          status: "completed",
          delegatedCompletion: {
            waveId: "wave-1",
            sourceRunId: RunId.make("run-40"),
            deliverableKeys: [],
          } as never,
        }),
      ],
      turnItems: [...readyProjection.turnItems],
    };
    expect(latestHandoffSummaryRun(wakeProjection)).toEqual({
      status: "ready",
      runId: RunId.make("run-41"),
      assistantItemId: TurnItemId.make("item-assistant-41"),
    });

    // A restart continuation of the summary run preserves summarizing/ready states.
    const restartContinuedProjection = {
      thread: makeThread(),
      runs: [
        ...base.runs,
        makeRun(41, { status: "interrupted" }),
        makeRun(42, {
          status: "completed",
          restartContinuationOfRunId: RunId.make("run-41"),
        }),
      ],
      turnItems: [
        ...base.turnItems,
        makeUserItem(41, THREAD_HANDOFF_REQUEST_PROMPT),
        makeAssistantItem(42),
      ],
    };
    expect(latestHandoffSummaryRun(restartContinuedProjection)).toEqual({
      status: "ready",
      runId: RunId.make("run-42"),
      assistantItemId: TurnItemId.make("item-assistant-42"),
    });

    // Read-only viewers cannot act on a ready handoff summary.
    expect(
      deriveLongThreadHandoffState({
        projection: readyProjection,
        canOperateThread: false,
        dismissedMilestone: null,
      }),
    ).toEqual({ kind: "none", turnCount: 41 });

    // If the user sends another regular message after summarizing, the old summary is no longer active.
    const continuedProjection = {
      thread: makeThread(),
      runs: [...readyProjection.runs, makeRun(42, { status: "completed" })],
      turnItems: [
        ...readyProjection.turnItems,
        makeUserItem(42, "one more tweak here"),
        makeAssistantItem(42),
      ],
    };
    expect(latestHandoffSummaryRun(continuedProjection)).toBeNull();
  });

  it("formats the new thread handoff draft with optional unsent follow-up", () => {
    const draft = buildNewThreadHandoffDraft({
      sourceThreadId: THREAD_ID,
      sourceThreadTitle: "D8-over",
      summary: "1. Goal: finish V2 image tiers.",
      followUpDraft: "Now verify APP-17231 on staging.",
    });
    expect(draft).toContain('Continuing from thread "D8-over" (id: thread-long).');
    expect(draft).toContain("do not re-read the whole source thread");
    expect(draft).toContain("## Handoff summary\n\n1. Goal: finish V2 image tiers.");
    expect(draft).toContain("## Next step\n\nNow verify APP-17231 on staging.");
  });
});
