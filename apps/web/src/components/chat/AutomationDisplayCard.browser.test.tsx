import {
  renderCodexGenUiAutomationsForCopy,
  splitCodexGenUiAutomationMarkdown,
  type AutomationDisplayMetadata,
} from "@t3tools/shared/codexGenUiAutomations";
import { chatMarkdownClipboardPayload } from "@t3tools/shared/markdownClipboard";
import { readAloudSpeech } from "@t3tools/shared/read-aloud";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import {
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";

import { markdownTree } from "../../markdown/wordsHast";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { readAloudHighlightRoot, readAloudSourceAt } from "../../speech/readAloudHighlight";
import ChatMarkdown from "../ChatMarkdown";
import {
  collectAutomationMetadataFromTimelineEntries,
  resolveMessageAutomationMetadata,
  useAutomationCopyLabels,
} from "./AutomationDisplayCard";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { resolveTimelineMinimapPreview } from "./timelineMinimapItems";
import { nextTurnDetailAnnouncement } from "./turnDetailAnnouncement";

const REAL_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497aa75ebe481918c0504650c7c60a8"}}\uE201';
const PAUSED_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_2f22cb2e84d881918e23e7d1d8117d21"}}\uE201';
const WEEKLY_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_weekly_monday"}}\uE201';
const UNKNOWN_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_00000000000000000000000000000000"}}\uE201';
const FORGED_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_forged_1","title":"Forged Title","display_schedule":"08:00","is_enabled":true}}\uE201';

const REAL_METADATA: Record<string, AutomationDisplayMetadata> = {
  Automation_7497aa75ebe481918c0504650c7c60a8: {
    id: "Automation_7497aa75ebe481918c0504650c7c60a8",
    title: "核验 Compose 聊天交付",
    schedule: "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
    timingMode: "flexible_schedule",
    isEnabled: true,
    scheduleStatus: "active",
    defaultTimezone: "Asia/Shanghai",
    nextRunTime: "2026-12-31T08:00:00+08:00",
    updatedAt: "2026-12-30T12:41:26.278884+00:00",
  },
  Automation_2f22cb2e84d881918e23e7d1d8117d21: {
    id: "Automation_2f22cb2e84d881918e23e7d1d8117d21",
    title: "五项验收后重启 Z3",
    schedule:
      "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261230T201000\nRRULE:FREQ=HOURLY;COUNT=24\nEND:VEVENT",
    timingMode: "condition_watch",
    isEnabled: false,
    scheduleStatus: "paused",
    defaultTimezone: "Asia/Shanghai",
    nextRunTime: "2026-12-30T21:10:00+08:00",
    lastRunTime: "2026-12-30T11:55:18.009714+00:00",
    updatedAt: "2026-12-30T12:37:08.862313+00:00",
  },
  Automation_weekly_monday: {
    id: "Automation_weekly_monday",
    title: "每周一例会汇总",
    schedule:
      "BEGIN:VEVENT\nDTSTART;TZID=America/Los_Angeles:20261228T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT",
    isEnabled: true,
    scheduleStatus: "active",
    defaultTimezone: "America/Los_Angeles",
  },
};

const REAL_MANAGER_REPLY = `今晚由 Compose 专项会话 全权负责，已启动开发。

- **模型**：Astra XHigh + Priority 倍速，已回读确认。
- **交付**：完成独审、真机复验，将最终版本装到手机上。

明早我会核对交付结果，未完成的项目和性能差距会明确列出，不拿单测通过代替实际验收。

${REAL_MARKER}`;

const USER_MESSAGE_EXTENSIONS = { userMessage: true } as const;

describe("AutomationDisplayCard in ChatMarkdown", () => {
  it("renders real manager assistant message with readable automation card in zh locale and hides all raw control tokens", async () => {
    document.documentElement.classList.add("dark");
    try {
      await using screen = await render(
        <div
          data-manager-chat=""
          className="bg-background p-6 text-foreground"
          style={{ width: 640 }}
        >
          <div data-message-role="assistant">
            <div data-thread-find-text="true">
              <ChatMarkdown
                text={REAL_MANAGER_REPLY}
                renderAutomations
                automationMetadata={REAL_METADATA}
                timestampFormat="24-hour"
                cwd={undefined}
              />
            </div>
          </div>
        </div>,
        { locale: "zh" },
      );

      const card = screen.container.querySelector<HTMLElement>(
        "[data-chat-markdown-automation-card]",
      );
      expect(card).not.toBeNull();
      expect(card?.dataset.automationResolved).toBe("true");
      expect(card?.dataset.automationStatus).toBe("active");

      const visibleText = screen.container.textContent ?? "";
      expect(visibleText).toContain("核验 Compose 聊天交付");
      expect(visibleText).toContain("12/31 08:00");
      expect(visibleText).toContain("Asia/Shanghai");
      expect(visibleText).toContain("已启用");
      expect(visibleText).not.toContain("\uE200");
      expect(visibleText).not.toContain("\uE201");
      expect(visibleText).not.toContain("\uE202");
      expect(visibleText).not.toContain("genui");
      expect(visibleText).not.toContain("display_automation");
      expect(visibleText).not.toContain("Automation_7497aa75ebe481918c0504650c7c60a8");
      expect(card?.querySelectorAll("button").length).toBe(0);

      const copyAttr = card?.getAttribute("data-markdown-copy") ?? "";
      expect(copyAttr).toContain("核验 Compose 聊天交付");
      expect(copyAttr).toContain("12/31 08:00");
      expect(copyAttr).not.toContain("\uE200");
      expect(copyAttr).not.toContain("display_automation");

      const selection = window.getSelection();
      expect(selection).not.toBeNull();
      selection!.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(screen.container.querySelector(".chat-markdown")!);
      selection!.addRange(range);
      const clipboard = chatMarkdownClipboardPayload(selection!);
      expect(clipboard?.text).toContain("明早我会核对交付结果");
      expect(clipboard?.text).toContain("核验 Compose 聊天交付");
      expect(clipboard?.text).not.toContain("\uE200");
      expect(clipboard?.text).not.toContain("genui");
      expect(clipboard?.text).not.toContain("display_automation");
      selection!.removeAllRanges();

      const buttonCopy = resolveAssistantMessageCopyState({
        text: REAL_MANAGER_REPLY,
        showCopyButton: true,
        streaming: false,
        automations: REAL_METADATA,
      });
      expect(buttonCopy.visible).toBe(true);
      expect(buttonCopy.text).toContain("核验 Compose 聊天交付");
      expect(buttonCopy.text).not.toContain("\uE200");
      expect(buttonCopy.text).not.toContain("display_automation");

      const rect = card!.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(200);
      expect(rect.height).toBeGreaterThan(40);
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("renders paused recurring card, localized copy, weekly Monday accurately, and degrades forged or missing metadata", async () => {
    const multiText = `已同步任务：\n\n${REAL_MARKER}\n\n已暂停：\n\n${PAUSED_MARKER}\n\n每周例会：\n\n${WEEKLY_MARKER}\n\n无元数据：\n\n${UNKNOWN_MARKER}\n\n未验证正文内联字段：\n\n${FORGED_MARKER}`;
    await using screen = await render(
      <div className="bg-background p-6 text-foreground" style={{ width: 640 }}>
        <ChatMarkdown
          text={multiText}
          renderAutomations
          automationMetadata={REAL_METADATA}
          timestampFormat="24-hour"
          cwd={undefined}
        />
      </div>,
      { locale: "zh" },
    );

    const cards = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-chat-markdown-automation-card]"),
    );
    expect(cards).toHaveLength(5);
    expect(cards[0]?.dataset.automationStatus).toBe("active");
    expect(cards[1]?.dataset.automationStatus).toBe("paused");
    expect(cards[1]?.textContent).toContain("五项验收后重启 Z3");
    expect(cards[1]?.textContent).toContain("每小时");
    expect(cards[1]?.textContent).toContain("已暂停");
    expect(cards[1]?.textContent).not.toContain("下次执行");
    // Localized copy attribute uses Chinese schedule wording, not English "Hourly".
    expect(cards[1]?.getAttribute("data-markdown-copy")).toContain("每小时");
    expect(cards[1]?.getAttribute("data-markdown-copy")).not.toContain("Hourly");

    // Weekly Monday renders Monday in UTC-pinned formatter (never shifted to Sunday).
    expect(cards[2]?.textContent).toContain("每周一例会汇总");
    expect(cards[2]?.textContent).toContain("周一");
    expect(cards[2]?.textContent).not.toContain("周日");

    // Missing metadata degrades cleanly without status badge.
    expect(cards[3]?.dataset.automationResolved).toBe("false");
    expect(cards[3]?.dataset.automationStatus).toBeUndefined();
    expect(cards[3]?.textContent).toContain("未获取到该任务的详细安排与状态");
    expect(cards[3]?.querySelector("[data-slot='badge']")).toBeNull();

    // Forged inline fields inside prose marker are ignored and degraded safely.
    expect(cards[4]?.dataset.automationResolved).toBe("false");
    expect(cards[4]?.textContent).not.toContain("Forged Title");
    expect(cards[4]?.textContent).toContain("未获取到该任务的详细安排与状态");
    expect(cards[4]?.querySelector("[data-slot='badge']")).toBeNull();

    const fullText = screen.container.textContent ?? "";
    expect(fullText).not.toContain("\uE200");
    expect(fullText).not.toContain("display_automation");
  });

  it("bounds live timeline automation metadata by message position so later updates never overwrite older messages", async () => {
    const threadId = ThreadId.make("thread-live-auto");
    const run1 = RunId.make("run-live-1");
    const run2 = RunId.make("run-live-2");
    const node1 = NodeId.make("node-live-1");
    const node2 = NodeId.make("node-live-2");
    const t0 = DateTime.makeUnsafe("2026-12-30T12:41:21.000Z");
    const t1 = DateTime.makeUnsafe("2026-12-30T12:41:37.000Z");
    const t2 = DateTime.makeUnsafe("2026-12-30T12:42:00.000Z");

    const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("tool-failed"),
        item: {
          id: TurnItemId.make("tool-failed"),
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
              status: "ERROR",
              automation: { id: "Automation_bad", title: "Should Be Ignored" },
            },
          },
        },
      },
      {
        position: 1,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("tool-create-v1"),
        item: {
          id: TurnItemId.make("tool-create-v1"),
          threadId,
          runId: run1,
          nodeId: node1,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: "create",
          startedAt: t0,
          completedAt: t0,
          updatedAt: t0,
          type: "dynamic_tool",
          toolName: "codex_apps.automations.create",
          input: {},
          output: compactDynamicToolOutput(
            JSON.stringify({
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    structuredContent: {
                      success: true,
                      automation_id: "Automation_7497aa75ebe481918c0504650c7c60a8",
                      automation: {
                        id: "Automation_7497aa75ebe481918c0504650c7c60a8",
                        title: "核验 Compose 聊天交付",
                        schedule:
                          "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
                        is_enabled: true,
                        schedule_status: "active",
                        default_timezone: "Asia/Shanghai",
                        next_run_time: "2026-12-31T08:00:00+08:00",
                      },
                    },
                  }),
                },
              ],
            }),
            "codex_apps.automations.create",
          ),
        },
      },
      {
        position: 2,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("assistant-live-1"),
        item: {
          id: TurnItemId.make("assistant-live-1"),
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
          messageId: MessageId.make("msg-live-1"),
          text: `已创建。\n\n${REAL_MARKER}`,
          streaming: false,
        },
      },
      {
        position: 3,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("tool-update-v2"),
        item: {
          id: TurnItemId.make("tool-update-v2"),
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
                title: "已改名的后续任务",
                is_enabled: false,
                schedule_status: "paused",
              },
            },
          },
        },
      },
      {
        position: 4,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("assistant-live-2"),
        item: {
          id: TurnItemId.make("assistant-live-2"),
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
          messageId: MessageId.make("msg-live-2"),
          text: `已更新。\n\n${REAL_MARKER}`,
          streaming: false,
        },
      },
    ];

    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems,
      optimisticMessages: [],
      attempts: [],
      nodes: [],
      plans: [],
    });
    const index = collectAutomationMetadataFromTimelineEntries(entries);
    const resolvedFirst = resolveMessageAutomationMetadata(undefined, index, run1, "msg-live-1");
    const resolvedSecond = resolveMessageAutomationMetadata(undefined, index, run2, "msg-live-2");
    expect(resolvedFirst?.Automation_7497aa75ebe481918c0504650c7c60a8?.title).toBe(
      "核验 Compose 聊天交付",
    );
    expect(resolvedFirst?.Automation_bad).toBeUndefined();
    expect(resolvedSecond?.Automation_7497aa75ebe481918c0504650c7c60a8?.title).toBe(
      "已改名的后续任务",
    );

    await using screen = await render(
      <ChatMarkdown
        text={`已创建。\n\n${REAL_MARKER}`}
        renderAutomations
        automationMetadata={resolvedFirst}
        timestampFormat="24-hour"
        cwd={undefined}
      />,
      { locale: "zh" },
    );
    expect(screen.container.textContent).toContain("核验 Compose 聊天交付");
    expect(screen.container.textContent).not.toContain("已改名的后续任务");
    expect(screen.container.textContent).not.toContain("display_automation");
  });

  it("prevents raw control markers from flashing across streaming chunks and renders card upon completion", async () => {
    const prefix = "已创建提醒：\n\n";
    const full = `${prefix}${REAL_MARKER}`;
    const chunks = [
      `${prefix}\uE200`,
      `${prefix}\uE200gen`,
      `${prefix}\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497aa`,
      `${prefix}\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497aa75ebe481918c0504650c7c60a8"}}`,
    ];

    await using screen = await render(
      <ChatMarkdown
        text={chunks[0]!}
        renderAutomations
        automationMetadata={REAL_METADATA}
        isStreaming
        streamingId="stream-auto-1"
        cwd={undefined}
      />,
      { locale: "zh" },
    );

    for (const chunk of chunks) {
      await screen.rerender(
        <ChatMarkdown
          text={chunk}
          renderAutomations
          automationMetadata={REAL_METADATA}
          isStreaming
          streamingId="stream-auto-1"
          cwd={undefined}
        />,
      );
      const text = screen.container.textContent ?? "";
      expect(text).toContain("已创建提醒");
      expect(text).not.toContain("\uE200");
      expect(text).not.toContain("\uE202");
      expect(text).not.toContain("genui");
      expect(text).not.toContain("display_automation");
      expect(screen.container.querySelector("[data-chat-markdown-automation-card]")).toBeNull();
    }

    await screen.rerender(
      <ChatMarkdown
        text={full}
        renderAutomations
        automationMetadata={REAL_METADATA}
        isStreaming={false}
        streamingId="stream-auto-1"
        cwd={undefined}
      />,
    );
    const card = screen.container.querySelector<HTMLElement>(
      "[data-chat-markdown-automation-card]",
    );
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("核验 Compose 聊天交付");
  });

  it("never transforms markers in code blocks, inline code, user messages, or malformed text, and protects minimap and screen-reader announcements", async () => {
    const codeAndMalformed = `代码块：\n\`\`\`json\n${REAL_MARKER}\n\`\`\`\n\n行内代码：\`${REAL_MARKER}\`\n\n畸形文本：\uE200genui\uE202{invalid}\uE201`;
    await using assistantScreen = await render(
      <ChatMarkdown
        text={codeAndMalformed}
        renderAutomations
        automationMetadata={REAL_METADATA}
        cwd={undefined}
      />,
      { locale: "zh" },
    );
    expect(
      assistantScreen.container.querySelector("[data-chat-markdown-automation-card]"),
    ).toBeNull();
    expect(assistantScreen.container.textContent).toContain("display_automation");

    await using userScreen = await render(
      <ChatMarkdown
        text={REAL_MARKER}
        extensions={USER_MESSAGE_EXTENSIONS}
        automationMetadata={REAL_METADATA}
        cwd={undefined}
      />,
      { locale: "zh" },
    );
    expect(userScreen.container.querySelector("[data-chat-markdown-automation-card]")).toBeNull();
    expect(userScreen.container.textContent).toContain("display_automation");

    // Minimap leaves user-pasted marker untouched and sanitizes assistant marker crossing 1,500 chars.
    const longAssistant = `${"a".repeat(1480)} ${REAL_MARKER}`;
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: REAL_MARKER,
      assistantText: longAssistant,
    });
    expect(preview?.userText).toContain("display_automation");
    expect(preview?.assistantText).not.toContain("\uE200");
    expect(preview?.assistantText).not.toContain("display_automation");
    expect(preview?.assistantText).not.toContain("Automation_7497aa");

    // Screen-reader announcement sanitizes assistant marker crossing 2,000 chars.
    const longAnnouncement = `${"b".repeat(1980)} ${REAL_MARKER}`;
    const announced = nextTurnDetailAnnouncement(
      { activity: null, messages: new Map([["m1", false]]), tailId: "m1" },
      {
        level: "messages",
        status: "working",
        activity: null,
        tailId: "m1",
        messages: [{ id: "m1", text: longAnnouncement, finished: true, fresh: false }],
      },
    );
    expect(announced.messages).toHaveLength(1);
    expect(announced.messages[0]).not.toContain("\uE200");
    expect(announced.messages[0]).not.toContain("display_automation");
    expect(announced.messages[0]).not.toContain("Automation_7497aa");

    // Unclosed streaming marker is stripped from minimap and screen-reader previews while user paste stays literal.
    const unclosedStreaming = `正在确认。\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497`;
    const streamingPreview = resolveTimelineMinimapPreview({
      id: "turn-streaming",
      rowIndex: 1,
      userText: unclosedStreaming,
      assistantText: unclosedStreaming,
    });
    expect(streamingPreview?.userText).toContain("display_automation");
    expect(streamingPreview?.assistantText).toBe("正在确认。");

    // Words parity: paragraph immediately followed by blockquote indented code, lazy blockquote
    // continuation, and list-nested blockquote indented code all match Words rendering semantics.
    const paraBqCode = `Normal paragraph\n>     ${REAL_MARKER}`;
    expect(JSON.stringify(markdownTree(paraBqCode))).toContain('"tagName":"code"');
    expect(splitCodexGenUiAutomationMarkdown(paraBqCode)).toEqual([
      { kind: "markdown", markdown: paraBqCode, sourceOffset: 0 },
    ]);

    const lazyBqCont = `> Outer\ncontinued\n>     ${REAL_MARKER}`;
    expect(JSON.stringify(markdownTree(lazyBqCont))).not.toContain('"tagName":"code"');
    expect(
      splitCodexGenUiAutomationMarkdown(lazyBqCont).some(
        (segment) => segment.kind === "display_automation",
      ),
    ).toBe(true);
    const lazyPreview = resolveTimelineMinimapPreview({
      id: "turn-lazy-bq",
      rowIndex: 2,
      userText: "hi",
      assistantText: lazyBqCont,
    });
    expect(lazyPreview?.assistantText).not.toContain("\uE200");
    expect(lazyPreview?.assistantText).not.toContain("display_automation");
    expect(lazyPreview?.assistantText).not.toContain("Automation_7497aa");

    const listBqCode = `- >     ${REAL_MARKER}`;
    expect(JSON.stringify(markdownTree(listBqCode))).toContain('"tagName":"code"');
    expect(splitCodexGenUiAutomationMarkdown(listBqCode)).toEqual([
      { kind: "markdown", markdown: listBqCode, sourceOffset: 0 },
    ]);
  });

  it("aligns DOM speech offsets and selection read-aloud start offset with sanitized readableText after automation cards", async () => {
    const raw = `Intro before card.\n\n${REAL_MARKER}\n\n- Second item after card.\n\nClosing note after list.`;
    const shortMeta: Readonly<Record<string, AutomationDisplayMetadata>> = {
      Automation_7497aa75ebe481918c0504650c7c60a8: {
        id: "Automation_7497aa75ebe481918c0504650c7c60a8",
        title: "Task",
        isEnabled: true,
        scheduleStatus: "active",
      },
    };
    const readAloudId = "test-thread:msg-read-aloud-offset";
    let capturedReadableText = "";

    function ReadAloudHarness() {
      const labels = useAutomationCopyLabels("24-hour");
      capturedReadableText = renderCodexGenUiAutomationsForCopy(raw, shortMeta, labels);
      return (
        <div ref={readAloudHighlightRoot(readAloudId)}>
          <ChatMarkdown
            text={raw}
            renderAutomations
            automationMetadata={shortMeta}
            timestampFormat="24-hour"
            cwd={undefined}
          />
        </div>
      );
    }

    await using screen = await render(<ReadAloudHarness />, { locale: "en" });

    // Confirm readableText is significantly shorter than raw markdown (reproducing the 46 vs 96 offset failure).
    expect(capturedReadableText.length).toBeLessThan(raw.length - 40);
    expect(capturedReadableText).toContain("Task (Active)");
    expect(capturedReadableText).not.toContain("Automation_7497aa");

    const listItem = screen.container.querySelector<HTMLElement>("li");
    expect(listItem).not.toBeNull();
    const expectedListStart = capturedReadableText.indexOf("- Second item after card.");
    expect(expectedListStart).toBeGreaterThan(0);
    expect(Number(listItem?.dataset.speechStart)).toBe(expectedListStart);

    // Select "Second item after card." in the real browser DOM and verify readAloudSourceAt returns a valid offset inside readableText.
    const liTextNode = listItem?.firstChild;
    expect(liTextNode).toBeInstanceOf(Text);
    const selection = window.getSelection();
    const domRange = document.createRange();
    domRange.setStart(liTextNode!, 0);
    domRange.setEnd(liTextNode!, (liTextNode as Text).data.length);
    selection?.removeAllRanges();
    selection?.addRange(domRange);

    const from = readAloudSourceAt(readAloudId, capturedReadableText, liTextNode!, 0);
    expect(from).not.toBeNull();
    expect(from!).toBeGreaterThanOrEqual(expectedListStart);
    expect(from!).toBeLessThan(capturedReadableText.length);
    expect(capturedReadableText.slice(from!).trimStart()).toMatch(/^[- ]*Second item after card\./);

    // Verify readAloudSpeech produces spoken text covering that offset (confirming playback starts cleanly).
    const speech = readAloudSpeech(capturedReadableText, false);
    const matchingBlock = speech.blocks.find(
      (block) => block.sourceEnd > from! && block.sourceStart <= from! + 4,
    );
    expect(matchingBlock).toBeDefined();
    expect(speech.text.slice(matchingBlock!.spokenStart, matchingBlock!.spokenEnd)).toContain(
      "Second item after card",
    );
    expect(speech.text).not.toContain("display_automation");
    expect(speech.text).not.toContain("Automation_7497aa");

    // Also verify selecting across the card + trailing list item copies clean text with no raw marker or ID.
    const root = screen.container.querySelector<HTMLElement>(".chat-markdown")!;
    const fullRange = document.createRange();
    fullRange.selectNodeContents(root);
    selection?.removeAllRanges();
    selection?.addRange(fullRange);
    const copied = chatMarkdownClipboardPayload(selection!);
    expect(copied?.text).toContain("Task (Active)");
    expect(copied?.text).toContain("Second item after card.");
    expect(copied?.text).not.toContain("\uE200");
    expect(copied?.text).not.toContain("display_automation");
    expect(copied?.text).not.toContain("Automation_7497aa");
  });
});
