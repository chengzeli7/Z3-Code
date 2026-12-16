import * as DateTime from "effect/DateTime";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  deriveThinkingStallState,
  flushThrottledStageState,
  formatCollapsedReasoningSummary,
  formatLongThinkingLabel,
  formatLongThinkingStageLabel,
  formatSubagentWaitLabel,
  INITIAL_THROTTLED_STAGE_STATE,
  LONG_THINKING_HINT_THRESHOLD_SECONDS,
  LONG_THINKING_INTERRUPT_THRESHOLD_SECONDS,
  nextThrottledStageState,
  reasoningGroupDurationSeconds,
  resolveReasoningStageTitle,
  subagentWaitSummaryEqual,
  summarizeSubagentWait,
  THOUGHT_STAGE_THROTTLE_MS,
} from "./thinkingStatus.logic";

const threadId = ThreadId.make("thread-thinking-status");
const runId = RunId.make("run-thinking-status");
const at = (seconds: number) =>
  DateTime.makeUnsafe(`2026-12-16T06:50:${String(seconds % 60).padStart(2, "0")}Z`);

function makeSubagentItem(
  id: string,
  status: OrchestrationV2TurnItem["status"],
  origin: "app_owned" | "provider_native" = "app_owned",
): OrchestrationV2ProjectedTurnItem {
  const item: OrchestrationV2TurnItem = {
    id: TurnItemId.make(`item:${id}`),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status,
    title: `Task ${id}`,
    startedAt: at(0),
    completedAt: status === "completed" || status === "failed" ? at(10) : null,
    updatedAt: at(10),
    type: "subagent",
    subagentId: NodeId.make(id),
    origin,
    driver: ProviderDriverKind.make("antigravity"),
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    childThreadId: null,
    prompt: `Run ${id}`,
    result: null,
  };
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  };
}

function makeReasoningWorkEntry(input: {
  readonly id: string;
  readonly startedAtIso: string;
  readonly completedAtIso?: string | null;
  readonly title?: string | null;
  readonly detail?: string;
}) {
  const startedAt = DateTime.makeUnsafe(input.startedAtIso);
  const completedAt =
    input.completedAtIso === undefined || input.completedAtIso === null
      ? null
      : DateTime.makeUnsafe(input.completedAtIso);
  const item: OrchestrationV2TurnItem = {
    id: TurnItemId.make(input.id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: completedAt === null ? "running" : "completed",
    title: input.title ?? null,
    startedAt,
    completedAt,
    updatedAt: completedAt ?? startedAt,
    type: "reasoning",
    text: input.detail ?? "",
    streaming: completedAt === null,
  };
  return {
    createdAt: input.startedAtIso,
    detail: input.detail,
    projectedItem: {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    },
  };
}

describe("thinkingStatus.logic", () => {
  describe("subagent wait aggregation", () => {
    it("summarizes mixed running and completed subagents with completion progress", () => {
      const done = makeSubagentItem("a", "completed");
      const live = makeSubagentItem("b", "running", "provider_native");
      const summary = summarizeSubagentWait([done, live]);

      expect(summary).toEqual({
        totalCount: 2,
        activeCount: 1,
        completedCount: 1,
        failedCount: 0,
        subagents: [done, live],
      });
      expect(formatSubagentWaitLabel(summary!)).toBe("Waiting on 2 subagents · 1/2 done");
    });

    it("keeps concise active-only wording when no child has completed yet", () => {
      const a = makeSubagentItem("a", "running");
      const b = makeSubagentItem("b", "pending");
      const two = summarizeSubagentWait([a, b]);
      const one = summarizeSubagentWait([a]);

      expect(formatSubagentWaitLabel(two!)).toBe("Waiting on 2 subagents");
      expect(formatSubagentWaitLabel(one!)).toBe("Waiting on a subagent");
    });

    it("reports failed count when a sibling failed while another still runs", () => {
      const failed = makeSubagentItem("a", "failed");
      const live = makeSubagentItem("b", "waiting");
      const summary = summarizeSubagentWait([failed, live]);

      expect(formatSubagentWaitLabel(summary!)).toBe("Waiting on 2 subagents · 1/2 failed");
    });

    it("returns null once no subagents remain active", () => {
      const done = makeSubagentItem("a", "completed");
      expect(summarizeSubagentWait([done])).toBeNull();
    });

    it("compares subagent wait summaries structurally", () => {
      const a = makeSubagentItem("a", "running");
      const b = makeSubagentItem("b", "completed");
      const left = summarizeSubagentWait([a, b])!;
      const right = summarizeSubagentWait([a, b])!;
      const different = summarizeSubagentWait([a])!;

      expect(subagentWaitSummaryEqual(left, right)).toBe(true);
      expect(subagentWaitSummaryEqual(left, different)).toBe(false);
    });
  });

  describe("resolveReasoningStageTitle", () => {
    it("prefers non-generic upstream reasoning titles over body prose", () => {
      const entry = makeReasoningWorkEntry({
        id: "r1",
        startedAtIso: "2026-12-16T06:50:00Z",
        title: "Auditing timeline rows",
        detail: "Long body prose that should not replace the explicit title.",
      });
      expect(resolveReasoningStageTitle(entry)).toBe("Auditing timeline rows");
    });

    it("ignores generic upstream titles and preserves Codex markdown headings", () => {
      const entry = makeReasoningWorkEntry({
        id: "r2",
        startedAtIso: "2026-12-16T06:50:00Z",
        title: "Thinking",
        detail: "**Inspecting adapter layer**\nReading packages/provider-acp.",
      });
      expect(resolveReasoningStageTitle(entry)).toBe("Inspecting adapter layer");
    });

    it("extracts the lead sentence for Neon plain-English reasoning summaries", () => {
      const entry = makeReasoningWorkEntry({
        id: "r3",
        startedAtIso: "2026-12-16T06:50:00Z",
        title: null,
        detail:
          "Raw provider event logs confirm incremental thought chunks. Next we check UI rows.",
      });
      expect(resolveReasoningStageTitle(entry)).toBe(
        "Raw provider event logs confirm incremental thought chunks.",
      );
    });
  });

  describe("stage title throttling (>= 1.5s)", () => {
    it("shows the first non-empty title immediately and throttles rapid changes", () => {
      const s1 = nextThrottledStageState(INITIAL_THROTTLED_STAGE_STATE, "Stage A", 10_000);
      expect(s1).toEqual({
        displayed: "Stage A",
        lastCommittedAtMs: 10_000,
        pending: null,
        pendingDueAtMs: null,
      });

      const s2 = nextThrottledStageState(s1, "Stage B", 10_400);
      expect(s2.displayed).toBe("Stage A");
      expect(s2.pending).toBe("Stage B");
      expect(s2.pendingDueAtMs).toBe(10_000 + THOUGHT_STAGE_THROTTLE_MS);

      const s3 = nextThrottledStageState(s2, "Stage C", 11_000);
      expect(s3.displayed).toBe("Stage A");
      expect(s3.pending).toBe("Stage C");
      expect(s3.pendingDueAtMs).toBe(10_000 + THOUGHT_STAGE_THROTTLE_MS);

      const flushed = flushThrottledStageState(s3, 11_500);
      expect(flushed).toEqual({
        displayed: "Stage C",
        lastCommittedAtMs: 11_500,
        pending: null,
        pendingDueAtMs: null,
      });

      const s4 = nextThrottledStageState(flushed, "Stage D", 13_100);
      expect(s4.displayed).toBe("Stage D");
      expect(s4.pending).toBeNull();
    });
  });

  describe("long thinking stall thresholds (20s / 120s)", () => {
    it("transitions from normal to long at 20s and interruptible at 120s", () => {
      const base = 1_000_000;
      expect(
        deriveThinkingStallState({
          stallSinceMs: base,
          displayStartedAtMs: base,
          nowMs: base + (LONG_THINKING_HINT_THRESHOLD_SECONDS - 1) * 1_000,
        }),
      ).toEqual({ phase: "normal", stallSeconds: 19, elapsedSeconds: 19 });

      expect(
        deriveThinkingStallState({
          stallSinceMs: base,
          displayStartedAtMs: base - 25_000,
          nowMs: base + LONG_THINKING_HINT_THRESHOLD_SECONDS * 1_000,
        }),
      ).toEqual({ phase: "long", stallSeconds: 20, elapsedSeconds: 45 });

      expect(
        deriveThinkingStallState({
          stallSinceMs: base,
          displayStartedAtMs: base,
          nowMs: base + LONG_THINKING_INTERRUPT_THRESHOLD_SECONDS * 1_000 + 5_000,
        }),
      ).toEqual({ phase: "interruptible", stallSeconds: 125, elapsedSeconds: 125 });
    });

    it("formats elapsed long-thinking labels cleanly", () => {
      expect(formatLongThinkingLabel(45)).toBe("Still thinking · 45s");
      expect(formatLongThinkingLabel(125)).toBe("Still thinking · 2m 5s");
      expect(formatLongThinkingStageLabel("Inspecting files", 45)).toBe("Inspecting files · 45s");
    });
  });

  describe("collapsed reasoning summary", () => {
    it("formats duration for single and multi-step reasoning blocks", () => {
      const single = [
        makeReasoningWorkEntry({
          id: "r1",
          startedAtIso: "2026-12-16T06:50:00Z",
          completedAtIso: "2026-12-16T06:50:38Z",
          detail: "Step 1",
        }),
      ];
      expect(reasoningGroupDurationSeconds(single)).toBe(38);
      expect(formatCollapsedReasoningSummary(single)).toBe("Thought for 38s");

      const multi = [
        makeReasoningWorkEntry({
          id: "r1",
          startedAtIso: "2026-12-16T06:50:00Z",
          completedAtIso: "2026-12-16T06:50:15Z",
          detail: "Step 1",
        }),
        makeReasoningWorkEntry({
          id: "r2",
          startedAtIso: "2026-12-16T06:50:16Z",
          completedAtIso: "2026-12-16T06:50:45Z",
          detail: "Step 2",
        }),
      ];
      expect(formatCollapsedReasoningSummary(multi)).toBe("Thought for 45s · 2 steps");
    });

    it("falls back to Thought / Thought (×N) when duration is sub-second", () => {
      const instant = [
        makeReasoningWorkEntry({
          id: "r1",
          startedAtIso: "2026-12-16T06:50:00Z",
          completedAtIso: "2026-12-16T06:50:00Z",
          detail: "Instant",
        }),
      ];
      expect(formatCollapsedReasoningSummary(instant)).toBe("Thought");
      expect(formatCollapsedReasoningSummary([...instant, ...instant])).toBe("Thought (×2)");
    });
  });
});
