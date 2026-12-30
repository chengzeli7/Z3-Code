const GENUI_OPEN = "\uE200";
const GENUI_CLOSE = "\uE201";
const GENUI_SEPARATOR = "\uE202";
const GENUI_PREFIX = `genui${GENUI_SEPARATOR}`;

const MAX_MARKER_LENGTH = 8_192;
const MAX_AUTOMATIONS_PER_TOOL_OUTPUT = 24;
const MAX_AUTOMATION_IDS_PER_MESSAGE = 16;
const MAX_ID_LENGTH = 256;
const MAX_TITLE_LENGTH = 240;
const MAX_SCHEDULE_LENGTH = 512;
const MAX_SHORT_FIELD_LENGTH = 64;

const CONTROL_CHARS = /[\u0000-\u001F\u007F\uE200-\uE202]/;
const AUTOMATION_TOOL_NAME =
  /^(?:(?:mcp__)?codex_apps[.:/]|mcp:connector_openai_automations[.:/]|connector_openai_automations[.:/])?automations[.:/](?:create|update|peek|get|list|pause|resume|enable|disable|delete|read|status)$/i;
const DTSTART_LINE =
  /^DTSTART(?:;TZID=([^:;]+))?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i;
const RRULE_LINE = /^RRULE:(.+)$/i;

export interface AutomationDisplayMetadata {
  readonly id: string;
  readonly title?: string | undefined;
  readonly schedule?: string | undefined;
  readonly displaySchedule?: string | undefined;
  readonly timingMode?: string | undefined;
  readonly isEnabled?: boolean | undefined;
  readonly scheduleStatus?: string | undefined;
  readonly defaultTimezone?: string | undefined;
  readonly nextRunTime?: string | undefined;
  readonly lastRunTime?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export type CodexGenUiAutomationSegment =
  | {
      readonly kind: "markdown";
      readonly markdown: string;
      readonly sourceOffset: number;
    }
  | {
      readonly kind: "display_automation";
      readonly sourceOffset: number;
      readonly endOffset: number;
      readonly automationId: string;
    };

export type CodexGenUiAutomationMappedSegment =
  | {
      readonly kind: "markdown";
      readonly markdown: string;
      readonly sourceOffset: number;
      readonly readableOffset: number;
    }
  | {
      readonly kind: "display_automation";
      readonly sourceOffset: number;
      readonly endOffset: number;
      readonly readableOffset: number;
      readonly readableLength: number;
      readonly automationId: string;
    };

export interface ParsedVEventDateTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly tzid?: string | undefined;
  readonly isUtc: boolean;
}

export interface ParsedVEventRecurrence {
  readonly freq: "HOURLY" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  readonly interval: number;
  readonly byDay?: ReadonlyArray<string> | undefined;
  readonly count?: number | undefined;
  readonly until?: string | undefined;
}

export interface ParsedAutomationVEventSchedule {
  readonly dtstart?: ParsedVEventDateTime | undefined;
  readonly rrule?: ParsedVEventRecurrence | undefined;
}

export interface AutomationCopyFormatLabels {
  readonly fallbackTitle: string;
  readonly unavailableDetail: string;
  readonly activeStatus: string;
  readonly pausedStatus: string;
  readonly completedStatus: string;
  readonly disabledStatus: string;
  readonly formatSchedule?:
    | ((
        metadata: AutomationDisplayMetadata,
        status: AutomationDisplayStatus | null,
      ) => string | null)
    | undefined;
}

const DEFAULT_COPY_LABELS: AutomationCopyFormatLabels = {
  fallbackTitle: "Automation",
  unavailableDetail: "details unavailable",
  activeStatus: "Active",
  pausedStatus: "Paused",
  completedStatus: "Completed",
  disabledStatus: "Disabled",
};

const ENGLISH_INTERVAL_UNIT: Record<
  ParsedVEventRecurrence["freq"],
  { readonly singular: string; readonly plural: string; readonly single: string }
> = {
  HOURLY: { singular: "hour", plural: "hours", single: "Hourly" },
  DAILY: { singular: "day", plural: "days", single: "Daily" },
  WEEKLY: { singular: "week", plural: "weeks", single: "Weekly" },
  MONTHLY: { singular: "month", plural: "months", single: "Monthly" },
  YEARLY: { singular: "year", plural: "years", single: "Yearly" },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(
  value: unknown,
  maxLength: number,
  options?: { readonly allowNewlines?: boolean },
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return undefined;
  if (options?.allowNewlines) {
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uE200-\uE202]/.test(trimmed)) {
      return undefined;
    }
    return trimmed;
  }
  if (CONTROL_CHARS.test(trimmed)) return undefined;
  return trimmed;
}

export function isValidAutomationId(value: unknown): value is string {
  return boundedString(value, MAX_ID_LENGTH) !== undefined;
}

export function isCodexAutomationToolName(toolName: string | null | undefined): boolean {
  if (typeof toolName !== "string" || toolName.trim().length === 0) return false;
  return AUTOMATION_TOOL_NAME.test(toolName.trim());
}

export function sanitizeAutomationDisplayMetadata(
  raw: unknown,
  fallbackId?: string,
): AutomationDisplayMetadata | null {
  if (!isPlainRecord(raw) || isErrorEnvelope(raw)) return null;
  const id =
    boundedString(raw.id, MAX_ID_LENGTH) ??
    boundedString(raw.automation_id, MAX_ID_LENGTH) ??
    boundedString(fallbackId, MAX_ID_LENGTH);
  if (id === undefined) return null;

  const title = boundedString(raw.title, MAX_TITLE_LENGTH);
  const schedule = boundedString(raw.schedule, MAX_SCHEDULE_LENGTH, { allowNewlines: true });
  const displaySchedule =
    boundedString(raw.display_schedule, MAX_TITLE_LENGTH) ??
    boundedString(raw.displaySchedule, MAX_TITLE_LENGTH);
  const timingMode =
    boundedString(raw.timing_mode, MAX_SHORT_FIELD_LENGTH) ??
    boundedString(raw.timingMode, MAX_SHORT_FIELD_LENGTH);
  const rawEnabled = raw.is_enabled ?? raw.isEnabled;
  const isEnabled = typeof rawEnabled === "boolean" ? rawEnabled : undefined;
  const scheduleStatus =
    boundedString(raw.schedule_status, MAX_SHORT_FIELD_LENGTH) ??
    boundedString(raw.scheduleStatus, MAX_SHORT_FIELD_LENGTH);
  const defaultTimezone =
    boundedString(raw.default_timezone, MAX_SHORT_FIELD_LENGTH) ??
    boundedString(raw.defaultTimezone, MAX_SHORT_FIELD_LENGTH);
  const nextRunTime =
    boundedString(raw.next_run_time, MAX_SHORT_FIELD_LENGTH) ??
    boundedString(raw.nextRunTime, MAX_SHORT_FIELD_LENGTH);
  const lastRunTime =
    boundedString(raw.last_run_time, MAX_SHORT_FIELD_LENGTH) ??
    boundedString(raw.lastRunTime, MAX_SHORT_FIELD_LENGTH);
  const updatedAt =
    boundedString(raw.updated_at, MAX_SHORT_FIELD_LENGTH) ??
    boundedString(raw.updatedAt, MAX_SHORT_FIELD_LENGTH);

  return {
    id,
    ...(title === undefined ? {} : { title }),
    ...(schedule === undefined ? {} : { schedule }),
    ...(displaySchedule === undefined ? {} : { displaySchedule }),
    ...(timingMode === undefined ? {} : { timingMode }),
    ...(isEnabled === undefined ? {} : { isEnabled }),
    ...(scheduleStatus === undefined ? {} : { scheduleStatus }),
    ...(defaultTimezone === undefined ? {} : { defaultTimezone }),
    ...(nextRunTime === undefined ? {} : { nextRunTime }),
    ...(lastRunTime === undefined ? {} : { lastRunTime }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

function hasAnyDisplayFields(metadata: AutomationDisplayMetadata): boolean {
  return (
    metadata.title !== undefined ||
    metadata.schedule !== undefined ||
    metadata.displaySchedule !== undefined ||
    metadata.timingMode !== undefined ||
    metadata.isEnabled !== undefined ||
    metadata.scheduleStatus !== undefined ||
    metadata.defaultTimezone !== undefined ||
    metadata.nextRunTime !== undefined ||
    metadata.lastRunTime !== undefined
  );
}

function isErrorEnvelope(value: Record<string, unknown>): boolean {
  if (
    value.isError === true ||
    value.is_error === true ||
    value.success === false ||
    value.ok === false ||
    (value.error != null && value.error !== false) ||
    value._tag === "OrchestratorMcpFailure"
  ) {
    return true;
  }
  for (const statusField of [value.status, value.schedule_status, value.scheduleStatus]) {
    if (typeof statusField === "string") {
      const normalized = statusField.trim().toUpperCase();
      if (normalized === "ERROR" || normalized === "FAILED") return true;
    }
  }
  return false;
}

function unwrapAutomationPayload(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 4 || value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") || trimmed.length > 65_536) return null;
    try {
      return unwrapAutomationPayload(JSON.parse(trimmed), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    let found: Record<string, unknown> | null = null;
    for (const entry of value.slice(0, 8)) {
      if (isPlainRecord(entry)) {
        if (isErrorEnvelope(entry)) return null;
        if (typeof entry.text === "string") {
          const trimmed = entry.text.trim();
          if (trimmed.startsWith("{") && trimmed.length <= 65_536) {
            try {
              const parsedJson: unknown = JSON.parse(trimmed);
              if (isPlainRecord(parsedJson) && isErrorEnvelope(parsedJson)) return null;
              if (found === null) {
                found = unwrapAutomationPayload(parsedJson, depth + 1);
              }
            } catch {
              // Ignore non-JSON text parts.
            }
          }
        }
      }
    }
    return found;
  }
  if (!isPlainRecord(value)) return null;
  if (isErrorEnvelope(value)) return null;
  if (value.structuredContent !== undefined) {
    return unwrapAutomationPayload(value.structuredContent, depth + 1);
  }
  if (
    value.automation !== undefined ||
    value.automations !== undefined ||
    value.automation_id !== undefined
  ) {
    return value;
  }
  if (value.content !== undefined) {
    return unwrapAutomationPayload(value.content, depth + 1);
  }
  return null;
}

export function extractAutomationsFromToolOutput(
  output: unknown,
  toolName?: string | null,
): ReadonlyArray<AutomationDisplayMetadata> {
  if (!isCodexAutomationToolName(toolName)) {
    return [];
  }
  const data = unwrapAutomationPayload(output);
  if (data === null) return [];

  const byId = new Map<string, AutomationDisplayMetadata>();
  const add = (raw: unknown, fallbackId?: string) => {
    if (byId.size >= MAX_AUTOMATIONS_PER_TOOL_OUTPUT) return;
    const sanitized = sanitizeAutomationDisplayMetadata(raw, fallbackId);
    if (sanitized !== null && hasAnyDisplayFields(sanitized)) {
      byId.set(sanitized.id, sanitized);
    }
  };

  if (Array.isArray(data.automations)) {
    for (const entry of data.automations) {
      add(entry);
      if (byId.size >= MAX_AUTOMATIONS_PER_TOOL_OUTPUT) break;
    }
  }
  if (data.automation !== undefined) {
    const fallbackId = boundedString(data.automation_id, MAX_ID_LENGTH);
    add(data.automation, fallbackId);
  }

  return [...byId.values()];
}

export function hasCodexGenUiAutomationCandidate(text: string): boolean {
  return text.includes(GENUI_OPEN);
}

/**
 * Only reads the `automation_id` from a `display_automation` marker. Any extra fields embedded in
 * assistant prose are intentionally ignored so unverified prose cannot forge card title or status.
 */
function parseDisplayAutomationId(jsonText: string): string | null {
  if (jsonText.length === 0 || jsonText.length > MAX_MARKER_LENGTH) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed) || !Object.hasOwn(parsed, "display_automation")) return null;
  const payload = parsed.display_automation;
  if (!isPlainRecord(payload)) return null;
  return boundedString(payload.automation_id, MAX_ID_LENGTH) ?? null;
}

function isStreamingHoldbackTail(afterOpen: string): boolean {
  if (afterOpen.length === 0) return true;
  if (afterOpen.length > GENUI_PREFIX.length + MAX_MARKER_LENGTH) return false;
  if (afterOpen.length < GENUI_PREFIX.length) {
    return GENUI_PREFIX.startsWith(afterOpen);
  }
  if (!afterOpen.startsWith(GENUI_PREFIX)) return false;
  const payload = afterOpen.slice(GENUI_PREFIX.length).trimStart();
  if (payload.length === 0) return true;
  return payload.startsWith("{");
}

function stripBlockquotePrefix(line: string): { readonly depth: number; readonly content: string } {
  let index = 0;
  let depth = 0;
  while (index < line.length) {
    let spaces = 0;
    while (index + spaces < line.length && line[index + spaces] === " " && spaces < 3) {
      spaces += 1;
    }
    if (line[index + spaces] !== ">") break;
    index += spaces + 1;
    if (line[index] === " ") index += 1;
    depth += 1;
  }
  return { depth, content: line.slice(index) };
}

function leadingColumns(text: string): { readonly columns: number; readonly offset: number } {
  let columns = 0;
  let offset = 0;
  while (offset < text.length) {
    const ch = text[offset];
    if (ch === " ") {
      columns += 1;
      offset += 1;
    } else if (ch === "\t") {
      columns += 4 - (columns % 4);
      offset += 1;
    } else {
      break;
    }
  }
  return { columns, offset };
}

function matchListMarker(
  content: string,
  baseIndent: number,
): { readonly contentIndent: number; readonly rest: string } | null {
  const { columns, offset } = leadingColumns(content);
  if (columns > baseIndent + 3) return null;
  const afterIndent = content.slice(offset);
  const match = /^([-*+]|\d{1,9}[.)])([ \t]+|$)/.exec(afterIndent);
  if (!match) return null;
  const markerWidth = match[1]!.length;
  const gap = match[2] ?? "";
  if (gap.length === 0) {
    return { contentIndent: columns + markerWidth + 1, rest: "" };
  }
  const rest = afterIndent.slice(match[0].length);
  if (rest.trim().length === 0) {
    return { contentIndent: columns + markerWidth + 1, rest: "" };
  }
  const gapCols = leadingColumns(gap).columns;
  // CommonMark: 5+ spaces after list marker means indented code inside list item; content column is marker + 1.
  const effectiveGap = gapCols >= 5 ? 1 : gapCols;
  return {
    contentIndent: columns + markerWidth + effectiveGap,
    rest: gapCols >= 5 ? `${" ".repeat(gapCols - 1)}${rest}` : rest,
  };
}

function matchFenceStart(
  content: string,
  maxIndent: number,
): { readonly char: "`" | "~"; readonly length: number } | null {
  const { columns, offset } = leadingColumns(content);
  if (columns > maxIndent) return null;
  const trimmed = content.slice(offset);
  const match = /^(`{3,}|~{3,})([^\r\n]*)$/.exec(trimmed);
  if (!match) return null;
  const marker = match[1]!;
  const info = match[2] ?? "";
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (marker[0] === "`" && info.includes("`")) return null;
  return { char: marker[0] as "`" | "~", length: marker.length };
}

function isLineFenceClose(
  content: string,
  fence: { readonly char: "`" | "~"; readonly length: number; readonly maxCloseIndent: number },
): boolean {
  const { columns, offset } = leadingColumns(content);
  if (columns > fence.maxCloseIndent) return false;
  const trimmed = content.slice(offset);
  let count = 0;
  while (count < trimmed.length && trimmed[count] === fence.char) count += 1;
  if (count < fence.length) return false;
  return /^[ \t]*$/.test(trimmed.slice(count));
}

function isBackslashEscaped(markdown: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && markdown[cursor] === "\\"; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

type CodeRangeKind = "fenced" | "inline" | "indented";
type CodeRange = readonly [start: number, end: number, kind: CodeRangeKind];

/**
 * Computes UTF-16 ranges of code (fenced code blocks including list/blockquote-nested fences,
 * indented code blocks including blockquote-indented code, and inline code spans honoring escaped
 * backticks) so genui markers inside code stay untouched literal text.
 */
function collectCodeRanges(markdown: string): ReadonlyArray<CodeRange> {
  const ranges: Array<CodeRange> = [];
  let lineStart = 0;
  let activeFence: {
    readonly char: "`" | "~";
    readonly length: number;
    readonly start: number;
    readonly quoteDepth: number;
    readonly maxCloseIndent: number;
  } | null = null;
  let previousLineBlank = true;
  let previousQuoteDepth = 0;
  let listIndents: number[] = [];
  let inIndentedCode = false;
  let indentedQuoteDepth = 0;
  let indentedStart = 0;
  let scanCursor = 0;

  while (lineStart <= markdown.length) {
    const newline = markdown.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? markdown.length : newline;
    const nextLineStart = newline === -1 ? markdown.length + 1 : newline + 1;
    const rawLine = markdown.slice(lineStart, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const { depth: quoteDepth, content } = stripBlockquotePrefix(line);
    const blank = /^[ \t]*$/.test(content);

    if (activeFence !== null) {
      if (quoteDepth < activeFence.quoteDepth) {
        ranges.push([activeFence.start, lineStart, "fenced"]);
        activeFence = null;
        previousLineBlank = true;
        listIndents = [];
      } else {
        if (isLineFenceClose(content, activeFence)) {
          ranges.push([
            activeFence.start,
            nextLineStart <= markdown.length ? nextLineStart : lineEnd,
            "fenced",
          ]);
          activeFence = null;
          previousLineBlank = false;
        }
        previousQuoteDepth = quoteDepth;
        lineStart = nextLineStart;
        continue;
      }
    }

    if (inIndentedCode) {
      const { columns } = leadingColumns(content);
      const listBase = listIndents.at(-1) ?? 0;
      if (quoteDepth === indentedQuoteDepth && (blank || columns >= listBase + 4)) {
        previousQuoteDepth = quoteDepth;
        lineStart = nextLineStart;
        continue;
      }
      ranges.push([indentedStart, lineStart, "indented"]);
      inIndentedCode = false;
    }

    if (blank) {
      previousLineBlank = true;
      previousQuoteDepth = quoteDepth;
      lineStart = nextLineStart;
      continue;
    }

    // Entering a deeper blockquote starts a fresh block container (interrupts any outer paragraph).
    const enteredNewBlockquote = quoteDepth > previousQuoteDepth;
    if (quoteDepth !== previousQuoteDepth) {
      listIndents = [];
    }

    const { columns: lineCols } = leadingColumns(content);
    // Pop list levels that this non-blank line outdents past.
    while (listIndents.length > 0 && lineCols < listIndents.at(-1)!) {
      listIndents.pop();
    }

    // Consume nested list markers on the same line (e.g. `- \`\`\`` or `1. - code`).
    let workingContent = content;
    let currentBaseIndent = listIndents.at(-1) ?? 0;
    let startedOnListMarker = false;
    while (true) {
      const listMatch = matchListMarker(workingContent, currentBaseIndent);
      if (listMatch === null) break;
      startedOnListMarker = true;
      listIndents.push(listMatch.contentIndent);
      currentBaseIndent = listMatch.contentIndent;
      workingContent = listMatch.rest;
    }

    // Check for fenced code block at current container indent (or immediately after list marker).
    const fenceIndentLimit = startedOnListMarker ? 3 : currentBaseIndent + 3;
    const fence = matchFenceStart(workingContent, fenceIndentLimit);
    if (fence !== null) {
      activeFence = {
        ...fence,
        start: lineStart,
        quoteDepth,
        maxCloseIndent: currentBaseIndent + 3,
      };
      previousLineBlank = false;
      previousQuoteDepth = quoteDepth;
      lineStart = nextLineStart;
      continue;
    }

    // Check for indented code block (4+ columns past container indent after a blank line, list start, or newly opened blockquote).
    const workingCols = leadingColumns(workingContent).columns;
    const indentedThreshold = startedOnListMarker ? 4 : currentBaseIndent + 4;
    if (
      (previousLineBlank || startedOnListMarker || enteredNewBlockquote) &&
      workingCols >= indentedThreshold
    ) {
      inIndentedCode = true;
      indentedQuoteDepth = quoteDepth;
      indentedStart = lineStart;
      previousLineBlank = false;
      previousQuoteDepth = quoteDepth;
      lineStart = nextLineStart;
      continue;
    }

    // Scan inline code spans on this non-code line.
    let cursor = Math.max(lineStart, scanCursor);
    while (cursor < lineEnd) {
      const tick = markdown.indexOf("`", cursor);
      if (tick === -1 || tick >= lineEnd) break;
      if (isBackslashEscaped(markdown, tick)) {
        cursor = tick + 1;
        continue;
      }
      let runEnd = tick;
      while (runEnd < lineEnd && markdown[runEnd] === "`") runEnd += 1;
      const tickLen = runEnd - tick;
      // Search for a matching closing backtick run (may span soft line breaks, not blank lines).
      let search = runEnd;
      let closeEnd = -1;
      while (search < markdown.length) {
        if (
          markdown[search] === "\n" &&
          (markdown[search + 1] === "\n" ||
            (markdown[search + 1] === "\r" && markdown[search + 2] === "\n"))
        ) {
          break;
        }
        if (markdown[search] === "`") {
          let closeRunEnd = search;
          while (closeRunEnd < markdown.length && markdown[closeRunEnd] === "`") closeRunEnd += 1;
          if (closeRunEnd - search === tickLen) {
            closeEnd = closeRunEnd;
            break;
          }
          search = closeRunEnd;
          continue;
        }
        search += 1;
      }
      if (closeEnd !== -1) {
        ranges.push([tick, closeEnd, "inline"]);
        cursor = closeEnd;
        scanCursor = Math.max(scanCursor, closeEnd);
        if (closeEnd > lineEnd) break;
      } else {
        cursor = runEnd;
      }
    }

    previousLineBlank = false;
    previousQuoteDepth = quoteDepth;
    lineStart = nextLineStart;
  }

  if (activeFence !== null) {
    ranges.push([activeFence.start, markdown.length, "fenced"]);
  }
  if (inIndentedCode) {
    ranges.push([indentedStart, markdown.length, "indented"]);
  }

  ranges.sort((left, right) => left[0] - right[0]);
  return ranges;
}

function advancePastCodeRange(index: number, codeRanges: ReadonlyArray<CodeRange>): number | null {
  for (const [start, end] of codeRanges) {
    if (index < start) return null;
    if (index >= start && index < end) return end;
  }
  return null;
}

function isRangeOverlappingExplicitCode(
  start: number,
  end: number,
  codeRanges: ReadonlyArray<CodeRange>,
): boolean {
  for (const [codeStart, codeEnd, kind] of codeRanges) {
    if (codeStart >= end) return false;
    if (kind !== "indented" && codeEnd > start) return true;
  }
  return false;
}

function splitCodexGenUiAutomationMarkdownWithTail(
  markdown: string,
  isStreaming: boolean,
): {
  readonly segments: ReadonlyArray<CodexGenUiAutomationSegment>;
  readonly heldBackAt: number;
  readonly changed: boolean;
} {
  if (!markdown.includes(GENUI_OPEN)) {
    return {
      segments: [{ kind: "markdown", markdown, sourceOffset: 0 }],
      heldBackAt: markdown.length,
      changed: false,
    };
  }

  const codeRanges = collectCodeRanges(markdown);
  const segments: CodexGenUiAutomationSegment[] = [];
  let cursor = 0;
  let search = 0;
  let heldBackAt = markdown.length;
  let foundAnyChange = false;

  const pushMarkdown = (start: number, end: number) => {
    if (end <= start) return;
    const slice = markdown.slice(start, end);
    if (slice.trim().length === 0) return;
    segments.push({ kind: "markdown", markdown: slice, sourceOffset: start });
  };

  while (search < markdown.length) {
    const openIdx = markdown.indexOf(GENUI_OPEN, search);
    if (openIdx === -1) break;

    const pastCode = advancePastCodeRange(openIdx, codeRanges);
    if (pastCode !== null) {
      search = pastCode;
      continue;
    }

    const nextOpenIdx = markdown.indexOf(GENUI_OPEN, openIdx + 1);
    const closeIdx = markdown.indexOf(GENUI_CLOSE, openIdx + 1);

    if (closeIdx === -1 || (nextOpenIdx !== -1 && nextOpenIdx < closeIdx)) {
      if (isStreaming && nextOpenIdx === -1) {
        const afterOpen = markdown.slice(openIdx + 1);
        if (isStreamingHoldbackTail(afterOpen)) {
          pushMarkdown(cursor, openIdx);
          heldBackAt = openIdx;
          cursor = markdown.length;
          foundAnyChange = true;
          break;
        }
      }
      search = nextOpenIdx !== -1 ? nextOpenIdx : openIdx + 1;
      continue;
    }

    const endOffset = closeIdx + 1;
    if (isRangeOverlappingExplicitCode(openIdx, endOffset, codeRanges)) {
      search = openIdx + 1;
      continue;
    }

    const body = markdown.slice(openIdx + 1, closeIdx);
    if (!body.startsWith(GENUI_PREFIX)) {
      search = endOffset;
      continue;
    }

    const automationId = parseDisplayAutomationId(body.slice(GENUI_PREFIX.length));
    if (automationId === null) {
      search = endOffset;
      continue;
    }

    pushMarkdown(cursor, openIdx);
    segments.push({
      kind: "display_automation",
      sourceOffset: openIdx,
      endOffset,
      automationId,
    });
    foundAnyChange = true;
    cursor = endOffset;
    search = endOffset;
  }

  if (!foundAnyChange) {
    return {
      segments: [{ kind: "markdown", markdown, sourceOffset: 0 }],
      heldBackAt: markdown.length,
      changed: false,
    };
  }

  if (cursor < markdown.length) {
    pushMarkdown(cursor, markdown.length);
  }
  return { segments, heldBackAt, changed: true };
}

export function splitCodexGenUiAutomationMarkdown(
  markdown: string,
  options?: { readonly isStreaming?: boolean | undefined },
): ReadonlyArray<CodexGenUiAutomationSegment> {
  return splitCodexGenUiAutomationMarkdownWithTail(markdown, options?.isStreaming === true)
    .segments;
}

/**
 * Splits markdown into markdown/automation segments and computes each segment's exact UTF-16 offset
 * in the corresponding readable text produced by `renderCodexGenUiAutomationsForCopy`, keeping
 * rendered DOM speech offsets aligned with read-aloud text.
 */
export function mapCodexGenUiAutomationSegments(
  markdown: string,
  metadataById?: Readonly<Record<string, AutomationDisplayMetadata>> | null,
  labels: AutomationCopyFormatLabels = DEFAULT_COPY_LABELS,
  options?: { readonly isStreaming?: boolean | undefined },
): {
  readonly segments: ReadonlyArray<CodexGenUiAutomationMappedSegment>;
  readonly readableText: string;
  readonly changed: boolean;
} {
  const { segments, heldBackAt, changed } = splitCodexGenUiAutomationMarkdownWithTail(
    markdown,
    options?.isStreaming === true,
  );
  if (!changed) {
    return {
      segments: [{ kind: "markdown", markdown, sourceOffset: 0, readableOffset: 0 }],
      readableText: markdown,
      changed: false,
    };
  }

  const mapped: CodexGenUiAutomationMappedSegment[] = [];
  let rendered = "";
  let rawCursor = 0;

  for (const segment of segments) {
    if (segment.kind === "markdown") {
      const readableOffset = rendered.length + (segment.sourceOffset - rawCursor);
      mapped.push({
        kind: "markdown",
        markdown: segment.markdown,
        sourceOffset: segment.sourceOffset,
        readableOffset,
      });
      continue;
    }
    rendered += markdown.slice(rawCursor, segment.sourceOffset);
    const readableOffset = rendered.length;
    const replacement = formatAutomationDisplayCopyText(
      metadataById?.[segment.automationId],
      labels,
    );
    rendered += replacement;
    mapped.push({
      kind: "display_automation",
      sourceOffset: segment.sourceOffset,
      endOffset: segment.endOffset,
      readableOffset,
      readableLength: replacement.length,
      automationId: segment.automationId,
    });
    rawCursor = segment.endOffset;
  }

  if (rawCursor < heldBackAt) {
    rendered += markdown.slice(rawCursor, heldBackAt);
  }

  return { segments: mapped, readableText: rendered, changed: true };
}

export function extractCodexGenUiAutomationIds(markdown: string): ReadonlyArray<string> {
  if (!markdown.includes(GENUI_OPEN)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const segment of splitCodexGenUiAutomationMarkdown(markdown, { isStreaming: false })) {
    if (segment.kind !== "display_automation") continue;
    if (seen.has(segment.automationId)) continue;
    seen.add(segment.automationId);
    ids.push(segment.automationId);
    if (ids.length >= MAX_AUTOMATION_IDS_PER_MESSAGE) break;
  }
  return ids;
}

export function parseAutomationVEventSchedule(
  schedule: string | undefined,
): ParsedAutomationVEventSchedule | null {
  if (!schedule) return null;
  let dtstart: ParsedVEventDateTime | undefined;
  let rrule: ParsedVEventRecurrence | undefined;

  for (const rawLine of schedule.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const dtMatch = DTSTART_LINE.exec(line);
    if (dtMatch) {
      const tzid = dtMatch[1]?.trim() || undefined;
      dtstart = {
        year: Number.parseInt(dtMatch[2]!, 10),
        month: Number.parseInt(dtMatch[3]!, 10),
        day: Number.parseInt(dtMatch[4]!, 10),
        hour: Number.parseInt(dtMatch[5]!, 10),
        minute: Number.parseInt(dtMatch[6]!, 10),
        second: Number.parseInt(dtMatch[7]!, 10),
        ...(tzid === undefined ? {} : { tzid }),
        isUtc: dtMatch[8] === "Z" || dtMatch[8] === "z",
      };
      continue;
    }
    const rrMatch = RRULE_LINE.exec(line);
    if (rrMatch) {
      const parts = new Map<string, string>();
      for (const token of rrMatch[1]!.split(";")) {
        const eq = token.indexOf("=");
        if (eq <= 0) continue;
        parts.set(token.slice(0, eq).trim().toUpperCase(), token.slice(eq + 1).trim());
      }
      const freq = parts.get("FREQ");
      if (
        freq === "HOURLY" ||
        freq === "DAILY" ||
        freq === "WEEKLY" ||
        freq === "MONTHLY" ||
        freq === "YEARLY"
      ) {
        const rawInterval = Number.parseInt(parts.get("INTERVAL") ?? "1", 10);
        const interval = Number.isFinite(rawInterval) && rawInterval >= 1 ? rawInterval : 1;
        const rawCount = parts.get("COUNT");
        const parsedCount = rawCount ? Number.parseInt(rawCount, 10) : Number.NaN;
        const count = Number.isFinite(parsedCount) && parsedCount >= 1 ? parsedCount : undefined;
        const rawByDay = parts.get("BYDAY");
        const byDay = rawByDay
          ? rawByDay
              .split(",")
              .map((entry) => entry.trim().toUpperCase())
              .filter((entry) => entry.length > 0)
          : undefined;
        const until = parts.get("UNTIL") || undefined;
        rrule = {
          freq,
          interval,
          ...(byDay && byDay.length > 0 ? { byDay } : {}),
          ...(count === undefined ? {} : { count }),
          ...(until === undefined ? {} : { until }),
        };
      }
    }
  }

  if (dtstart === undefined && rrule === undefined) return null;
  return {
    ...(dtstart === undefined ? {} : { dtstart }),
    ...(rrule === undefined ? {} : { rrule }),
  };
}

export type AutomationDisplayStatus = "active" | "paused" | "completed" | "disabled";

export function resolveAutomationDisplayStatus(
  metadata: AutomationDisplayMetadata | null | undefined,
): AutomationDisplayStatus | null {
  if (!metadata) return null;
  const raw = metadata.scheduleStatus?.toLowerCase();
  if (raw === "active" || raw === "enabled" || raw === "running") return "active";
  if (raw === "paused") return "paused";
  if (raw === "completed" || raw === "finished" || raw === "done") return "completed";
  if (raw === "disabled" || raw === "inactive" || raw === "stopped") return "disabled";
  if (metadata.isEnabled === true) return "active";
  if (metadata.isEnabled === false) return "paused";
  return null;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatIsoTimeForCopy(iso: string, timeZone?: string): string | null {
  const epochMs = Date.parse(iso);
  if (Number.isNaN(epochMs)) return null;
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      ...(timeZone ? { timeZone } : {}),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = Object.fromEntries(
      formatter.formatToParts(epochMs).map((part) => [part.type, part.value]),
    );
    if (parts.month && parts.day && parts.hour && parts.minute) {
      return `${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
    }
  } catch {
    // Fall back to naive ISO slice if an unknown timeZone string is supplied.
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  return match ? `${match[2]}/${match[3]} ${match[4]}:${match[5]}` : null;
}

function formatScheduleForCopy(
  metadata: AutomationDisplayMetadata,
  status: AutomationDisplayStatus | null,
): string | null {
  if (metadata.displaySchedule) return metadata.displaySchedule;
  const parsed = parseAutomationVEventSchedule(metadata.schedule);
  const timeZone = metadata.defaultTimezone ?? parsed?.dtstart?.tzid;
  const isInactive = status === "paused" || status === "completed" || status === "disabled";
  const timeText =
    (!isInactive && metadata.nextRunTime
      ? formatIsoTimeForCopy(metadata.nextRunTime, timeZone)
      : null) ??
    (isInactive && metadata.lastRunTime
      ? formatIsoTimeForCopy(metadata.lastRunTime, timeZone)
      : null) ??
    (!parsed?.rrule && parsed?.dtstart
      ? `${pad2(parsed.dtstart.month)}/${pad2(parsed.dtstart.day)} ${pad2(parsed.dtstart.hour)}:${pad2(parsed.dtstart.minute)}`
      : null);

  if (parsed?.rrule) {
    const { freq, interval } = parsed.rrule;
    const unit = ENGLISH_INTERVAL_UNIT[freq];
    const freqLabel = interval > 1 ? `Every ${interval} ${unit.plural}` : unit.single;
    return timeText
      ? `${freqLabel}${timeZone ? ` (${timeZone})` : ""} · ${timeText}`
      : `${freqLabel}${timeZone ? ` (${timeZone})` : ""}`;
  }

  if (timeText) {
    return timeZone ? `${timeText} (${timeZone})` : timeText;
  }
  return null;
}

export function formatAutomationDisplayCopyText(
  metadata: AutomationDisplayMetadata | null | undefined,
  labels: AutomationCopyFormatLabels = DEFAULT_COPY_LABELS,
): string {
  if (!metadata || !hasAnyDisplayFields(metadata)) {
    return `${labels.fallbackTitle} (${labels.unavailableDetail})`;
  }
  const title = metadata.title ?? labels.fallbackTitle;
  const status = resolveAutomationDisplayStatus(metadata);
  const schedule =
    labels.formatSchedule !== undefined
      ? labels.formatSchedule(metadata, status)
      : formatScheduleForCopy(metadata, status);
  const statusLabel =
    status === "active"
      ? labels.activeStatus
      : status === "paused"
        ? labels.pausedStatus
        : status === "completed"
          ? labels.completedStatus
          : status === "disabled"
            ? labels.disabledStatus
            : null;
  const details = [schedule, statusLabel].filter((part): part is string => Boolean(part));
  return details.length > 0 ? `${title} (${details.join(" · ")})` : title;
}

export function renderCodexGenUiAutomationsForCopy(
  markdown: string,
  metadataById?: Readonly<Record<string, AutomationDisplayMetadata>> | null,
  labels: AutomationCopyFormatLabels = DEFAULT_COPY_LABELS,
  options?: { readonly isStreaming?: boolean | undefined },
): string {
  if (!markdown.includes(GENUI_OPEN)) return markdown;
  return mapCodexGenUiAutomationSegments(markdown, metadataById, labels, options).readableText;
}
