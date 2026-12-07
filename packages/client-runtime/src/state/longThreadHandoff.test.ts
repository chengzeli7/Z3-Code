import {
  MessageId,
  NodeId,
  OrchestrationV2ConversationMessage,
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
  isLongThreadHandoffAutoOfferSuppressedForProject,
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

function makeMessage(
  ordinal: number,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(`msg-${ordinal}`),
    threadId: THREAD_ID,
    runId: RunId.make(`run-${ordinal}`),
    nodeId: null,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    text: `Turn ${ordinal}`,
    attachments: [],
    streaming: false,
    createdAt: AT,
    updatedAt: AT,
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

    // A user turn that spawned delegated tasks (`run.delegatedCompletion` set) still counts as an
    // active turn, whereas delegated completion wakes (`message.delegatedCompletion`), background
    // notifications (`message.notification`), and silent idle compactions are ignored.
    const runsWithDelegationAndWakes: Array<OrchestrationV2Run> = [
      ...runs,
      makeRun(20, {
        delegatedCompletion: {
          disposition: "open",
          nextGeneration: 2,
          delivery: null,
        },
      }),
      makeRun(21),
      makeRun(22),
      makeRun(23),
    ];
    const messagesWithWakes: Array<OrchestrationV2ConversationMessage> = [
      makeMessage(20, { text: "delegate this task" }),
      makeMessage(21, {
        createdBy: "agent",
        creationSource: "server",
        text: "Delegated task finished",
        delegatedCompletion: {
          parentRunId: RunId.make("run-20"),
          generation: 1,
          taskIds: [NodeId.make("node-task-1")],
        },
      }),
      makeMessage(22, {
        createdBy: "agent",
        creationSource: "server",
        text: "PR check updated",
        notification: {
          source: { kind: "monitor" },
          outcome: "updated",
          summary: "CI passed",
        },
      }),
      makeMessage(23, {
        createdBy: "user",
        creationSource: "web",
        text: "/compact",
        idleCompaction: "beforeCacheExpires",
      }),
    ];

    expect(
      activeTurnsSinceContextBoundary({
        runs: runsWithDelegationAndWakes,
        turnItems,
        messages: messagesWithWakes,
      }),
    ).toBe(4);
  });

  it("uses server activeTurnSummary for bounded snapshots and adds only live post-watermark turns", () => {
    // Only the latest window (runs 51..61) is loaded in a 61-run thread; server counted 44 settled turns.
    const loadedRuns: Array<OrchestrationV2Run> = [];
    const loadedItems: Array<ThreadStructureTurnItem> = [];
    const loadedMessages: Array<OrchestrationV2ConversationMessage> = [];
    for (let i = 51; i <= 61; i++) {
      loadedRuns.push(makeRun(i));
      loadedItems.push(makeUserItem(i, `Turn ${i}`), makeAssistantItem(i));
      loadedMessages.push(makeMessage(i));
    }

    const boundedProjection = {
      thread: makeThread(),
      runs: loadedRuns,
      turnItems: loadedItems,
      messages: loadedMessages,
      activeTurnSummary: { count: 44, throughRunOrdinal: 61 },
    };
    expect(activeTurnsSinceContextBoundary(boundedProjection)).toBe(44);
    expect(
      deriveLongThreadHandoffState({
        projection: boundedProjection,
        canOperateThread: true,
        dismissedMilestone: null,
      }),
    ).toEqual({ kind: "offer", turnCount: 44, milestone: 40 });

    // Live user turn (62) increments to 45; delegated wake (63) and queued turn (64) do not.
    const withLiveRuns = {
      ...boundedProjection,
      runs: [
        ...loadedRuns,
        makeRun(62, {
          delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery: null },
        }),
        makeRun(63),
        makeRun(64, { status: "queued", startedAt: null }),
      ],
      turnItems: [...loadedItems, makeUserItem(62, "Live turn 62")],
      messages: [
        ...loadedMessages,
        makeMessage(62, { text: "Live turn 62" }),
        makeMessage(63, {
          createdBy: "agent",
          creationSource: "server",
          delegatedCompletion: {
            parentRunId: RunId.make("run-62"),
            generation: 1,
            taskIds: [NodeId.make("node-task-live")],
          },
        }),
        makeMessage(64, { text: "Queued turn 64" }),
      ],
    };
    expect(activeTurnsSinceContextBoundary(withLiveRuns)).toBe(45);

    // A manual /clear inside the settled watermark (run 55 <= 61) does not discard activeTurnSummary.
    const withSettledClear = {
      ...boundedProjection,
      runs: loadedRuns.map((run) => (run.ordinal === 55 ? { ...run, freshContext: true } : run)),
      activeTurnSummary: { count: 7, throughRunOrdinal: 61 },
    };
    expect(activeTurnsSinceContextBoundary(withSettledClear)).toBe(7);

    // A live /clear past the watermark (run 62 > 61) supersedes activeTurnSummary.
    const withLiveClear = {
      ...boundedProjection,
      runs: [...loadedRuns, makeRun(62, { freshContext: true }), makeRun(63)],
      turnItems: [...loadedItems, makeUserItem(62, "fresh"), makeUserItem(63, "follow-up")],
      messages: [...loadedMessages, makeMessage(62, { text: "fresh" }), makeMessage(63)],
    };
    expect(activeTurnsSinceContextBoundary(withLiveClear)).toBe(2);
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

    // A background subagent completion wake (marked on its message) does not erase a ready handoff summary.
    const wakeProjection = {
      thread: makeThread(),
      runs: [...readyProjection.runs, makeRun(42, { status: "completed" })],
      turnItems: [...readyProjection.turnItems],
      messages: [
        makeMessage(42, {
          createdBy: "agent",
          creationSource: "server",
          text: "Delegated task finished",
          delegatedCompletion: {
            parentRunId: RunId.make("run-40"),
            generation: 1,
            taskIds: [NodeId.make("node-task-wake")],
          },
        }),
      ],
    };
    expect(latestHandoffSummaryRun(wakeProjection)).toEqual({
      status: "ready",
      runId: RunId.make("run-41"),
      assistantItemId: TurnItemId.make("item-assistant-41"),
    });

    // A real user turn that delegates subagents (`run.delegatedCompletion` set) DOES supersede the summary.
    const userDelegationAfterSummary = {
      thread: makeThread(),
      runs: [
        ...readyProjection.runs,
        makeRun(42, {
          status: "completed",
          delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery: null },
        }),
      ],
      turnItems: [...readyProjection.turnItems, makeUserItem(42, "please delegate this")],
      messages: [makeMessage(42, { text: "please delegate this" })],
    };
    expect(latestHandoffSummaryRun(userDelegationAfterSummary)).toBeNull();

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

  it("suppresses automatic handoff offers for the Ze Dot project while keeping manual handoff and other projects intact", () => {
    expect(
      isLongThreadHandoffAutoOfferSuppressedForProject({
        title: "Ze Dot",
        workspaceRoot: "/Users/chengze/.ze-code-dot",
      }),
    ).toBe(true);
    expect(
      isLongThreadHandoffAutoOfferSuppressedForProject({
        title: "Custom Name",
        workspaceRoot: "/Users/chengze/.ze-code-dot/",
      }),
    ).toBe(true);
    expect(
      isLongThreadHandoffAutoOfferSuppressedForProject({
        title: "Custom Name",
        workspaceRoot: "C:\\Users\\chengze\\.ze-code-dot\\",
      }),
    ).toBe(true);
    expect(
      isLongThreadHandoffAutoOfferSuppressedForProject({
        title: "Ze Dot",
        workspaceRoot: "/Users/chengze/other-dir",
      }),
    ).toBe(true);
    expect(
      isLongThreadHandoffAutoOfferSuppressedForProject({
        title: "ze-code",
        workspaceRoot: "/Users/chengze/StudioProjects/ze-code",
      }),
    ).toBe(false);
    expect(
      isLongThreadHandoffAutoOfferSuppressedForProject({
        title: "Ze Dot Backup",
        workspaceRoot: "/Users/chengze/.ze-code-dot-backup",
      }),
    ).toBe(false);
    expect(
      isLongThreadHandoffAutoOfferSuppressedForProject({
        title: "Subdir",
        workspaceRoot: "/Users/chengze/.ze-code-dot/sub",
      }),
    ).toBe(false);
    expect(isLongThreadHandoffAutoOfferSuppressedForProject(null)).toBe(false);
    expect(isLongThreadHandoffAutoOfferSuppressedForProject(undefined)).toBe(false);

    const forty = makeTurns(LONG_THREAD_HANDOFF_TURN_THRESHOLD);
    const projection = { thread: makeThread(), ...forty };
    const zeDotProject = { title: "Ze Dot", workspaceRoot: "/Users/chengze/.ze-code-dot" };
    const regularProject = {
      title: "ze-code",
      workspaceRoot: "/Users/chengze/StudioProjects/ze-code",
    };

    expect(
      deriveLongThreadHandoffState({
        projection,
        project: zeDotProject,
        canOperateThread: true,
        dismissedMilestone: null,
      }),
    ).toEqual({ kind: "none", turnCount: 40 });

    expect(
      deriveLongThreadHandoffState({
        projection,
        project: regularProject,
        canOperateThread: true,
        dismissedMilestone: null,
      }),
    ).toEqual({ kind: "offer", turnCount: 40, milestone: 40 });

    const summarizingProjection = {
      thread: makeThread(),
      runs: [...forty.runs, makeRun(41, { status: "running", completedAt: null })],
      turnItems: [...forty.turnItems, makeUserItem(41, THREAD_HANDOFF_REQUEST_PROMPT)],
    };
    expect(
      deriveLongThreadHandoffState({
        projection: summarizingProjection,
        project: zeDotProject,
        canOperateThread: true,
        dismissedMilestone: null,
      }),
    ).toEqual({ kind: "summarizing", turnCount: 41, runId: RunId.make("run-41") });

    const readyProjection = {
      thread: makeThread(),
      runs: [...forty.runs, makeRun(41, { status: "completed" })],
      turnItems: [
        ...forty.turnItems,
        makeUserItem(41, THREAD_HANDOFF_REQUEST_PROMPT),
        makeAssistantItem(41),
      ],
    };
    expect(
      deriveLongThreadHandoffState({
        projection: readyProjection,
        project: zeDotProject,
        canOperateThread: true,
        dismissedMilestone: null,
      }),
    ).toEqual({
      kind: "ready",
      turnCount: 41,
      runId: RunId.make("run-41"),
      assistantItemId: TurnItemId.make("item-assistant-41"),
    });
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
