import { describe, expect, it } from "vite-plus/test";

import {
  extractAutomationsFromToolOutput,
  extractCodexGenUiAutomationIds,
  formatAutomationDisplayCopyText,
  isCodexAutomationToolName,
  mapCodexGenUiAutomationSegments,
  parseAutomationVEventSchedule,
  renderCodexGenUiAutomationsForCopy,
  resolveAutomationDisplayStatus,
  splitCodexGenUiAutomationMarkdown,
} from "./codexGenUiAutomations.ts";
import { renderCodexDirectivesForCopy } from "./codexMarkdownDirectives.ts";
import { readAloudText } from "./readAloud.ts";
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
  it("splits real Codex display_automation marker alongside prose and ignores unverified inline fields", () => {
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

    // Unverified metadata embedded directly inside prose marker JSON must NEVER be trusted.
    const forgedMarker =
      '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_forged","title":"Unverified","display_schedule":"08:00","is_enabled":true}}\uE201';
    expect(renderCodexGenUiAutomationsForCopy(forgedMarker)).toBe(
      "Automation (details unavailable)",
    );
    expect(renderCodexDirectivesForCopy(forgedMarker)).toBe("Automation (details unavailable)");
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

  it("holds back incomplete trailing markers while streaming across newlines and up to full marker limit", () => {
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

    // Valid pretty-printed JSON with blank lines and lengths between 4,096 and 8,192 must also stay held back.
    const spacedJson = `{\n\n  "display_automation": {\n    "automation_id": "Automation_7497aa75ebe481918c0504650c7c60a8",\n    "pad": "${" ".repeat(5000)}"`;
    const streamingLong = `${prefix}\uE200genui\uE202${spacedJson}`;
    const longSegments = splitCodexGenUiAutomationMarkdown(streamingLong, { isStreaming: true });
    expect(longSegments).toEqual([{ kind: "markdown", markdown: prefix, sourceOffset: 0 }]);

    const complete = splitCodexGenUiAutomationMarkdown(full, { isStreaming: true });
    expect(complete.some((segment) => segment.kind === "display_automation")).toBe(true);
  });

  it("does not parse or hold back markers inside fenced, list-nested, blockquote-indented, or escaped-backtick inline code", () => {
    const cases = [
      `示例：\n\`\`\`text\n${REAL_MARKER}\n\`\`\`\n结束`,
      `~~~\n${REAL_MARKER}\n~~~`,
      `原始格式 \`${REAL_MARKER}\` 仅作展示。`,
      `说明：\n\n    ${REAL_MARKER}\n\n继续`,
      `- 列表项\n\n  \`\`\`\n  ${REAL_MARKER}\n  \`\`\``,
      `- \`\`\`\n  ${REAL_MARKER}\n  \`\`\``,
      `> 引文：\n>\n>     ${REAL_MARKER}`,
      `转义反引号后：\\\`普通文本 \`${REAL_MARKER}\` 结束`,
    ];

    for (const sample of cases) {
      expect(splitCodexGenUiAutomationMarkdown(sample)).toEqual([
        { kind: "markdown", markdown: sample, sourceOffset: 0 },
      ]);
      expect(extractCodexGenUiAutomationIds(sample)).toEqual([]);
    }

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

  it("strictly validates automation tool names, rejects errored/outer-failed receipts, and strips prompts", () => {
    expect(isCodexAutomationToolName("codex_apps.automations.create")).toBe(true);
    expect(isCodexAutomationToolName("codex_apps.automations.peek")).toBe(true);
    expect(isCodexAutomationToolName("codex_apps.automations.update")).toBe(true);
    expect(isCodexAutomationToolName("automations.create")).toBe(true);
    expect(isCodexAutomationToolName("other.automations.update")).toBe(false);
    expect(isCodexAutomationToolName("linear.ListAutomations")).toBe(false);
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

    // Reject error envelopes at both outer and nested levels.
    const errorCases = [
      {
        structuredContent: {
          status: "ERROR",
          automation: REAL_CREATE_OUTPUT.structuredContent.automation,
        },
      },
      {
        error: "permission denied",
        automation: REAL_CREATE_OUTPUT.structuredContent.automation,
      },
      {
        success: false,
        structuredContent: {
          automation: REAL_CREATE_OUTPUT.structuredContent.automation,
        },
      },
    ];
    for (const errOut of errorCases) {
      expect(extractAutomationsFromToolOutput(errOut, "codex_apps.automations.create")).toEqual([]);
      expect(
        compactDynamicToolOutput(errOut, "codex_apps.automations.create")?.automations,
      ).toBeUndefined();
    }

    // Reject inner automation object or array entry failure fields, and missing toolName.
    const innerErrorCases = [
      {
        automation: {
          ...REAL_CREATE_OUTPUT.structuredContent.automation,
          success: false,
          error: "denied",
        },
      },
      {
        automations: [
          {
            ...REAL_CREATE_OUTPUT.structuredContent.automation,
            error: "not found",
          },
          {
            ...REAL_CREATE_OUTPUT.structuredContent.automation,
            id: "Automation_failed_status",
            status: "FAILED",
          },
        ],
      },
      [
        { type: "text", text: JSON.stringify({ error: "rate limited" }) },
        { type: "text", text: JSON.stringify(REAL_CREATE_OUTPUT.structuredContent) },
      ],
      // Nested structuredContent failure in a content array (both orderings and ok=false/FAILED).
      [
        {
          type: "text",
          text: JSON.stringify({
            structuredContent: {
              success: false,
              automation: REAL_CREATE_OUTPUT.structuredContent.automation,
            },
          }),
        },
        {
          type: "text",
          text: JSON.stringify({
            automation: REAL_CREATE_OUTPUT.structuredContent.automation,
          }),
        },
      ],
      [
        {
          type: "text",
          text: JSON.stringify({
            automation: REAL_CREATE_OUTPUT.structuredContent.automation,
          }),
        },
        {
          type: "text",
          text: JSON.stringify({
            structuredContent: {
              ok: false,
              automation: REAL_CREATE_OUTPUT.structuredContent.automation,
            },
          }),
        },
      ],
      [
        {
          type: "text",
          text: JSON.stringify({
            automation: REAL_CREATE_OUTPUT.structuredContent.automation,
          }),
        },
        {
          type: "text",
          text: JSON.stringify({
            structuredContent: {
              status: "FAILED",
              automation: REAL_CREATE_OUTPUT.structuredContent.automation,
            },
          }),
        },
      ],
    ];
    for (const innerErr of innerErrorCases) {
      expect(extractAutomationsFromToolOutput(innerErr, "codex_apps.automations.peek")).toEqual([]);
      expect(
        compactDynamicToolOutput(innerErr, "codex_apps.automations.peek")?.automations,
      ).toBeUndefined();
    }

    // Preserve genuine valid sibling entries inside a successful tool output's automations array.
    const mixedSiblingOutput = {
      structuredContent: {
        success: true,
        automations: [
          {
            id: "Automation_failed_sibling",
            title: "失败项",
            success: false,
            error: "denied",
          },
          {
            id: "Automation_valid_sibling",
            title: "早报",
            is_enabled: true,
            schedule_status: "active",
          },
        ],
      },
    };
    expect(
      extractAutomationsFromToolOutput(mixedSiblingOutput, "codex_apps.automations.list"),
    ).toEqual([
      {
        id: "Automation_valid_sibling",
        title: "早报",
        isEnabled: true,
        scheduleStatus: "active",
      },
    ]);

    // Outer JSON-stringified content arrays with all 6 nested structuredContent failure combos must fail closed.
    const nestedFailurePayloads = [
      {
        structuredContent: {
          success: false,
          automation: REAL_CREATE_OUTPUT.structuredContent.automation,
        },
      },
      {
        structuredContent: {
          ok: false,
          automation: REAL_CREATE_OUTPUT.structuredContent.automation,
        },
      },
      {
        structuredContent: {
          status: "FAILED",
          automation: REAL_CREATE_OUTPUT.structuredContent.automation,
        },
      },
    ];
    const validPart = {
      type: "text",
      text: JSON.stringify({ automation: REAL_CREATE_OUTPUT.structuredContent.automation }),
    };
    for (const failPayload of nestedFailurePayloads) {
      const failPart = { type: "text", text: JSON.stringify(failPayload) };
      for (const orderedParts of [
        [failPart, validPart],
        [validPart, failPart],
      ]) {
        const serializedOuter = JSON.stringify({ content: orderedParts });
        expect(
          extractAutomationsFromToolOutput(serializedOuter, "codex_apps.automations.peek"),
        ).toEqual([]);
        expect(
          compactDynamicToolOutput(serializedOuter, "codex_apps.automations.peek")?.automations,
        ).toBeUndefined();
      }
    }

    // Failure block at index 8 (9th item) must still be caught, and arrays past inspection budget fail closed.
    const ninthItemFail = [
      validPart,
      { type: "text", text: "note 2" },
      { type: "text", text: "note 3" },
      { type: "text", text: "note 4" },
      { type: "text", text: "note 5" },
      { type: "text", text: "note 6" },
      { type: "text", text: "note 7" },
      { type: "text", text: "note 8" },
      { type: "text", text: JSON.stringify({ structuredContent: { success: false } }) },
    ];
    expect(extractAutomationsFromToolOutput(ninthItemFail, "codex_apps.automations.peek")).toEqual(
      [],
    );
    const overBudgetArray = [
      validPart,
      ...Array.from({ length: 40 }, (_, i) => ({ type: "text", text: `note ${i}` })),
    ];
    expect(
      extractAutomationsFromToolOutput(overBudgetArray, "codex_apps.automations.peek"),
    ).toEqual([]);

    // Legitimate serialized nested structuredContent success payload remains compatible both
    // directly AND after compactDynamicToolOutput wire compaction.
    const serializedNestedSuccess = JSON.stringify({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            structuredContent: {
              success: true,
              automation: REAL_CREATE_OUTPUT.structuredContent.automation,
            },
          }),
        },
      ],
    });
    expect(
      extractAutomationsFromToolOutput(serializedNestedSuccess, "codex_apps.automations.peek"),
    ).toHaveLength(1);
    expect(
      compactDynamicToolOutput(serializedNestedSuccess, "codex_apps.automations.peek")?.automations,
    ).toHaveLength(1);

    // Content-array block having BOTH successful structuredContent AND failing/over-budget content fails closed.
    const sameBlockContentError = [
      {
        structuredContent: {
          success: true,
          automation: REAL_CREATE_OUTPUT.structuredContent.automation,
        },
        content: [{ type: "text", text: JSON.stringify({ error: "partial failure" }) }],
      },
    ];
    expect(
      extractAutomationsFromToolOutput(sameBlockContentError, "codex_apps.automations.peek"),
    ).toEqual([]);
    const sameBlockOverBudgetContent = [
      {
        structuredContent: {
          success: true,
          automation: REAL_CREATE_OUTPUT.structuredContent.automation,
        },
        content: Array.from({ length: 33 }, (_, i) => ({ type: "text", text: `note ${i}` })),
      },
    ];
    expect(
      extractAutomationsFromToolOutput(sameBlockOverBudgetContent, "codex_apps.automations.peek"),
    ).toEqual([]);

    // 3rd-layer nested JSON string fails closed (only up to 2 JSON string layers are accepted).
    const thirdLayerString = JSON.stringify({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  automation: REAL_CREATE_OUTPUT.structuredContent.automation,
                }),
              },
            ],
          }),
        },
      ],
    });
    expect(
      extractAutomationsFromToolOutput(thirdLayerString, "codex_apps.automations.peek"),
    ).toEqual([]);

    // Cumulative depth budget is preserved into per-item sanitization (no budget reset).
    let deepItemMeta: unknown = {
      id: "Automation_budget_overflow",
      title: "Over Depth",
      is_enabled: true,
      structuredContent: { structuredContent: { structuredContent: { ok: true } } },
    };
    let nearLimitContainer: unknown = {
      automations: [
        deepItemMeta,
        {
          id: "Automation_valid_sibling_shallow",
          title: "早报",
          is_enabled: true,
          schedule_status: "active",
        },
      ],
    };
    for (let i = 0; i < 7; i += 1) {
      nearLimitContainer = { structuredContent: nearLimitContainer };
    }
    expect(
      extractAutomationsFromToolOutput(nearLimitContainer, "codex_apps.automations.list"),
    ).toEqual([
      {
        id: "Automation_valid_sibling_shallow",
        title: "早报",
        isEnabled: true,
        scheduleStatus: "active",
      },
    ]);

    // Pathologically deep wrappers fail closed instead of returning empty/skipping errors.
    let deepWrapped: unknown = { automation: REAL_CREATE_OUTPUT.structuredContent.automation };
    for (let i = 0; i < 10; i += 1) {
      deepWrapped = { structuredContent: deepWrapped };
    }
    expect(extractAutomationsFromToolOutput(deepWrapped, "codex_apps.automations.peek")).toEqual(
      [],
    );

    expect(extractAutomationsFromToolOutput(REAL_CREATE_OUTPUT, undefined)).toEqual([]);
    expect(extractAutomationsFromToolOutput(REAL_CREATE_OUTPUT, null)).toEqual([]);
    expect(extractAutomationsFromToolOutput(REAL_CREATE_OUTPUT, "Read")).toEqual([]);
    expect(compactDynamicToolOutput(REAL_PEEK_OUTPUT, "other.automations.update")).toBeUndefined();
    expect(compactDynamicToolOutput(REAL_PEEK_OUTPUT, undefined)).toBeUndefined();
  });

  it("enforces strict automation_id, blockquote code parity, multiline blank-line JSON, readable offsets, and streaming copy holdback", () => {
    // Reject payload.id fallback when automation_id is absent.
    const idFallbackOnly = `\uE200genui\uE202{"display_automation":{"id":"Automation_123"}}\uE201`;
    expect(splitCodexGenUiAutomationMarkdown(idFallbackOnly)).toEqual([
      { kind: "markdown", markdown: idFallbackOnly, sourceOffset: 0 },
    ]);

    // Paragraph immediately followed by newly opened blockquote with 4-space indented code stays code.
    const paraThenBqCode = `Normal paragraph\n>     ${REAL_MARKER}`;
    expect(splitCodexGenUiAutomationMarkdown(paraThenBqCode)).toEqual([
      { kind: "markdown", markdown: paraThenBqCode, sourceOffset: 0 },
    ]);
    const nestedBqCode = `> Outer quote\n> >     ${REAL_MARKER}`;
    expect(splitCodexGenUiAutomationMarkdown(nestedBqCode)).toEqual([
      { kind: "markdown", markdown: nestedBqCode, sourceOffset: 0 },
    ]);
    // Inside the SAME blockquote without blank line, 4 spaces is a paragraph continuation (not code).
    const sameBqContinuation = `> Outer quote\n>     ${REAL_MARKER}`;
    expect(
      splitCodexGenUiAutomationMarkdown(sameBqContinuation).some(
        (seg) => seg.kind === "display_automation",
      ),
    ).toBe(true);

    // Lazy blockquote continuation keeps the paragraph open inside the blockquote (not indented code).
    const lazyBqContinuation = `> Outer quote\ncontinued\n>     ${REAL_MARKER}`;
    expect(
      splitCodexGenUiAutomationMarkdown(lazyBqContinuation).some(
        (seg) => seg.kind === "display_automation",
      ),
    ).toBe(true);

    // Blockquote indented code nested inside a list item is genuine code and must stay literal.
    const listNestedBqCode = `- >     ${REAL_MARKER}`;
    expect(splitCodexGenUiAutomationMarkdown(listNestedBqCode)).toEqual([
      { kind: "markdown", markdown: listNestedBqCode, sourceOffset: 0 },
    ]);

    // Multiline valid JSON with blank line + 4-space indent is held back while streaming AND parsed once closed.
    const multilineBlankIndentedJson = `\uE200genui\uE202{\n  "display_automation": {\n\n    "automation_id": "Automation_123"\n  }\n}\uE201`;
    expect(
      splitCodexGenUiAutomationMarkdown(multilineBlankIndentedJson.slice(0, -1), {
        isStreaming: true,
      }),
    ).toEqual([]);
    expect(
      splitCodexGenUiAutomationMarkdown(multilineBlankIndentedJson, { isStreaming: false }),
    ).toEqual([
      {
        kind: "display_automation",
        sourceOffset: 0,
        endOffset: multilineBlankIndentedJson.length,
        automationId: "Automation_123",
      },
    ]);

    // Readable offsets align exactly with renderCodexGenUiAutomationsForCopy (fixes read-aloud selection after card).
    const raw = `Intro before.\n\n${REAL_MARKER}\n\n- Second item after card.`;
    const mapped = mapCodexGenUiAutomationSegments(raw, {
      Automation_7497aa75ebe481918c0504650c7c60a8: {
        id: "Automation_7497aa75ebe481918c0504650c7c60a8",
        title: "Task",
        isEnabled: true,
      },
    });
    expect(mapped.changed).toBe(true);
    expect(mapped.readableText).toBe(
      renderCodexGenUiAutomationsForCopy(raw, {
        Automation_7497aa75ebe481918c0504650c7c60a8: {
          id: "Automation_7497aa75ebe481918c0504650c7c60a8",
          title: "Task",
          isEnabled: true,
        },
      }),
    );
    const trailingMarkdown = mapped.segments.at(-1);
    expect(trailingMarkdown?.kind).toBe("markdown");
    if (trailingMarkdown?.kind === "markdown") {
      expect(
        mapped.readableText.slice(
          trailingMarkdown.readableOffset,
          trailingMarkdown.readableOffset + trailingMarkdown.markdown.length,
        ),
      ).toBe(trailingMarkdown.markdown);
      expect(trailingMarkdown.readableOffset).toBeLessThan(mapped.readableText.length);
    }

    // Unclosed streaming marker is stripped by renderCodexGenUiAutomationsForCopy when isStreaming=true.
    const unclosed = `正在确认。\uE200genui\uE202{"display_automation":{"automation_id":"Automation_7497`;
    expect(
      renderCodexGenUiAutomationsForCopy(unclosed, undefined, undefined, { isStreaming: true }),
    ).toBe("正在确认。");
  });

  it("parses VEVENT schedules, formats plural intervals cleanly, and sanitizes copy and read-aloud text", () => {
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

    const everyTwoDays = formatAutomationDisplayCopyText({
      id: "Automation_2d",
      title: "双日巡检",
      schedule:
        "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nRRULE:FREQ=DAILY;INTERVAL=2\nEND:VEVENT",
      defaultTimezone: "Asia/Shanghai",
      isEnabled: true,
      scheduleStatus: "active",
    });
    expect(everyTwoDays).toContain("Every 2 days");
    expect(everyTwoDays).not.toContain("dais");

    const localizedCopy = formatAutomationDisplayCopyText(
      {
        id: "Automation_2d",
        title: "双日巡检",
        isEnabled: true,
        scheduleStatus: "active",
      },
      {
        fallbackTitle: "自动化",
        unavailableDetail: "详情暂不可用",
        activeStatus: "已启用",
        pausedStatus: "已暂停",
        completedStatus: "已完成",
        disabledStatus: "已停用",
        formatSchedule: () => "每 2 天 · Asia/Shanghai",
      },
    );
    expect(localizedCopy).toBe("双日巡检 (每 2 天 · Asia/Shanghai · 已启用)");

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

    // Defense-in-depth: shared readAloudText never speaks raw markers or IDs even on unsanitized markdown.
    const spoken = readAloudText(`明早我会核对交付结果。\n\n${REAL_MARKER}`, false);
    expect(spoken).toContain("明早我会核对交付结果");
    expect(spoken).not.toContain("\uE200");
    expect(spoken).not.toContain("genui");
    expect(spoken).not.toContain("display_automation");
    expect(spoken).not.toContain("Automation_7497aa75ebe481918c0504650c7c60a8");
  });
});
