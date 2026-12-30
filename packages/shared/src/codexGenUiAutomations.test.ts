import { describe, expect, it } from "vite-plus/test";

import {
  extractAutomationsFromToolOutput,
  extractCodexGenUiAutomationIds,
  formatAutomationDisplayCopyText,
  isCodexAutomationToolName,
  parseAutomationVEventSchedule,
  renderCodexGenUiAutomationsForCopy,
  resolveAutomationDisplayStatus,
  splitCodexGenUiAutomationMarkdown,
} from "./codexGenUiAutomations.ts";
import { renderCodexDirectivesForCopy } from "./codexMarkdownDirectives.ts";
import { automationsFromToolItem, compactDynamicToolOutput } from "./toolOutput.ts";

const REAL_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497aa75ebe481918c0504650c7c60a8"}}\uE201';
const SECOND_REAL_MARKER =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_2f22cb2e84d881918e23e7d1d8117d21"}}\uE201';

const REAL_CREATE_OUTPUT = {
  meta: null,
  content: [],
  structuredContent: {
    success: true,
    automation_id: "Automation_7497aa75ebe481918c0504650c7c60a8",
    message: "Automation created.",
    automation: {
      id: "Automation_7497aa75ebe481918c0504650c7c60a8",
      team_id: null,
      title: "核验 Compose 聊天交付",
      prompt: "INTERNAL SECRET PROMPT SHOULD NEVER BE KEPT ON WIRE",
      schedule: "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
      timing_mode: "flexible_schedule",
      display_schedule: null,
      is_enabled: true,
      schedule_status: "active",
      thread_mode: "existing_chat",
      conversation_id: "secret-conv-id",
      default_timezone: "Asia/Shanghai",
      next_run_time: "2026-12-31T08:00:00+08:00",
      last_run_time: null,
      updated_at: "2026-12-30T12:41:26.278884+00:00",
      environment_selection: "inherited",
      environments: null,
    },
    assistant_response_guidance: "Do NOT mention the automation id to the user.",
  },
  isError: false,
};

const REAL_PEEK_OUTPUT = {
  meta: null,
  content: [],
  structuredContent: {
    message: "Found 2 automations.",
    automations: [
      REAL_CREATE_OUTPUT.structuredContent.automation,
      {
        id: "Automation_2f22cb2e84d881918e23e7d1d8117d21",
        team_id: null,
        title: "五项验收后重启 Z3",
        prompt: "ANOTHER INTERNAL PROMPT",
        schedule:
          "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261230T201000\nRRULE:FREQ=HOURLY;COUNT=24\nEND:VEVENT",
        timing_mode: "condition_watch",
        display_schedule: null,
        is_enabled: false,
        schedule_status: "paused",
        thread_mode: "existing_chat",
        conversation_id: "2d76a88b-bc08-832c-8df6-f0f9809baf65",
        default_timezone: "Asia/Shanghai",
        next_run_time: "2026-12-30T21:10:00+08:00",
        last_run_time: "2026-12-30T11:55:18.009714+00:00",
        updated_at: "2026-12-30T12:37:08.862313+00:00",
      },
    ],
  },
  isError: false,
};

describe("codexGenUiAutomations", () => {
  it("splits real Codex display_automation marker alongside prose", () => {
    const text = `明早我会核对交付结果。\n\n${REAL_MARKER}`;
    const segments = splitCodexGenUiAutomationMarkdown(text);
    expect(segments).toEqual([
      { kind: "markdown", markdown: "明早我会核对交付结果。\n\n", sourceOffset: 0 },
      {
        kind: "display_automation",
        sourceOffset: text.indexOf("\uE200"),
        endOffset: text.length,
        automationId: "Automation_7497aa75ebe481918c0504650c7c60a8",
      },
    ]);
    expect(extractCodexGenUiAutomationIds(text)).toEqual([
      "Automation_7497aa75ebe481918c0504650c7c60a8",
    ]);
  });

  it("handles multiple markers and surrounding prose in order", () => {
    const text = `前文\n\n${REAL_MARKER}\n\n中间说明\n\n${SECOND_REAL_MARKER}\n\n结语`;
    const segments = splitCodexGenUiAutomationMarkdown(text);
    expect(segments.map((segment) => segment.kind)).toEqual([
      "markdown",
      "display_automation",
      "markdown",
      "display_automation",
      "markdown",
    ]);
    expect(extractCodexGenUiAutomationIds(text)).toEqual([
      "Automation_7497aa75ebe481918c0504650c7c60a8",
      "Automation_2f22cb2e84d881918e23e7d1d8117d21",
    ]);
  });

  it("holds back incomplete trailing markers while streaming without flashing raw tokens", () => {
    const prefix = "明早我会核对交付结果。\n\n";
    const full = `${prefix}${REAL_MARKER}`;
    const markerStart = prefix.length;

    for (let cut = markerStart + 1; cut < full.length; cut += 1) {
      const partial = full.slice(0, cut);
      const segments = splitCodexGenUiAutomationMarkdown(partial, { isStreaming: true });
      const visibleText = segments
        .filter((segment) => segment.kind === "markdown")
        .map((segment) => segment.markdown)
        .join("");
      expect(visibleText).not.toContain("\uE200");
      expect(visibleText).not.toContain("\uE202");
      expect(visibleText).not.toContain("genui");
      expect(visibleText).not.toContain("display_automation");
      expect(visibleText).not.toContain("Automation_7497aa");
      expect(visibleText).toBe(prefix);
    }

    const complete = splitCodexGenUiAutomationMarkdown(full, { isStreaming: true });
    expect(complete.some((segment) => segment.kind === "display_automation")).toBe(true);
  });

  it("does not parse or hold back markers inside fenced, indented, or inline code", () => {
    const fenced = `示例：\n\`\`\`text\n${REAL_MARKER}\n\`\`\`\n结束`;
    expect(splitCodexGenUiAutomationMarkdown(fenced)).toEqual([
      { kind: "markdown", markdown: fenced, sourceOffset: 0 },
    ]);
    expect(extractCodexGenUiAutomationIds(fenced)).toEqual([]);

    const tildeFenced = `~~~\n${REAL_MARKER}\n~~~`;
    expect(splitCodexGenUiAutomationMarkdown(tildeFenced)).toEqual([
      { kind: "markdown", markdown: tildeFenced, sourceOffset: 0 },
    ]);

    const inlineCode = `原始格式 \`${REAL_MARKER}\` 仅作展示。`;
    expect(splitCodexGenUiAutomationMarkdown(inlineCode)).toEqual([
      { kind: "markdown", markdown: inlineCode, sourceOffset: 0 },
    ]);

    const indented = `说明：\n\n    ${REAL_MARKER}\n\n继续`;
    expect(splitCodexGenUiAutomationMarkdown(indented)).toEqual([
      { kind: "markdown", markdown: indented, sourceOffset: 0 },
    ]);

    const streamingCode = `\`\`\`\n\uE200genui\uE202{"display_automation":`;
    expect(splitCodexGenUiAutomationMarkdown(streamingCode, { isStreaming: true })).toEqual([
      { kind: "markdown", markdown: streamingCode, sourceOffset: 0 },
    ]);
  });

  it("leaves malformed genui payloads and unrelated PUA markers untouched without crashing", () => {
    const samples = [
      '\uE200visualize\uE202{"path":"/tmp/a.html"}\uE201',
      "\uE200genui\uE202{broken json}\uE201",
      '\uE200genui\uE202{"display_automation":{"automation_id":""}}\uE201',
      '\uE200genui\uE202{"display_automation":{"automation_id":"bad\\nid"}}\uE201',
      '\uE200genui\uE202{"other_widget":{"id":"x"}}\uE201',
      '\uE200genui\uE202{"display_automation":{"automation_id":"unclosed"}',
    ];
    for (const sample of samples) {
      expect(splitCodexGenUiAutomationMarkdown(sample, { isStreaming: false })).toEqual([
        { kind: "markdown", markdown: sample, sourceOffset: 0 },
      ]);
      expect(extractCodexGenUiAutomationIds(sample)).toEqual([]);
    }
  });

  it("extracts bounded read-only metadata from automation tool outputs and strips prompts", () => {
    expect(isCodexAutomationToolName("codex_apps.automations.create")).toBe(true);
    expect(isCodexAutomationToolName("codex_apps.automations.peek")).toBe(true);
    expect(isCodexAutomationToolName("codex_apps.automations.update")).toBe(true);
    expect(isCodexAutomationToolName("t3-code.t3_thread_read")).toBe(false);
    expect(isCodexAutomationToolName("Read")).toBe(false);

    const compact = compactDynamicToolOutput(REAL_CREATE_OUTPUT, "codex_apps.automations.create");
    expect(compact?.automations).toEqual([
      {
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
    ]);
    expect(JSON.stringify(compact)).not.toContain("INTERNAL SECRET PROMPT");
    expect(JSON.stringify(compact)).not.toContain("secret-conv-id");

    const fromPeek = automationsFromToolItem({
      toolName: "codex_apps.automations.peek",
      output: REAL_PEEK_OUTPUT,
    });
    expect(fromPeek).toHaveLength(2);
    expect(fromPeek[1]?.title).toBe("五项验收后重启 Z3");
    expect(resolveAutomationDisplayStatus(fromPeek[1])).toBe("paused");

    const errorOutput = {
      structuredContent: {
        status: "ERROR",
        message: "Minute-based recurring schedules are not supported.",
      },
      isError: false,
    };
    expect(extractAutomationsFromToolOutput(errorOutput, "codex_apps.automations.create")).toEqual(
      [],
    );
    expect(extractAutomationsFromToolOutput(REAL_CREATE_OUTPUT, "Read")).toEqual([]);
    expect(compactDynamicToolOutput(REAL_PEEK_OUTPUT, "linear.ListAutomations")).toBeUndefined();
    expect(compactDynamicToolOutput(compact, undefined)?.automations).toHaveLength(1);
  });

  it("parses iCalendar VEVENT schedules and renders clean copy text without control markers", () => {
    const oneTime = parseAutomationVEventSchedule(
      "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
    );
    expect(oneTime).toEqual({
      dtstart: {
        year: 2026,
        month: 12,
        day: 31,
        hour: 8,
        minute: 0,
        second: 0,
        tzid: "Asia/Shanghai",
        isUtc: false,
      },
    });

    const hourly = parseAutomationVEventSchedule(
      "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261230T201000\nRRULE:FREQ=HOURLY;COUNT=24\nEND:VEVENT",
    );
    expect(hourly?.rrule).toEqual({ freq: "HOURLY", interval: 1, count: 24 });

    const [meta] = extractAutomationsFromToolOutput(
      REAL_CREATE_OUTPUT,
      "codex_apps.automations.create",
    );
    const copiedWithMeta = renderCodexGenUiAutomationsForCopy(`完成。\n\n${REAL_MARKER}`, {
      [meta!.id]: meta!,
    });
    expect(copiedWithMeta).toContain("核验 Compose 聊天交付");
    expect(copiedWithMeta).toContain("12/31 08:00");
    expect(copiedWithMeta).toContain("Asia/Shanghai");
    expect(copiedWithMeta).not.toContain("\uE200");
    expect(copiedWithMeta).not.toContain("genui");
    expect(copiedWithMeta).not.toContain("display_automation");
    expect(copiedWithMeta).not.toContain("Automation_7497aa");

    const copiedFallback = renderCodexDirectivesForCopy(`完成。\n\n${REAL_MARKER}`);
    expect(copiedFallback).toBe("完成。\n\nAutomation (details unavailable)");
    expect(formatAutomationDisplayCopyText(undefined)).toBe("Automation (details unavailable)");
  });
});
