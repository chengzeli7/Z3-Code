import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import type { AutomationDisplayMetadata } from "@t3tools/shared/codexGenUiAutomations";
import { readAloudSpeech } from "@t3tools/shared/read-aloud";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import zhCatalog from "../../i18n/translations/zh.json";
import {
  buildMobileAutomationCopyLabels,
  formatMobileAssistantAutomationTexts,
  resolveMobileThinkingRowLabel,
} from "./automationDisplayText";

const REAL_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497aa75ebe481918c0504650c7c60a8"}}\uE201';
const WEEKLY_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_weekly_monday"}}\uE201';
const EVERY_TWO_DAYS_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_2d"}}\uE201';

const AUTOMATIONS: Readonly<Record<string, AutomationDisplayMetadata>> = {
  Automation_7497aa75ebe481918c0504650c7c60a8: {
    id: "Automation_7497aa75ebe481918c0504650c7c60a8",
    title: "核验 Compose 聊天交付",
    schedule: "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
    defaultTimezone: "Asia/Shanghai",
    nextRunTime: "2026-12-31T08:00:00+08:00",
    isEnabled: true,
    scheduleStatus: "active",
  },
  Automation_weekly_monday: {
    id: "Automation_weekly_monday",
    title: "每周一晨报",
    schedule:
      "BEGIN:VEVENT\nDTSTART;TZID=America/Los_Angeles:20261228T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT",
    defaultTimezone: "America/Los_Angeles",
    isEnabled: true,
    scheduleStatus: "active",
  },
  Automation_2d: {
    id: "Automation_2d",
    title: "双日巡检",
    schedule:
      "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nRRULE:FREQ=DAILY;INTERVAL=2\nEND:VEVENT",
    defaultTimezone: "Asia/Shanghai",
    isEnabled: true,
    scheduleStatus: "active",
  },
};

// Test resolver translating gt-react-native's `mSource` English output into zh-CN for unit tests
// (in app builds, `useMessages()` resolves the compiled `zh.json` catalog directly).
function makeZhResolver() {
  return ((encoded: Parameters<typeof mSource>[0]) => {
    const english = String(mSource(encoded) ?? "");
    const table: Record<string, string> = {
      Automation: "自动化",
      "details unavailable": "详情暂不可用",
      Active: "已启用",
      Paused: "已暂停",
      Completed: "已完成",
      Disabled: "已停用",
      Daily: "每天",
      Weekly: "每周",
      Monthly: "每月",
      Yearly: "每年",
      "Every hour": "每小时",
    };
    if (english in table) return table[english]!;
    return english
      .replace(/^Every (\d+) days?$/, "每 $1 天")
      .replace(/^Weekly \((.+)\)$/, "每周（$1）")
      .replace(/^Next: (.+)$/, "下次执行：$1")
      .replace(/^Last run: (.+)$/, "上次执行：$1");
  }) as unknown as Parameters<typeof buildMobileAutomationCopyLabels>[0];
}

describe("mobile automation display, copy, sent-message, and read-aloud formatting", () => {
  it("sanitizes visible markdown, selection read-aloud, and copy text consistently without leaking markers or IDs", () => {
    const zhLabels = buildMobileAutomationCopyLabels(makeZhResolver(), "zh-CN");
    const raw = `明早我会核对交付结果。\n\n${REAL_MARKER}\n\n随后汇报结果。`;
    const result = formatMobileAssistantAutomationTexts(raw, AUTOMATIONS, zhLabels);

    // Visible markdown, selectable text, and selection read-aloud all consume displayMarkdown.
    for (const output of [result.displayMarkdown, result.copyText]) {
      expect(output).toContain("核验 Compose 聊天交付");
      expect(output).toContain("Asia/Shanghai");
      expect(output).toContain("已启用");
      expect(output).not.toContain("\uE200");
      expect(output).not.toContain("\uE202");
      expect(output).not.toContain("genui");
      expect(output).not.toContain("display_automation");
      expect(output).not.toContain("Automation_7497aa75ebe481918c0504650c7c60a8");
    }

    // Speech extraction on displayMarkdown contains readable task text and zero raw IDs.
    const speech = readAloudSpeech(result.displayMarkdown, false);
    expect(speech.text).toContain("核验 Compose 聊天交付");
    expect(speech.text).toContain("随后汇报结果");
    expect(speech.text).not.toContain("Automation_7497aa");
  });

  it("localizes recurring schedules in Chinese, keeps Monday accurate under UTC pinning, and handles streaming and sent-message fallback", () => {
    const zhLabels = buildMobileAutomationCopyLabels(makeZhResolver(), "zh-CN");
    const enLabels = buildMobileAutomationCopyLabels(mSource, "en-US");

    // Verify compiled zh.json mobile catalog contains the localized status and interval entries.
    const zhValues = JSON.stringify(zhCatalog);
    expect(zhValues).toContain("详情暂不可用");
    expect(zhValues).toContain("已启用");
    expect(zhValues).toContain("每 ");
    expect(zhValues).toContain("下次执行：");

    const zhEveryTwoDays = formatMobileAssistantAutomationTexts(
      EVERY_TWO_DAYS_MARKER,
      AUTOMATIONS,
      zhLabels,
    );
    expect(zhEveryTwoDays.displayMarkdown).toContain("每 2 天");
    expect(zhEveryTwoDays.displayMarkdown).toContain("已启用");
    expect(zhEveryTwoDays.displayMarkdown).not.toContain("Every 2");

    const enEveryTwoDays = formatMobileAssistantAutomationTexts(
      EVERY_TWO_DAYS_MARKER,
      AUTOMATIONS,
      enLabels,
    );
    expect(enEveryTwoDays.displayMarkdown).toContain("Every 2 days");
    expect(enEveryTwoDays.displayMarkdown).not.toContain("dais");

    const enMonday = formatMobileAssistantAutomationTexts(WEEKLY_MARKER, AUTOMATIONS, enLabels);
    expect(enMonday.displayMarkdown).toContain("Mon");
    expect(enMonday.displayMarkdown).not.toContain("Sun");

    // Unclosed streaming marker is held back cleanly on mobile.
    const streaming = formatMobileAssistantAutomationTexts(
      `正在安排。\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497`,
      AUTOMATIONS,
      zhLabels,
      { isStreaming: true },
    );
    expect(streaming.displayMarkdown).toBe("正在安排。");
    expect(streaming.copyText).toBe("正在安排。");

    // sent-message without trusted metadata degrades cleanly in Chinese.
    const sentFallback = formatMobileAssistantAutomationTexts(
      `提醒已设置。\n\n${REAL_MARKER}`,
      undefined,
      zhLabels,
    );
    expect(sentFallback.displayMarkdown).toContain("详情暂不可用");
    expect(sentFallback.copyText).not.toContain("Automation_7497aa");

    // Code block example remains untouched.
    const codeExample = `\`\`\`json\n${REAL_MARKER}\n\`\`\``;
    const codeResult = formatMobileAssistantAutomationTexts(codeExample, AUTOMATIONS, zhLabels);
    expect(codeResult.displayMarkdown).toBe(codeExample);
  });

  it("sanitizes mobile Zen thinking row labels and accessibility labels for streaming and completed replies", () => {
    const zhLabels = buildMobileAutomationCopyLabels(makeZhResolver(), "zh-CN");

    // Streaming commentary with an unclosed marker strips the marker tail.
    const unclosedLabel = resolveMobileThinkingRowLabel({
      liveText: `正在核对交付：\n\n\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497`,
      defaultThinkingLabel: "Thinking",
      automations: AUTOMATIONS,
      labels: zhLabels,
    });
    expect(unclosedLabel).toBe("正在核对交付：");
    expect(unclosedLabel).not.toContain("\uE200");
    expect(unclosedLabel).not.toContain("Automation_7497");

    // Streaming commentary with only an unclosed marker falls back cleanly to default Thinking label.
    const markerOnlyLabel = resolveMobileThinkingRowLabel({
      liveText: `\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497`,
      defaultThinkingLabel: "Thinking",
      automations: AUTOMATIONS,
      labels: zhLabels,
    });
    expect(markerOnlyLabel).toBe("Thinking");

    // Streaming commentary with a completed marker formats localized title/status and hides raw ID.
    const completedStreamLabel = resolveMobileThinkingRowLabel({
      liveText: `已创建任务：\n\n${REAL_MARKER}`,
      defaultThinkingLabel: "Thinking",
      automations: AUTOMATIONS,
      labels: zhLabels,
    });
    expect(completedStreamLabel).toContain("核验 Compose 聊天交付");
    expect(completedStreamLabel).toContain("已启用");
    expect(completedStreamLabel).not.toContain("\uE200");
    expect(completedStreamLabel).not.toContain("display_automation");
    expect(completedStreamLabel).not.toContain("Automation_7497aa");

    // Defensively sanitizes fallbackLabel even if a caller passes raw marker text.
    const rawFallbackLabel = resolveMobileThinkingRowLabel({
      liveText: null,
      fallbackLabel: `已完成：\n\n${REAL_MARKER}`,
      defaultThinkingLabel: "Thinking",
      automations: AUTOMATIONS,
      labels: zhLabels,
    });
    expect(rawFallbackLabel).toContain("核验 Compose 聊天交付");
    expect(rawFallbackLabel).not.toContain("Automation_7497aa");

    // End-to-end Zen transition: streaming -> completed while run stays active preserves zh/en
    // localization AND weekday (BYDAY=MO) instead of degrading to English "Weekly · Active".
    const enLabels = buildMobileAutomationCopyLabels(mSource, "en-US");
    const weeklyStreamingZh = resolveMobileThinkingRowLabel({
      liveText: `已设置周期任务：\n\n${WEEKLY_MARKER}`,
      fallbackLabel: "每周一晨报 (Weekly · Active)",
      defaultThinkingLabel: "Thinking",
      automations: AUTOMATIONS,
      labels: zhLabels,
    });
    expect(weeklyStreamingZh).toContain("每周（周一）");
    expect(weeklyStreamingZh).toContain("已启用");

    const weeklyCompletedZh = resolveMobileThinkingRowLabel({
      liveText: null,
      fallbackLabel: "每周一晨报 (Weekly (Mon) (America/Los_Angeles) · Active)",
      labelSourceMarkdown: `已设置周期任务：\n\n${WEEKLY_MARKER}`,
      defaultThinkingLabel: "Thinking",
      automations: AUTOMATIONS,
      labels: zhLabels,
    });
    expect(weeklyCompletedZh).toBe(weeklyStreamingZh);
    expect(weeklyCompletedZh).toContain("每周（周一）");
    expect(weeklyCompletedZh).toContain("已启用");
    expect(weeklyCompletedZh).not.toContain("Weekly");
    expect(weeklyCompletedZh).not.toContain("Automation_weekly_monday");

    const weeklyCompletedEn = resolveMobileThinkingRowLabel({
      liveText: null,
      fallbackLabel: "每周一晨报 (Weekly (Mon) (America/Los_Angeles) · Active)",
      labelSourceMarkdown: `已设置周期任务：\n\n${WEEKLY_MARKER}`,
      defaultThinkingLabel: "Thinking",
      automations: AUTOMATIONS,
      labels: enLabels,
    });
    expect(weeklyCompletedEn).toContain("Weekly (Mon)");
    expect(weeklyCompletedEn).toContain("Active");
    expect(weeklyCompletedEn).not.toContain("Automation_weekly_monday");

    // Same-run two-message isolation: while msg 2 has an unclosed marker with updated Friday/Paused
    // metadata, fallback preview MUST stay msg 1's Monday/Active metadata until msg 2 emits visible text.
    const fridayPaused: Readonly<Record<string, AutomationDisplayMetadata>> = {
      Automation_weekly_monday: {
        id: "Automation_weekly_monday",
        title: "周五晚报",
        schedule:
          "BEGIN:VEVENT\nDTSTART;TZID=America/Los_Angeles:20261225T200000\nRRULE:FREQ=WEEKLY;BYDAY=FR\nEND:VEVENT",
        defaultTimezone: "America/Los_Angeles",
        isEnabled: false,
        scheduleStatus: "paused",
      },
    };
    const isolatedWhileMsg2Unclosed = resolveMobileThinkingRowLabel({
      liveText: '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_weekly',
      fallbackLabel: "周一任务已创建： 每周一晨报 (Weekly (Mon) (America/Los_Angeles) · Active)",
      labelSourceMarkdown: `周一任务已创建：\n\n${WEEKLY_MARKER}`,
      labelSourceAutomations: AUTOMATIONS,
      automations: fridayPaused,
      defaultThinkingLabel: "Thinking",
      labels: zhLabels,
    });
    expect(isolatedWhileMsg2Unclosed).toContain("每周一晨报");
    expect(isolatedWhileMsg2Unclosed).toContain("每周（周一）");
    expect(isolatedWhileMsg2Unclosed).toContain("已启用");
    expect(isolatedWhileMsg2Unclosed).not.toContain("周五晚报");
    expect(isolatedWhileMsg2Unclosed).not.toContain("已暂停");

    // Once msg 2 completes its own marker, liveLabel uses msg 2's Friday/Paused metadata.
    const switchedWhenMsg2Closed = resolveMobileThinkingRowLabel({
      liveText: `已暂停并改期：\n\n${WEEKLY_MARKER}`,
      fallbackLabel: "周一任务已创建： 每周一晨报 (Weekly (Mon) (America/Los_Angeles) · Active)",
      labelSourceMarkdown: `周一任务已创建：\n\n${WEEKLY_MARKER}`,
      labelSourceAutomations: AUTOMATIONS,
      automations: fridayPaused,
      defaultThinkingLabel: "Thinking",
      labels: zhLabels,
    });
    expect(switchedWhenMsg2Closed).toContain("周五晚报");
    expect(switchedWhenMsg2Closed).toContain("每周（周五）");
    expect(switchedWhenMsg2Closed).toContain("已暂停");

    // End-to-end real Feed -> resolveMobileThinkingRowLabel: msg 1 has NO receipt while msg 2 has
    // a receipt for the same ID and streams unclosed chunks. Every unclosed prefix must stay
    // safely degraded ("详情暂不可用") and only switch to msg 2 once msg 2's marker closes.
    const threadId = ThreadId.make("thread-zen-missing-first");
    const runId = RunId.make("run-zen-1");
    const nodeId = NodeId.make("node-zen-1");
    const t0 = DateTime.makeUnsafe("2026-12-30T11:30:00.000Z");
    const t1 = DateTime.makeUnsafe("2026-12-30T11:31:00.000Z");
    const wrap = (
      item: OrchestrationV2TurnItem,
      position: number,
    ): OrchestrationV2ProjectedTurnItem => ({
      position,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    });
    const fullMsg2 = `已更新：\n\n${WEEKLY_MARKER}`;
    const feed = buildThreadFeed([
      wrap(
        {
          id: TurnItemId.make("zen-msg-1"),
          threadId,
          runId,
          nodeId,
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
          messageId: MessageId.make("zen-msg-1"),
          text: `准备创建\n\n${WEEKLY_MARKER}`,
          streaming: false,
        },
        0,
      ),
      wrap(
        {
          id: TurnItemId.make("zen-tool-2"),
          threadId,
          runId,
          nodeId,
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
              automation_id: "Automation_weekly_monday",
              automation: {
                id: "Automation_weekly_monday",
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
      wrap(
        {
          id: TurnItemId.make("zen-msg-2"),
          threadId,
          runId,
          nodeId,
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
          messageId: MessageId.make("zen-msg-2"),
          text: WEEKLY_MARKER.slice(0, 1),
          streaming: true,
        },
        2,
      ),
    ]);
    const activeRun = {
      runId,
      status: "running" as const,
      startedAt: "2026-12-30T11:30:00.000Z",
      completedAt: null,
      turnEnded: false,
    };
    const presented = deriveThreadFeedPresentation(
      feed,
      activeRun,
      new Set(),
      new Set(),
      activeRun.startedAt,
      false,
      undefined,
      { toolCallVisibility: "zen", revealedMessageId: null },
    );
    const thinking = presented.find((entry) => entry.type === "thinking");
    expect(thinking?.type).toBe("thinking");
    if (thinking?.type === "thinking") {
      // Every unclosed prefix of a marker-only second message must stay degraded on msg 1.
      for (let len = 1; len < WEEKLY_MARKER.length; len += 1) {
        const chunk = WEEKLY_MARKER.slice(0, len);
        const shown = resolveMobileThinkingRowLabel({
          liveText: chunk,
          fallbackLabel: thinking.label,
          labelSourceMarkdown: thinking.labelSourceMarkdown,
          labelSourceAutomations: thinking.labelSourceAutomations,
          automations: thinking.automations,
          defaultThinkingLabel: "Thinking",
          labels: zhLabels,
        });
        expect(shown).toContain("详情暂不可用");
        expect(shown).not.toContain("周五晚报");
        expect(shown).not.toContain("已暂停");
        expect(shown).not.toContain("\uE200");
        expect(shown).not.toContain("Automation_weekly_monday");
      }

      // Even if a caller omits labelSourceAutomations while liveText is present, never borrow automations.
      const omittedDuringStream = resolveMobileThinkingRowLabel({
        liveText: WEEKLY_MARKER.slice(0, 20),
        fallbackLabel: thinking.label,
        labelSourceMarkdown: thinking.labelSourceMarkdown,
        automations: thinking.automations,
        defaultThinkingLabel: "Thinking",
        labels: zhLabels,
      });
      expect(omittedDuringStream).toContain("详情暂不可用");
      expect(omittedDuringStream).not.toContain("周五晚报");

      // Once msg 2 closes its marker, display switches cleanly to msg 2's Friday/Paused metadata.
      const closed = resolveMobileThinkingRowLabel({
        liveText: fullMsg2,
        fallbackLabel: thinking.label,
        labelSourceMarkdown: thinking.labelSourceMarkdown,
        labelSourceAutomations: thinking.labelSourceAutomations,
        automations: thinking.automations,
        defaultThinkingLabel: "Thinking",
        labels: zhLabels,
      });
      expect(closed).toContain("周五晚报");
      expect(closed).toContain("每周（周五）");
      expect(closed).toContain("已暂停");
      expect(closed).not.toContain("Automation_weekly_monday");
    }

    // Both messages missing metadata stays safely degraded before, during, and after.
    const bothMissing = resolveMobileThinkingRowLabel({
      liveText: WEEKLY_MARKER.slice(0, 15),
      fallbackLabel: "准备创建 自动化 (详情暂不可用)",
      labelSourceMarkdown: `准备创建\n\n${WEEKLY_MARKER}`,
      labelSourceAutomations: {},
      automations: undefined,
      defaultThinkingLabel: "Thinking",
      labels: zhLabels,
    });
    expect(bothMissing).toContain("详情暂不可用");
    expect(bothMissing).not.toContain("\uE200");
  });
});
