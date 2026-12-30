import {
  formatAutomationDisplayCopyText,
  parseAutomationVEventSchedule,
  resolveAutomationDisplayStatus,
  type AutomationCopyFormatLabels,
  type AutomationDisplayMetadata,
  type AutomationDisplayStatus,
  type ParsedVEventDateTime,
  type ParsedVEventRecurrence,
} from "@t3tools/shared/codexGenUiAutomations";
import { automationsFromToolItem } from "@t3tools/shared/toolOutput";
import type { RunId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg, part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { CalendarClockIcon } from "lucide-react";

import type { MessageResolver } from "~/i18n/messages";
import type { TimelineEntry } from "~/session-logic";
import { textDirection } from "~/textDirection";
import { Badge } from "../ui/badge";

export interface TimelineAutomationMetadataIndex {
  readonly byRun: ReadonlyMap<RunId, ReadonlyMap<string, AutomationDisplayMetadata>>;
  readonly byThread: ReadonlyMap<string, AutomationDisplayMetadata>;
}

export const EMPTY_TIMELINE_AUTOMATION_INDEX: TimelineAutomationMetadataIndex = {
  byRun: new Map(),
  byThread: new Map(),
};

/**
 * Collects trusted read-only automation metadata from automation `dynamic_tool` entries already
 * present in the timeline (live runs, unfolded turns, or local test fixtures).
 */
export function collectAutomationMetadataFromTimelineEntries(
  entries: ReadonlyArray<TimelineEntry>,
): TimelineAutomationMetadataIndex {
  let byRun: Map<RunId, Map<string, AutomationDisplayMetadata>> | null = null;
  let byThread: Map<string, AutomationDisplayMetadata> | null = null;

  for (const entry of entries) {
    if (entry.kind !== "work") continue;
    const item = entry.entry.projectedItem?.item;
    if (
      !item ||
      item.type !== "dynamic_tool" ||
      item.status === "failed" ||
      item.status === "cancelled"
    ) {
      continue;
    }
    const automations = automationsFromToolItem(item);
    if (automations.length === 0) continue;

    byThread ??= new Map();
    const runId = item.runId;
    let runMap: Map<string, AutomationDisplayMetadata> | undefined;
    if (runId !== null) {
      byRun ??= new Map();
      runMap = byRun.get(runId);
      if (!runMap) {
        runMap = new Map();
        byRun.set(runId, runMap);
      }
    }
    for (const meta of automations) {
      runMap?.set(meta.id, meta);
      byThread.set(meta.id, meta);
    }
  }

  if (byThread === null) return EMPTY_TIMELINE_AUTOMATION_INDEX;
  return {
    byRun: byRun ?? EMPTY_TIMELINE_AUTOMATION_INDEX.byRun,
    byThread,
  };
}

/**
 * Merges read-only automation metadata for one assistant message:
 * same-run live tool output > server-hydrated message metadata > same-thread tool output.
 */
export function resolveMessageAutomationMetadata(
  hydrated: Readonly<Record<string, AutomationDisplayMetadata>> | undefined,
  index: TimelineAutomationMetadataIndex | undefined,
  runId: RunId | null,
): Readonly<Record<string, AutomationDisplayMetadata>> | undefined {
  const runMap = runId !== null ? index?.byRun.get(runId) : undefined;
  const threadMap = index?.byThread;
  const hasRun = runMap !== undefined && runMap.size > 0;
  const hasThread = threadMap !== undefined && threadMap.size > 0;
  if (!hydrated && !hasRun && !hasThread) return undefined;
  if (!hasRun && !hasThread) return hydrated;

  const merged: Record<string, AutomationDisplayMetadata> = {};
  if (threadMap) {
    for (const [id, meta] of threadMap) merged[id] = meta;
  }
  if (hydrated) {
    for (const [id, meta] of Object.entries(hydrated)) merged[id] = meta;
  }
  if (runMap) {
    for (const [id, meta] of runMap) merged[id] = meta;
  }
  return merged;
}

const AUTOMATION_STATUS_LABELS: Record<AutomationDisplayStatus, string> = {
  active: msg("Active"),
  paused: msg("Paused"),
  completed: msg("Completed"),
  disabled: msg("Disabled"),
};

const AUTOMATION_STATUS_BADGE_VARIANT: Record<
  AutomationDisplayStatus,
  "success" | "warning" | "secondary"
> = {
  active: "success",
  paused: "warning",
  completed: "secondary",
  disabled: "secondary",
};

const WEEKDAY_BY_ICAL: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

export function useAutomationCopyLabels(): AutomationCopyFormatLabels {
  const gt = useGT();
  const m = useMessages();
  return {
    fallbackTitle: gt`Automation`,
    unavailableDetail: gt`details unavailable`,
    activeStatus: m(AUTOMATION_STATUS_LABELS.active),
    pausedStatus: m(AUTOMATION_STATUS_LABELS.paused),
    completedStatus: m(AUTOMATION_STATUS_LABELS.completed),
    disabledStatus: m(AUTOMATION_STATUS_LABELS.disabled),
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function hour12Option(timestampFormat: TimestampFormat): boolean | undefined {
  if (timestampFormat === "12-hour") return true;
  if (timestampFormat === "24-hour") return false;
  return undefined;
}

function formatZonedDateTime(
  iso: string,
  timestampFormat: TimestampFormat,
  locale: string,
  timeZone?: string,
): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const hour12 = hour12Option(timestampFormat);
  try {
    const formatter = new Intl.DateTimeFormat(locale, {
      ...(timeZone ? { timeZone } : {}),
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      ...(hour12 === undefined ? {} : { hour12 }),
    });
    return formatter.format(date);
  } catch {
    try {
      return new Intl.DateTimeFormat(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        ...(hour12 === undefined ? {} : { hour12 }),
      }).format(date);
    } catch {
      return null;
    }
  }
}

function formatDtStartFallback(
  dtstart: ParsedVEventDateTime,
  timestampFormat: TimestampFormat,
): string {
  const datePart = `${pad2(dtstart.month)}/${pad2(dtstart.day)}`;
  if (timestampFormat === "12-hour") {
    const suffix = dtstart.hour >= 12 ? "PM" : "AM";
    const h12 = dtstart.hour % 12 || 12;
    return `${datePart} ${h12}:${pad2(dtstart.minute)} ${suffix}`;
  }
  return `${datePart} ${pad2(dtstart.hour)}:${pad2(dtstart.minute)}`;
}

function formatRecurrenceLabel(
  rrule: ParsedVEventRecurrence,
  resolve: MessageResolver,
  locale: string,
): string {
  const { freq, interval, byDay, count } = rrule;
  let base: string;
  if (freq === "HOURLY") {
    base =
      interval === 1
        ? resolve(msg("Every hour"))
        : resolve(
            msg`Every ${plural({ count: interval }, { one: part`${{ count: interval }} hour`, other: part`${{ count: interval }} hours` })}`,
          );
  } else if (freq === "DAILY") {
    base =
      interval === 1
        ? resolve(msg("Daily"))
        : resolve(
            msg`Every ${plural({ count: interval }, { one: part`${{ count: interval }} day`, other: part`${{ count: interval }} days` })}`,
          );
  } else if (freq === "WEEKLY") {
    if (interval === 1 && byDay && byDay.length > 0) {
      const weekdayFormatter = new Intl.DateTimeFormat(locale, { weekday: "short" });
      const labels = byDay
        .map((code) => WEEKDAY_BY_ICAL[code])
        .filter((day): day is number => day !== undefined)
        .map((day) => weekdayFormatter.format(new Date(Date.UTC(2024, 0, 7 + day))));
      base =
        labels.length > 0
          ? resolve(msg`Weekly (${{ days: labels.join(", ") }})`)
          : resolve(msg("Weekly"));
    } else {
      base =
        interval === 1
          ? resolve(msg("Weekly"))
          : resolve(
              msg`Every ${plural({ count: interval }, { one: part`${{ count: interval }} week`, other: part`${{ count: interval }} weeks` })}`,
            );
    }
  } else if (freq === "MONTHLY") {
    base =
      interval === 1
        ? resolve(msg("Monthly"))
        : resolve(
            msg`Every ${plural({ count: interval }, { one: part`${{ count: interval }} month`, other: part`${{ count: interval }} months` })}`,
          );
  } else {
    base =
      interval === 1
        ? resolve(msg("Yearly"))
        : resolve(
            msg`Every ${plural({ count: interval }, { one: part`${{ count: interval }} year`, other: part`${{ count: interval }} years` })}`,
          );
  }
  if (count !== undefined) {
    return resolve(
      msg`${{ schedule: base }} · ${plural({ count }, { one: part`${{ count }} run`, other: part`${{ count }} runs` })}`,
    );
  }
  return base;
}

function buildScheduleLine(
  metadata: AutomationDisplayMetadata,
  status: AutomationDisplayStatus | null,
  timestampFormat: TimestampFormat,
  resolve: MessageResolver,
  locale: string,
): string | null {
  const parsed = parseAutomationVEventSchedule(metadata.schedule);
  const timeZone = metadata.defaultTimezone ?? parsed?.dtstart?.tzid;
  const parts: string[] = [];

  if (metadata.displaySchedule) {
    parts.push(metadata.displaySchedule);
  } else if (parsed?.rrule) {
    parts.push(formatRecurrenceLabel(parsed.rrule, resolve, locale));
  }

  const isInactive = status === "paused" || status === "completed" || status === "disabled";
  if (!isInactive && metadata.nextRunTime) {
    const formatted = formatZonedDateTime(metadata.nextRunTime, timestampFormat, locale, timeZone);
    if (formatted) {
      parts.push(
        parsed?.rrule || metadata.displaySchedule
          ? resolve(msg`Next: ${{ time: formatted }}`)
          : formatted,
      );
    }
  } else if (!metadata.displaySchedule && !parsed?.rrule && parsed?.dtstart) {
    parts.push(formatDtStartFallback(parsed.dtstart, timestampFormat));
  } else if (isInactive && metadata.lastRunTime) {
    const formatted = formatZonedDateTime(metadata.lastRunTime, timestampFormat, locale, timeZone);
    if (formatted) {
      parts.push(resolve(msg`Last run: ${{ time: formatted }}`));
    }
  }

  if (timeZone && parts.length > 0 && !parts.some((part) => part.includes(timeZone))) {
    parts.push(timeZone);
  }

  return parts.length > 0 ? parts.join(" · ") : null;
}

export function AutomationDisplayCard(props: {
  readonly automationId: string;
  readonly metadata?: AutomationDisplayMetadata | undefined;
  readonly timestampFormat?: TimestampFormat | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const copyLabels = useAutomationCopyLabels();
  const metadata = props.metadata;
  const status = resolveAutomationDisplayStatus(metadata);
  const timestampFormat = props.timestampFormat ?? "24-hour";

  const hasTrustedDetails = Boolean(
    metadata &&
    (metadata.title ||
      metadata.schedule ||
      metadata.displaySchedule ||
      metadata.nextRunTime ||
      metadata.lastRunTime ||
      status !== null),
  );
  const displayTitle = metadata?.title ?? gt`Automation`;
  const scheduleLine = metadata
    ? buildScheduleLine(metadata, status, timestampFormat, m, locale)
    : null;
  const copyText = formatAutomationDisplayCopyText(
    hasTrustedDetails ? metadata : undefined,
    copyLabels,
  );

  return (
    <div
      role="group"
      aria-label={
        hasTrustedDetails
          ? gt`${{ title: displayTitle }} automation`
          : gt`Automation details unavailable`
      }
      dir={textDirection(displayTitle)}
      data-chat-markdown-automation-card=""
      data-automation-resolved={hasTrustedDetails ? "true" : "false"}
      data-automation-status={status ?? undefined}
      data-markdown-copy={`${copyText}\n\n`}
      className="my-[0.65rem] flex w-full min-w-0 items-start gap-3 rounded-xl border border-border/80 bg-card/75 px-3 py-2.5 text-foreground"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background text-muted-foreground">
        <CalendarClockIcon aria-hidden className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words text-sm font-medium leading-snug text-foreground">
            {displayTitle}
          </span>
          {status !== null ? (
            <Badge variant={AUTOMATION_STATUS_BADGE_VARIANT[status]} size="sm">
              {m(AUTOMATION_STATUS_LABELS[status])}
            </Badge>
          ) : null}
        </div>
        {hasTrustedDetails ? (
          scheduleLine ? (
            <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground tabular-nums">
              {scheduleLine}
            </div>
          ) : null
        ) : (
          <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            <T>Schedule details unavailable</T>
          </div>
        )}
      </div>
    </div>
  );
}
