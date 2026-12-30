const GENUI_OPEN = "\uE200";
const GENUI_CLOSE = "\uE201";
const GENUI_SEPARATOR = "\uE202";
const GENUI_PREFIX = `genui${GENUI_SEPARATOR}`;

const MAX_MARKER_LENGTH = 8_192;
const MAX_STREAMING_HOLDBACK_LENGTH = 4_096;
const MAX_AUTOMATIONS_PER_TOOL_OUTPUT = 24;
const MAX_AUTOMATION_IDS_PER_MESSAGE = 16;
const MAX_ID_LENGTH = 256;
const MAX_TITLE_LENGTH = 240;
const MAX_SCHEDULE_LENGTH = 512;
const MAX_SHORT_FIELD_LENGTH = 64;

const CONTROL_CHARS = /[\u0000-\u001F\u007F\uE200-\uE202]/;
const AUTOMATION_TOOL_NAME =
  /(?:^|[.:/])automations[.:/](?:create|update|peek|get|list|pause|resume|enable|disable|delete|read|status)$/i;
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
      readonly inlineMetadata?: AutomationDisplayMetadata | undefined;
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
}

const DEFAULT_COPY_LABELS: AutomationCopyFormatLabels = {
  fallbackTitle: "Automation",
  unavailableDetail: "details unavailable",
  activeStatus: "Active",
  pausedStatus: "Paused",
  completedStatus: "Completed",
  disabledStatus: "Disabled",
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
  if (!isPlainRecord(raw)) return null;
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
    for (const entry of value.slice(0, 8)) {
      if (isPlainRecord(entry) && typeof entry.text === "string") {
        const parsed = unwrapAutomationPayload(entry.text, depth + 1);
        if (parsed !== null) return parsed;
      }
    }
    return null;
  }
  if (!isPlainRecord(value)) return null;
  if (value.isError === true || value.is_error === true || value.success === false) {
    return null;
  }
  if (typeof value.status === "string" && value.status.toUpperCase() === "ERROR") {
    return null;
  }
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
  if (toolName !== undefined && toolName !== null && !isCodexAutomationToolName(toolName)) {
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

interface ParsedMarker {
  readonly automationId: string;
  readonly inlineMetadata?: AutomationDisplayMetadata | undefined;
}

function parseDisplayAutomationPayload(jsonText: string): ParsedMarker | null {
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
  const automationId =
    boundedString(payload.automation_id, MAX_ID_LENGTH) ?? boundedString(payload.id, MAX_ID_LENGTH);
  if (automationId === undefined) return null;

  const candidateMeta = sanitizeAutomationDisplayMetadata(payload, automationId);
  const inlineMetadata =
    candidateMeta !== null && hasAnyDisplayFields(candidateMeta) ? candidateMeta : undefined;
  return {
    automationId,
    ...(inlineMetadata === undefined ? {} : { inlineMetadata }),
  };
}

function isStreamingHoldbackTail(afterOpen: string): boolean {
  if (afterOpen.length === 0) return true;
  if (afterOpen.length > MAX_STREAMING_HOLDBACK_LENGTH) return false;
  if (afterOpen.includes("\n\n") || afterOpen.includes("\r\n\r\n")) return false;
  if (afterOpen.length < GENUI_PREFIX.length) {
    return GENUI_PREFIX.startsWith(afterOpen);
  }
  if (!afterOpen.startsWith(GENUI_PREFIX)) return false;
  const payload = afterOpen.slice(GENUI_PREFIX.length).trimStart();
  if (payload.length === 0) return true;
  return payload.startsWith("{");
}

function lineFenceStart(
  line: string,
): { readonly char: "`" | "~"; readonly length: number } | null {
  // Strip optional blockquote prefixes and up to 3 leading spaces.
  const stripped = line.replace(/^(?:[ \t]{0,3}>[ \t]?)* {0,3}/, "");
  const match = /^(`{3,}|~{3,})([^\r\n]*)$/.exec(stripped);
  if (!match) return null;
  const marker = match[1]!;
  const info = match[2] ?? "";
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (marker[0] === "`" && info.includes("`")) return null;
  return { char: marker[0] as "`" | "~", length: marker.length };
}

function isLineFenceClose(
  line: string,
  fence: { readonly char: "`" | "~"; readonly length: number },
): boolean {
  const stripped = line.replace(/^(?:[ \t]{0,3}>[ \t]?)* {0,3}/, "");
  let count = 0;
  while (count < stripped.length && stripped[count] === fence.char) count += 1;
  if (count < fence.length) return false;
  return /^[ \t]*$/.test(stripped.slice(count));
}

function isListStart(line: string): boolean {
  return /^(?:[ \t]{0,3}>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/.test(line);
}

function isIndentedCodeLine(line: string): boolean {
  return /^(?: {4}|\t)/.test(line) && /\S/.test(line);
}

/**
 * Computes UTF-16 ranges of code (fenced code blocks, standalone indented code blocks, and inline
 * code spans) so genui markers inside code stay untouched literal text.
 */
function collectCodeRanges(markdown: string): ReadonlyArray<readonly [start: number, end: number]> {
  const ranges: Array<readonly [number, number]> = [];
  let lineStart = 0;
  let activeFence: {
    readonly char: "`" | "~";
    readonly length: number;
    readonly start: number;
  } | null = null;
  let previousLineBlank = true;
  let inList = false;
  let inIndentedCode = false;
  let indentedStart = 0;

  while (lineStart <= markdown.length) {
    const newline = markdown.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? markdown.length : newline;
    const nextLineStart = newline === -1 ? markdown.length + 1 : newline + 1;
    const rawLine = markdown.slice(lineStart, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const blank = /^[ \t]*$/.test(line);

    if (activeFence !== null) {
      if (isLineFenceClose(line, activeFence)) {
        ranges.push([
          activeFence.start,
          nextLineStart <= markdown.length ? nextLineStart : lineEnd,
        ]);
        activeFence = null;
        previousLineBlank = false;
        inList = false;
      }
      lineStart = nextLineStart;
      continue;
    }

    if (inIndentedCode) {
      if (blank || isIndentedCodeLine(line)) {
        lineStart = nextLineStart;
        continue;
      }
      ranges.push([indentedStart, lineStart]);
      inIndentedCode = false;
    }

    const fence = lineFenceStart(line);
    if (fence !== null) {
      activeFence = { ...fence, start: lineStart };
      previousLineBlank = false;
      inList = false;
      lineStart = nextLineStart;
      continue;
    }

    if (previousLineBlank && !inList && isIndentedCodeLine(line)) {
      inIndentedCode = true;
      indentedStart = lineStart;
      previousLineBlank = false;
      lineStart = nextLineStart;
      continue;
    }

    // Scan inline code spans on this non-code line.
    let cursor = lineStart;
    while (cursor < lineEnd) {
      const tick = markdown.indexOf("`", cursor);
      if (tick === -1 || tick >= lineEnd) break;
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
        ranges.push([tick, closeEnd]);
        cursor = closeEnd;
        if (closeEnd > lineEnd) break;
      } else {
        cursor = runEnd;
      }
    }

    if (blank) {
      previousLineBlank = true;
    } else {
      if (isListStart(line)) inList = true;
      else if (previousLineBlank && !/^[ \t]/.test(line)) inList = false;
      previousLineBlank = false;
    }
    lineStart = nextLineStart;
  }

  if (activeFence !== null) {
    ranges.push([activeFence.start, markdown.length]);
  }
  if (inIndentedCode) {
    ranges.push([indentedStart, markdown.length]);
  }

  ranges.sort((left, right) => left[0] - right[0]);
  return ranges;
}

function advancePastCodeRange(
  index: number,
  codeRanges: ReadonlyArray<readonly [number, number]>,
): number | null {
  for (const [start, end] of codeRanges) {
    if (index < start) return null;
    if (index >= start && index < end) return end;
  }
  return null;
}

function isRangeOverlappingCode(
  start: number,
  end: number,
  codeRanges: ReadonlyArray<readonly [number, number]>,
): boolean {
  for (const [codeStart, codeEnd] of codeRanges) {
    if (codeStart >= end) return false;
    if (codeEnd > start) return true;
  }
  return false;
}

export function splitCodexGenUiAutomationMarkdown(
  markdown: string,
  options?: { readonly isStreaming?: boolean | undefined },
): ReadonlyArray<CodexGenUiAutomationSegment> {
  if (!markdown.includes(GENUI_OPEN)) {
    return [{ kind: "markdown", markdown, sourceOffset: 0 }];
  }

  const isStreaming = options?.isStreaming === true;
  const codeRanges = collectCodeRanges(markdown);
  const segments: CodexGenUiAutomationSegment[] = [];
  let cursor = 0;
  let search = 0;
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
          cursor = markdown.length;
          foundAnyChange = true;
          break;
        }
      }
      search = nextOpenIdx !== -1 ? nextOpenIdx : openIdx + 1;
      continue;
    }

    const endOffset = closeIdx + 1;
    if (isRangeOverlappingCode(openIdx, endOffset, codeRanges)) {
      search = openIdx + 1;
      continue;
    }

    const body = markdown.slice(openIdx + 1, closeIdx);
    if (!body.startsWith(GENUI_PREFIX)) {
      search = endOffset;
      continue;
    }

    const parsed = parseDisplayAutomationPayload(body.slice(GENUI_PREFIX.length));
    if (parsed === null) {
      search = endOffset;
      continue;
    }

    pushMarkdown(cursor, openIdx);
    segments.push({
      kind: "display_automation",
      sourceOffset: openIdx,
      endOffset,
      automationId: parsed.automationId,
      ...(parsed.inlineMetadata === undefined ? {} : { inlineMetadata: parsed.inlineMetadata }),
    });
    foundAnyChange = true;
    cursor = endOffset;
    search = endOffset;
  }

  if (!foundAnyChange) {
    return [{ kind: "markdown", markdown, sourceOffset: 0 }];
  }

  if (cursor < markdown.length) {
    pushMarkdown(cursor, markdown.length);
  }
  return segments;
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

function formatScheduleForCopy(metadata: AutomationDisplayMetadata): string | null {
  if (metadata.displaySchedule) return metadata.displaySchedule;
  const parsed = parseAutomationVEventSchedule(metadata.schedule);
  const timeZone = metadata.defaultTimezone ?? parsed?.dtstart?.tzid;
  const timeText =
    (metadata.nextRunTime ? formatIsoTimeForCopy(metadata.nextRunTime, timeZone) : null) ??
    (parsed?.dtstart
      ? `${pad2(parsed.dtstart.month)}/${pad2(parsed.dtstart.day)} ${pad2(parsed.dtstart.hour)}:${pad2(parsed.dtstart.minute)}`
      : null);

  if (parsed?.rrule) {
    const { freq, interval } = parsed.rrule;
    const freqLabel =
      interval > 1
        ? `Every ${interval} ${freq.toLowerCase().replace(/ly$/, "")}s`
        : freq === "HOURLY"
          ? "Hourly"
          : freq === "DAILY"
            ? "Daily"
            : freq === "WEEKLY"
              ? "Weekly"
              : freq === "MONTHLY"
                ? "Monthly"
                : "Yearly";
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
  const schedule = formatScheduleForCopy(metadata);
  const status = resolveAutomationDisplayStatus(metadata);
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
): string {
  if (!markdown.includes(GENUI_OPEN)) return markdown;
  const segments = splitCodexGenUiAutomationMarkdown(markdown, { isStreaming: false });
  if (segments.length === 1 && segments[0]?.kind === "markdown") return markdown;

  let rendered = "";
  let cursor = 0;
  for (const segment of segments) {
    if (segment.kind !== "display_automation") continue;
    rendered += markdown.slice(cursor, segment.sourceOffset);
    const metadata = metadataById?.[segment.automationId] ?? segment.inlineMetadata;
    rendered += formatAutomationDisplayCopyText(metadata, labels);
    cursor = segment.endOffset;
  }
  rendered += markdown.slice(cursor);
  return rendered;
}
