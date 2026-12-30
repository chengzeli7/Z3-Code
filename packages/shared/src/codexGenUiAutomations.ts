import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const GENUI_OPEN = "\uE200";
const GENUI_CLOSE = "\uE201";
const GENUI_SEPARATOR = "\uE202";
const GENUI_PREFIX = `genui${GENUI_SEPARATOR}`;

const MAX_MARKER_LENGTH = 8_192;
const MAX_AUTOMATIONS_PER_TOOL_OUTPUT = 24;
const MAX_AUTOMATION_IDS_PER_MESSAGE = 16;
const MAX_UNWRAP_DEPTH = 8;
const MAX_JSON_STRING_UNWRAP_DEPTH = 2;
const MAX_CONTENT_ARRAY_ITEMS = 32;
const MAX_JSON_STRING_LENGTH = 65_536;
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

function sanitizeAutomationDisplayMetadataWithBudget(
  raw: unknown,
  fallbackId: string | undefined,
  depth: number,
  stringDepth: number,
): AutomationDisplayMetadata | null {
  if (depth > MAX_UNWRAP_DEPTH || !isPlainRecord(raw) || isErrorEnvelope(raw)) return null;
  if (
    raw.structuredContent !== undefined &&
    unwrapAutomationPayload(raw.structuredContent, depth + 1, stringDepth).kind === "error"
  ) {
    return null;
  }
  if (
    raw.content !== undefined &&
    unwrapAutomationPayload(raw.content, depth + 1, stringDepth).kind === "error"
  ) {
    return null;
  }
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

export function sanitizeAutomationDisplayMetadata(
  raw: unknown,
  fallbackId?: string,
): AutomationDisplayMetadata | null {
  return sanitizeAutomationDisplayMetadataWithBudget(raw, fallbackId, 0, 0);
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

interface UnwrappedRecord {
  readonly data: Record<string, unknown>;
  readonly depth: number;
  readonly stringDepth: number;
}

type UnwrapPayloadResult =
  | { readonly kind: "ok"; readonly records: ReadonlyArray<UnwrappedRecord> }
  | { readonly kind: "error" }
  | { readonly kind: "empty" };

function unwrapAutomationPayload(value: unknown, depth = 0, stringDepth = 0): UnwrapPayloadResult {
  if (value == null) return { kind: "empty" };
  if (depth > MAX_UNWRAP_DEPTH) return { kind: "error" };

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return { kind: "empty" };
    if (trimmed.length > MAX_JSON_STRING_LENGTH || stringDepth >= MAX_JSON_STRING_UNWRAP_DEPTH) {
      return { kind: "error" };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return unwrapAutomationPayload(parsed, depth, stringDepth + 1);
    } catch {
      return { kind: "empty" };
    }
  }

  if (Array.isArray(value)) {
    if (value.length > MAX_CONTENT_ARRAY_ITEMS) return { kind: "error" };
    const records: Array<UnwrappedRecord> = [];
    for (const entry of value) {
      if (typeof entry === "string") {
        const nested = unwrapAutomationPayload(entry, depth + 1, stringDepth);
        if (nested.kind === "error") return { kind: "error" };
        if (nested.kind === "ok") records.push(...nested.records);
        continue;
      }
      if (!isPlainRecord(entry)) continue;
      if (isErrorEnvelope(entry)) return { kind: "error" };
      if (entry.structuredContent !== undefined) {
        const structured = unwrapAutomationPayload(entry.structuredContent, depth + 1, stringDepth);
        if (structured.kind === "error") return { kind: "error" };
        if (structured.kind === "ok") records.push(...structured.records);
      }
      if (entry.content !== undefined) {
        const contentCheck = unwrapAutomationPayload(entry.content, depth + 1, stringDepth);
        if (contentCheck.kind === "error") return { kind: "error" };
        if (contentCheck.kind === "ok") records.push(...contentCheck.records);
      }
      if (typeof entry.text === "string") {
        const nested = unwrapAutomationPayload(entry.text, depth + 1, stringDepth);
        if (nested.kind === "error") return { kind: "error" };
        if (nested.kind === "ok") records.push(...nested.records);
      }
      if (
        entry.automation !== undefined ||
        entry.automations !== undefined ||
        entry.automation_id !== undefined
      ) {
        if (depth + 1 > MAX_UNWRAP_DEPTH) return { kind: "error" };
        records.push({ data: entry, depth: depth + 1, stringDepth });
      }
    }
    return records.length === 0 ? { kind: "empty" } : { kind: "ok", records };
  }

  if (!isPlainRecord(value)) return { kind: "empty" };
  if (isErrorEnvelope(value)) return { kind: "error" };

  if (value.structuredContent !== undefined) {
    const structured = unwrapAutomationPayload(value.structuredContent, depth + 1, stringDepth);
    if (structured.kind === "error") return { kind: "error" };
    if (value.content !== undefined) {
      const contentCheck = unwrapAutomationPayload(value.content, depth + 1, stringDepth);
      if (contentCheck.kind === "error") return { kind: "error" };
      if (structured.kind === "empty" && contentCheck.kind === "ok") return contentCheck;
    }
    return structured;
  }

  if (
    value.automation !== undefined ||
    value.automations !== undefined ||
    value.automation_id !== undefined
  ) {
    if (value.content !== undefined) {
      const contentCheck = unwrapAutomationPayload(value.content, depth + 1, stringDepth);
      if (contentCheck.kind === "error") return { kind: "error" };
    }
    return { kind: "ok", records: [{ data: value, depth, stringDepth }] };
  }

  if (value.content !== undefined) {
    return unwrapAutomationPayload(value.content, depth + 1, stringDepth);
  }

  return { kind: "empty" };
}

export function extractAutomationsFromToolOutput(
  output: unknown,
  toolName?: string | null,
): ReadonlyArray<AutomationDisplayMetadata> {
  if (!isCodexAutomationToolName(toolName)) {
    return [];
  }
  const unwrapped = unwrapAutomationPayload(output);
  if (unwrapped.kind !== "ok") return [];

  const byId = new Map<string, AutomationDisplayMetadata>();
  const add = (
    raw: unknown,
    fallbackId: string | undefined,
    itemDepth: number,
    itemStringDepth: number,
  ) => {
    if (byId.size >= MAX_AUTOMATIONS_PER_TOOL_OUTPUT) return;
    const sanitized = sanitizeAutomationDisplayMetadataWithBudget(
      raw,
      fallbackId,
      itemDepth,
      itemStringDepth,
    );
    if (sanitized !== null && hasAnyDisplayFields(sanitized)) {
      byId.set(sanitized.id, sanitized);
    }
  };

  for (const { data, depth, stringDepth } of unwrapped.records) {
    if (Array.isArray(data.automations)) {
      for (const entry of data.automations) {
        add(entry, undefined, depth + 1, stringDepth);
        if (byId.size >= MAX_AUTOMATIONS_PER_TOOL_OUTPUT) break;
      }
    }
    if (data.automation !== undefined) {
      const fallbackId = boundedString(data.automation_id, MAX_ID_LENGTH);
      add(data.automation, fallbackId, depth + 1, stringDepth);
    }
    if (byId.size >= MAX_AUTOMATIONS_PER_TOOL_OUTPUT) break;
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

type CodeRangeKind = "fenced" | "inline" | "indented";
type CodeRange = readonly [start: number, end: number, kind: CodeRangeKind];

interface MarkdownCodeAstNode {
  readonly type?: string;
  readonly position?: {
    readonly start?: { readonly offset?: number };
    readonly end?: { readonly offset?: number };
  };
  readonly children?: ReadonlyArray<MarkdownCodeAstNode>;
}

const markdownCodeParser = unified().use(remarkParse).use(remarkGfm).freeze();
const FENCED_CODE_OPENING = /^[ ]{0,3}(?:`{3,}|~{3,})/;

/**
 * Computes UTF-16 ranges of code (fenced code blocks, indented code blocks, and inline code spans)
 * using the shared CommonMark + GFM parser (`remark-parse` + `remark-gfm`) so code boundaries
 * match Words rendering semantics across lists, blockquotes, lazy continuations, and escapes.
 */
function collectCodeRanges(markdown: string): ReadonlyArray<CodeRange> {
  const ranges: Array<CodeRange> = [];
  const tree = markdownCodeParser.parse(markdown) as unknown as MarkdownCodeAstNode;

  const visit = (node: MarkdownCodeAstNode) => {
    if (node.type === "inlineCode" || node.type === "code") {
      const start = node.position?.start?.offset;
      const end = node.position?.end?.offset;
      if (start !== undefined && end !== undefined && end > start) {
        if (node.type === "inlineCode") {
          ranges.push([start, end, "inline"]);
        } else {
          const lineBreak = markdown.indexOf("\n", start);
          const firstLineEnd = lineBreak === -1 || lineBreak > end ? end : lineBreak;
          const firstLine = markdown.slice(start, firstLineEnd);
          ranges.push([start, end, FENCED_CODE_OPENING.test(firstLine) ? "fenced" : "indented"]);
        }
      }
      return;
    }
    if (node.children) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };

  visit(tree);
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
    const { freq, interval, byDay } = parsed.rrule;
    const unit = ENGLISH_INTERVAL_UNIT[freq];
    let freqLabel = interval > 1 ? `Every ${interval} ${unit.plural}` : unit.single;
    if (freq === "WEEKLY" && interval === 1 && byDay && byDay.length > 0) {
      const weekdayOrder: Record<string, number> = {
        SU: 0,
        MO: 1,
        TU: 2,
        WE: 3,
        TH: 4,
        FR: 5,
        SA: 6,
      };
      const weekdayFormatter = new Intl.DateTimeFormat("en-US", {
        weekday: "short",
        timeZone: "UTC",
      });
      const dayLabels = byDay
        .map((code) => weekdayOrder[code])
        .filter((day): day is number => day !== undefined)
        .map((day) => weekdayFormatter.format(Date.UTC(2024, 0, 7 + day)));
      if (dayLabels.length > 0) {
        freqLabel = `Weekly (${dayLabels.join(", ")})`;
      }
    }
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
