import {
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
  formatLiveThoughtPreview,
} from "./threadFeed.ts";

const REAL_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497aa75ebe481918c0504650c7c60a8"}}\uE201';

const threadId = ThreadId.make("thread-mobile-auto");
const run1 = RunId.make("run-1");
const run2 = RunId.make("run-2");
const node1 = NodeId.make("node-1");
const node2 = NodeId.make("node-2");
const t0 = DateTime.makeUnsafe("2026-12-30T11:30:00.000Z");
const t1 = DateTime.makeUnsafe("2026-12-30T11:31:00.000Z");
const t2 = DateTime.makeUnsafe("2026-12-30T11:32:00.000Z");

function projected(
  item: OrchestrationV2TurnItem,
  position: number,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  };
}

describe("buildThreadFeed automation metadata boundaries", () => {
  it("attaches position-bounded read-only automations to assistant and sent-message entries without reading future turns", () => {
    const items: OrchestrationV2ProjectedTurnItem[] = [
      projected(
        {
          id: TurnItemId.make("tool-create-1"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: "create",
          startedAt: t0,
          completedAt: t0,
          updatedAt: t0,
          type: "dynamic_tool",
          toolName: "codex_apps.automations.create",
          input: {},
          output: {
            structuredContent: {
              success: true,
              automation_id: "Automation_7497aa75ebe481918c0504650c7c60a8",
              automation: {
                id: "Automation_7497aa75ebe481918c0504650c7c60a8",
                title: "核验 Compose 聊天交付",
                schedule: "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
                is_enabled: true,
                schedule_status: "active",
                default_timezone: "Asia/Shanghai",
                next_run_time: "2026-12-31T08:00:00+08:00",
              },
            },
          },
        },
        0,
      ),
      projected(
        {
          id: TurnItemId.make("tool-send-1"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: "send_to_user",
          startedAt: t0,
          completedAt: t0,
          updatedAt: t0,
          type: "dynamic_tool",
          toolName: "send_to_user",
          input: { text: `代发提醒：\n\n${REAL_MARKER}` },
          output: { sentMessage: `代发提醒：\n\n${REAL_MARKER}` },
        },
        1,
      ),
      projected(
        {
          id: TurnItemId.make("assistant-1"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "completed",
          title: null,
          startedAt: t1,
          completedAt: t1,
          updatedAt: t1,
          type: "assistant_message",
          phase: "final_answer",
          messageId: MessageId.make("msg-1"),
          text: `已创建。\n\n${REAL_MARKER}`,
          streaming: false,
        },
        2,
      ),
      projected(
        {
          id: TurnItemId.make("tool-update-2"),
          threadId,
          runId: run2,
          nodeId: node2,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 4,
          status: "completed",
          title: "update",
          startedAt: t2,
          completedAt: t2,
          updatedAt: t2,
          type: "dynamic_tool",
          toolName: "codex_apps.automations.update",
          input: {},
          output: {
            structuredContent: {
              success: true,
              automation_id: "Automation_7497aa75ebe481918c0504650c7c60a8",
              automation: {
                id: "Automation_7497aa75ebe481918c0504650c7c60a8",
                title: "后续改名任务",
                is_enabled: false,
                schedule_status: "paused",
              },
            },
          },
        },
        3,
      ),
      projected(
        {
          id: TurnItemId.make("assistant-2"),
          threadId,
          runId: run2,
          nodeId: node2,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 5,
          status: "completed",
          title: null,
          startedAt: t2,
          completedAt: t2,
          updatedAt: t2,
          type: "assistant_message",
          phase: "final_answer",
          messageId: MessageId.make("msg-2"),
          text: `已更新。\n\n${REAL_MARKER}`,
          streaming: false,
        },
        4,
      ),
    ];

    const feed = buildThreadFeed(items);
    const sent = feed.find((entry) => entry.type === "sent-message");
    const firstMsg = feed.find(
      (entry) => entry.type === "message" && entry.message.id === MessageId.make("msg-1"),
    );
    const secondMsg = feed.find(
      (entry) => entry.type === "message" && entry.message.id === MessageId.make("msg-2"),
    );

    expect(sent?.type).toBe("sent-message");
    if (sent?.type === "sent-message") {
      expect(sent.automations?.Automation_7497aa75ebe481918c0504650c7c60a8?.title).toBe(
        "核验 Compose 聊天交付",
      );
    }
    expect(firstMsg?.type).toBe("message");
    if (firstMsg?.type === "message") {
      expect(firstMsg.message.automations?.Automation_7497aa75ebe481918c0504650c7c60a8?.title).toBe(
        "核验 Compose 聊天交付",
      );
    }
    expect(secondMsg?.type).toBe("message");
    if (secondMsg?.type === "message") {
      expect(
        secondMsg.message.automations?.Automation_7497aa75ebe481918c0504650c7c60a8?.title,
      ).toBe("后续改名任务");
    }
  });

  it("sanitizes Zen-mode thinking row labels for streaming commentary and completed replies in active runs", () => {
    const toolCreateItem: OrchestrationV2ProjectedTurnItem = projected(
      {
        id: TurnItemId.make("tool-zen-create"),
        threadId,
        runId: run1,
        nodeId: node1,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: "create",
        startedAt: t0,
        completedAt: t0,
        updatedAt: t0,
        type: "dynamic_tool",
        toolName: "codex_apps.automations.create",
        input: {},
        output: {
          structuredContent: {
            success: true,
            automation_id: "Automation_7497aa75ebe481918c0504650c7c60a8",
            automation: {
              id: "Automation_7497aa75ebe481918c0504650c7c60a8",
              title: "核验 Compose 聊天交付",
              schedule: "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
              is_enabled: true,
              schedule_status: "active",
              default_timezone: "Asia/Shanghai",
              next_run_time: "2026-12-31T08:00:00+08:00",
            },
          },
        },
      },
      0,
    );

    const activeRun = {
      runId: run1,
      status: "running" as const,
      startedAt: "2026-12-30T11:30:00.000Z",
      completedAt: null,
      turnEnded: false,
    };

    // Case A: Completed assistant reply in a still-running turn under Zen mode.
    const completedInRunningFeed = buildThreadFeed([
      toolCreateItem,
      projected(
        {
          id: TurnItemId.make("assistant-zen-completed"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: null,
          startedAt: t1,
          completedAt: t1,
          updatedAt: t1,
          type: "assistant_message",
          phase: "commentary",
          messageId: MessageId.make("msg-zen-completed"),
          text: `已创建任务：\n\n${REAL_MARKER}`,
          streaming: false,
        },
        1,
      ),
    ]);
    const completedZen = deriveThreadFeedPresentation(
      completedInRunningFeed,
      activeRun,
      new Set(),
      new Set(),
      activeRun.startedAt,
      false,
      undefined,
      {
        toolCallVisibility: "zen",
        revealedMessageId: null,
      },
    );
    const completedThinking = completedZen.find((entry) => entry.type === "thinking");
    expect(completedThinking?.type).toBe("thinking");
    if (completedThinking?.type === "thinking") {
      expect(completedThinking.label).toContain("核验 Compose 聊天交付");
      expect(completedThinking.label).not.toContain("\uE200");
      expect(completedThinking.label).not.toContain("genui");
      expect(completedThinking.label).not.toContain("display_automation");
      expect(completedThinking.label).not.toContain("Automation_7497aa");
      expect(completedThinking.labelSourceMarkdown).toBe(`已创建任务：\n\n${REAL_MARKER}`);
      expect(
        completedThinking.automations?.Automation_7497aa75ebe481918c0504650c7c60a8?.title,
      ).toBe("核验 Compose 聊天交付");
    }

    // Case B: Streaming commentary with both unclosed and closed automation markers under Zen mode.
    const unclosedChunk = `正在同步提醒：\n\n\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497`;
    const streamingFeed = buildThreadFeed([
      toolCreateItem,
      projected(
        {
          id: TurnItemId.make("assistant-zen-streaming"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "running",
          title: null,
          startedAt: t1,
          completedAt: null,
          updatedAt: t1,
          type: "assistant_message",
          phase: "commentary",
          messageId: MessageId.make("msg-zen-streaming"),
          text: unclosedChunk,
          streaming: true,
        },
        1,
      ),
    ]);
    const streamingZen = deriveThreadFeedPresentation(
      streamingFeed,
      activeRun,
      new Set(),
      new Set(),
      activeRun.startedAt,
      false,
      undefined,
      {
        toolCallVisibility: "zen",
        revealedMessageId: null,
      },
    );
    const streamingThinking = streamingZen.find((entry) => entry.type === "thinking");
    expect(streamingThinking?.type).toBe("thinking");
    if (streamingThinking?.type === "thinking") {
      expect(streamingThinking.label).toBe("正在同步提醒：");
      expect(streamingThinking.label).not.toContain("\uE200");
      expect(streamingThinking.label).not.toContain("display_automation");
      expect(streamingThinking.label).not.toContain("Automation_7497");
    }

    // Direct formatLiveThoughtPreview sanitization for ThreadThinkingRow live streaming atom text.
    const livePreview = formatLiveThoughtPreview(unclosedChunk);
    expect(livePreview).toBe("正在同步提醒：");
    const closedPreview = formatLiveThoughtPreview(`已创建：\n\n${REAL_MARKER}`);
    expect(closedPreview).not.toContain("\uE200");
    expect(closedPreview).not.toContain("display_automation");
    expect(closedPreview).not.toContain("Automation_7497aa");
  });

  it("isolates earlier completed message metadata from later same-run updates while a second message streams", () => {
    const weeklyMarker =
      '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_weekly_1"}}\uE201';
    const activeRun = {
      runId: run1,
      status: "running" as const,
      startedAt: "2026-12-30T11:30:00.000Z",
      completedAt: null,
      turnEnded: false,
    };

    const sameRunFeed = buildThreadFeed([
      projected(
        {
          id: TurnItemId.make("tool-create-mon"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: "create",
          startedAt: t0,
          completedAt: t0,
          updatedAt: t0,
          type: "dynamic_tool",
          toolName: "codex_apps.automations.create",
          input: {},
          output: {
            structuredContent: {
              success: true,
              automation_id: "Automation_weekly_1",
              automation: {
                id: "Automation_weekly_1",
                title: "周一晨报",
                schedule:
                  "BEGIN:VEVENT\nDTSTART;TZID=America/Los_Angeles:20261228T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT",
                default_timezone: "America/Los_Angeles",
                is_enabled: true,
                schedule_status: "active",
              },
            },
          },
        },
        0,
      ),
      projected(
        {
          id: TurnItemId.make("assistant-msg-1"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: null,
          startedAt: t0,
          completedAt: t0,
          updatedAt: t0,
          type: "assistant_message",
          phase: "commentary",
          messageId: MessageId.make("msg-mon-created"),
          text: `周一任务已创建：\n\n${weeklyMarker}`,
          streaming: false,
        },
        1,
      ),
      projected(
        {
          id: TurnItemId.make("tool-update-fri"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "completed",
          title: "update",
          startedAt: t1,
          completedAt: t1,
          updatedAt: t1,
          type: "dynamic_tool",
          toolName: "codex_apps.automations.update",
          input: {},
          output: {
            structuredContent: {
              success: true,
              automation_id: "Automation_weekly_1",
              automation: {
                id: "Automation_weekly_1",
                title: "周五晚报",
                schedule:
                  "BEGIN:VEVENT\nDTSTART;TZID=America/Los_Angeles:20261225T200000\nRRULE:FREQ=WEEKLY;BYDAY=FR\nEND:VEVENT",
                default_timezone: "America/Los_Angeles",
                is_enabled: false,
                schedule_status: "paused",
              },
            },
          },
        },
        2,
      ),
      projected(
        {
          id: TurnItemId.make("assistant-msg-2"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 4,
          status: "running",
          title: null,
          startedAt: t1,
          completedAt: null,
          updatedAt: t1,
          type: "assistant_message",
          phase: "commentary",
          messageId: MessageId.make("msg-fri-streaming"),
          text: '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_weekly',
          streaming: true,
        },
        3,
      ),
    ]);

    const zen = deriveThreadFeedPresentation(
      sameRunFeed,
      activeRun,
      new Set(),
      new Set(),
      activeRun.startedAt,
      false,
      undefined,
      {
        toolCallVisibility: "zen",
        revealedMessageId: null,
      },
    );
    const thinking = zen.find((entry) => entry.type === "thinking");
    expect(thinking?.type).toBe("thinking");
    if (thinking?.type === "thinking") {
      // Fallback preview MUST reflect msg 1 (Monday Active), NOT msg 2's later Friday Paused update.
      expect(thinking.label).toContain("周一晨报");
      expect(thinking.label).toContain("Mon");
      expect(thinking.label).toContain("Active");
      expect(thinking.label).not.toContain("周五晚报");
      expect(thinking.label).not.toContain("Paused");
      expect(thinking.labelSourceAutomations?.Automation_weekly_1?.title).toBe("周一晨报");
      expect(thinking.labelSourceAutomations?.Automation_weekly_1?.scheduleStatus).toBe("active");
      // Streaming source automations still reflect msg 2's own updated metadata for live deltas.
      expect(thinking.automations?.Automation_weekly_1?.title).toBe("周五晚报");
      expect(thinking.automations?.Automation_weekly_1?.scheduleStatus).toBe("paused");
    }

    // Blocker regression: msg 1 has NO trusted receipt, msg 2 HAS receipt for the same ID with
    // unclosed marker -> thinking.labelSourceAutomations must be explicitly empty ({}), NEVER
    // undefined/borrowing msg 2's metadata.
    const missingFirstFeed = buildThreadFeed([
      projected(
        {
          id: TurnItemId.make("assistant-no-receipt-1"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: t0,
          completedAt: t0,
          updatedAt: t0,
          type: "assistant_message",
          phase: "commentary",
          messageId: MessageId.make("msg-no-receipt-1"),
          text: `准备创建\n\n${weeklyMarker}`,
          streaming: false,
        },
        0,
      ),
      projected(
        {
          id: TurnItemId.make("tool-update-fri-2"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: "update",
          startedAt: t1,
          completedAt: t1,
          updatedAt: t1,
          type: "dynamic_tool",
          toolName: "codex_apps.automations.update",
          input: {},
          output: {
            structuredContent: {
              success: true,
              automation_id: "Automation_weekly_1",
              automation: {
                id: "Automation_weekly_1",
                title: "周五晚报",
                schedule:
                  "BEGIN:VEVENT\nDTSTART;TZID=America/Los_Angeles:20261225T200000\nRRULE:FREQ=WEEKLY;BYDAY=FR\nEND:VEVENT",
                default_timezone: "America/Los_Angeles",
                is_enabled: false,
                schedule_status: "paused",
              },
            },
          },
        },
        1,
      ),
      projected(
        {
          id: TurnItemId.make("assistant-streaming-2"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "running",
          title: null,
          startedAt: t1,
          completedAt: null,
          updatedAt: t1,
          type: "assistant_message",
          phase: "commentary",
          messageId: MessageId.make("msg-streaming-2"),
          text: '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_weekly',
          streaming: true,
        },
        2,
      ),
    ]);
    const missingFirstZen = deriveThreadFeedPresentation(
      missingFirstFeed,
      activeRun,
      new Set(),
      new Set(),
      activeRun.startedAt,
      false,
      undefined,
      {
        toolCallVisibility: "zen",
        revealedMessageId: null,
      },
    );
    const missingFirstThinking = missingFirstZen.find((entry) => entry.type === "thinking");
    expect(missingFirstThinking?.type).toBe("thinking");
    if (missingFirstThinking?.type === "thinking") {
      expect(missingFirstThinking.label).toContain("details unavailable");
      expect(missingFirstThinking.label).not.toContain("周五晚报");
      expect(missingFirstThinking.labelSourceAutomations).toEqual({});
      expect(missingFirstThinking.automations?.Automation_weekly_1?.title).toBe("周五晚报");
    }
  });
});
