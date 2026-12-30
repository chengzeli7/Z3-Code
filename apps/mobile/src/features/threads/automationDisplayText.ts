import { formatLiveThoughtPreview } from "@t3tools/client-runtime/work-log/thread-feed";
import {
  hasCodexGenUiAutomationCandidate,
  parseAutomationVEventSchedule,
  renderCodexGenUiAutomationsForCopy,
  type AutomationCopyFormatLabels,
  type AutomationDisplayMetadata,
  type AutomationDisplayStatus,
  type ParsedVEventDateTime,
  type ParsedVEventRecurrence,
} from "@t3tools/shared/codexGenUiAutomations";
import { renderCodexDirectivesForCopy } from "@t3tools/shared/codexMarkdownDirectives";
import { msg, part, plural, useLocale, useMessages } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const AUTOMATION_STATUS_LABELS: Record<AutomationDisplayStatus, string> = {
  active: msg("Active"),
  paused: msg("Paused"),
  completed: msg("Completed"),
  disabled: msg("Disabled"),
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

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatZonedDateTime(iso: string, locale: string, timeZone?: string): string | null {
  const epochMs = Date.parse(iso);
  if (Number.isNaN(epochMs)) return null;
  try {
    return new Intl.DateTimeFormat(locale, {
      ...(timeZone ? { timeZone } : {}),
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(epochMs);
  } catch {
    try {
      return new Intl.DateTimeFormat(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(epochMs);
    } catch {
      return null;
    }
  }
}

function formatDtStartFallback(dtstart: ParsedVEventDateTime): string {
  return `${pad2(dtstart.month)}/${pad2(dtstart.day)} ${pad2(dtstart.hour)}:${pad2(dtstart.minute)}`;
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
      const weekdayFormatter = new Intl.DateTimeFormat(locale, {
        weekday: "short",
        timeZone: "UTC",
      });
      const labels = byDay
        .map((code) => WEEKDAY_BY_ICAL[code])
        .filter((day): day is number => day !== undefined)
        .map((day) => weekdayFormatter.format(Date.UTC(2024, 0, 7 + day)));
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

function buildMobileScheduleLine(
  metadata: AutomationDisplayMetadata,
  status: AutomationDisplayStatus | null,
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
    const formatted = formatZonedDateTime(metadata.nextRunTime, locale, timeZone);
    if (formatted) {
      parts.push(
        parsed?.rrule || metadata.displaySchedule
          ? resolve(msg`Next: ${{ time: formatted }}`)
          : formatted,
      );
    }
  } else if (!metadata.displaySchedule && !parsed?.rrule && parsed?.dtstart) {
    parts.push(formatDtStartFallback(parsed.dtstart));
  } else if (isInactive && metadata.lastRunTime) {
    const formatted = formatZonedDateTime(metadata.lastRunTime, locale, timeZone);
    if (formatted) {
      parts.push(resolve(msg`Last run: ${{ time: formatted }}`));
    }
  }

  if (timeZone && parts.length > 0 && !parts.some((entry) => entry.includes(timeZone))) {
    parts.push(timeZone);
  }

  return parts.length > 0 ? parts.join(" · ") : null;
}

export function buildMobileAutomationCopyLabels(
  resolve: MessageResolver,
  locale: string,
): AutomationCopyFormatLabels {
  return {
    fallbackTitle: resolve(msg("Automation")),
    unavailableDetail: resolve(msg("details unavailable")),
    activeStatus: resolve(AUTOMATION_STATUS_LABELS.active),
    pausedStatus: resolve(AUTOMATION_STATUS_LABELS.paused),
    completedStatus: resolve(AUTOMATION_STATUS_LABELS.completed),
    disabledStatus: resolve(AUTOMATION_STATUS_LABELS.disabled),
    formatSchedule: (metadata, status) =>
      buildMobileScheduleLine(metadata, status, resolve, locale),
  };
}

export function useMobileAutomationCopyLabels(): AutomationCopyFormatLabels {
  const resolve = useMessages();
  const locale = useLocale();
  return buildMobileAutomationCopyLabels(resolve, locale);
}

/**
 * Produces synchronized display/read-aloud markdown and copy/share text for mobile assistant and
 * `sent-message` rows so visible content, selectable text, selection read-aloud, and clipboard
 * copy never expose raw `display_automation` markers or internal IDs.
 */
export function formatMobileAssistantAutomationTexts(
  text: string,
  automations: Readonly<Record<string, AutomationDisplayMetadata>> | undefined,
  labels: AutomationCopyFormatLabels,
  options?: { readonly isStreaming?: boolean | undefined },
): {
  readonly displayMarkdown: string;
  readonly copyText: string;
} {
  if (!hasCodexGenUiAutomationCandidate(text)) {
    return { displayMarkdown: text, copyText: text };
  }
  return {
    displayMarkdown: renderCodexGenUiAutomationsForCopy(text, automations, labels, {
      isStreaming: options?.isStreaming,
    }),
    copyText: renderCodexDirectivesForCopy(text, {
      automations,
      automationLabels: labels,
      isStreaming: options?.isStreaming,
    }),
  };
}

/**
 * Resolves the sanitized, localized label (used for both visible text and accessibilityLabel) of
 * mobile Zen-mode thinking rows so streaming commentary and completed-in-active-run previews never
 * expose raw `display_automation` markers or internal IDs.
 */
export function resolveMobileThinkingRowLabel(options: {
  readonly providerStartingLabel?: string | undefined;
  readonly liveText: string | null;
  readonly fallbackLabel?: string | undefined;
  readonly labelSourceMarkdown?: string | undefined;
  readonly labelSourceAutomations?: Readonly<Record<string, AutomationDisplayMetadata>> | undefined;
  readonly defaultThinkingLabel: string;
  readonly automations?: Readonly<Record<string, AutomationDisplayMetadata>> | undefined;
  readonly labels: AutomationCopyFormatLabels;
}): string {
  const livePreviewOptions = {
    automations: options.automations,
    labels: options.labels,
  };
  // Explicitly respect `labelSourceAutomations` (including `{}` when the earlier message had no
  // trusted receipt). Only borrow `options.automations` for legacy single-message callers where
  // `liveText === null` (never across messages while a newer message is streaming).
  const fallbackAutomations =
    options.labelSourceAutomations !== undefined
      ? options.labelSourceAutomations
      : options.liveText === null
        ? options.automations
        : undefined;
  const fallbackPreviewOptions = {
    automations: fallbackAutomations,
    labels: options.labels,
  };
  const liveLabel =
    options.liveText !== null
      ? formatLiveThoughtPreview(options.liveText, livePreviewOptions) || undefined
      : undefined;
  const sourceFallback =
    options.labelSourceMarkdown !== undefined
      ? formatLiveThoughtPreview(options.labelSourceMarkdown, fallbackPreviewOptions) || undefined
      : undefined;
  const sanitizedFallback =
    options.fallbackLabel !== undefined
      ? hasCodexGenUiAutomationCandidate(options.fallbackLabel)
        ? formatLiveThoughtPreview(options.fallbackLabel, fallbackPreviewOptions) || undefined
        : options.fallbackLabel
      : undefined;
  return (
    options.providerStartingLabel ??
    liveLabel ??
    sourceFallback ??
    sanitizedFallback ??
    options.defaultThinkingLabel
  );
}
