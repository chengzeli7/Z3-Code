import type { IssuePriority, IssueState, IssueTrackerKind } from "@t3tools/contracts";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { CircleDotIcon, TicketIcon } from "lucide-react";
import { msg, useMessages, type Msg } from "gt-react";
import type { SVGProps } from "react";

import { m } from "~/i18n/messages";

import { cn } from "~/lib/utils";
import { JiraIcon, LinearIcon, type Icon } from "~/components/Icons";
import { getSourceControlPresentationForKind } from "~/sourceControlPresentation";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PULL_REQUEST_STATE_PRESENTATION } from "../pullRequest/pullRequestIcons";

export const IssueGlyph = { issue: CircleDotIcon } as const;

/** Name and mark per standalone tracker kind; one missing here falls back to its kind and a ticket. */
const STANDALONE_TRACKERS: Partial<Record<string, { providerName: string; Icon: Icon }>> = {
  linear: { providerName: "Linear", Icon: LinearIcon },
  jira: { providerName: "Jira", Icon: JiraIcon },
};

/** A git host's tracker wears the host's own icon and name; a standalone tracker wears its kind. */
export function issueTrackerPresentation(tracker: IssueTrackerKind | string) {
  if (sourceControlClients.find(tracker) !== undefined) {
    return getSourceControlPresentationForKind(tracker);
  }
  return STANDALONE_TRACKERS[tracker] ?? { providerName: tracker, Icon: TicketIcon };
}

function LinearBacklogIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle
        cx="8"
        cy="8"
        r="5.75"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeDasharray="1.8 1.8"
      />
    </svg>
  );
}

function LinearTodoIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

function LinearInProgressIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.2A3.8 3.8 0 0 1 11.8 8H8V4.2Z" fill="currentColor" />
    </svg>
  );
}

function LinearInReviewIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.2A3.8 3.8 0 0 1 8 11.8V4.2Z" fill="currentColor" />
    </svg>
  );
}

function LinearInTestIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.2A3.8 3.8 0 1 1 4.2 8H8V4.2Z" fill="currentColor" />
    </svg>
  );
}

function LinearDoneIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path
        d="M5.2 8.2L7.1 10.1L10.9 6.1"
        stroke="var(--background)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function LinearCanceledIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path
        d="M5.75 5.75L10.25 10.25M10.25 5.75L5.75 10.25"
        stroke="var(--background)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function LinearDuplicateIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path
        d="M6.2 10.1L8.9 5.5M8.1 10.5L10.8 5.9"
        stroke="var(--background)"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

function LinearTriageIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path
        d="M4.8 8H11.2M6.4 6.2L4.6 8L6.4 9.8M9.6 6.2L11.4 8L9.6 9.8"
        stroke="var(--background)"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const TRIAGE_NAME_PATTERN = /\btriage\b|分诊/i;
const BACKLOG_NAME_PATTERN = /\bbacklog\b|待排期/i;
const TEST_NAME_PATTERN = /\b(?:test|testing|qa)\b|测试/i;
const REVIEW_NAME_PATTERN = /\breview\b|评审/i;
const STARTED_NAME_PATTERN = /\b(?:progress|doing|active)\b|进行中/i;
const TODO_NAME_PATTERN = /\btodo\b|待办/i;
const DUPLICATE_NAME_PATTERN = /\bduplicate\b|重复/i;
const CANCELED_NAME_PATTERN = /\bcancel(?:ed|led)?\b|won'?t|取消/i;

/** Maps tracker workflow states to Linear-aligned icons and semantic tones. */
export function issueStatePresentation(state: IssueState) {
  if (state.category === "open") {
    if (
      state.workflowType === "triage" ||
      (state.workflowType === undefined && TRIAGE_NAME_PATTERN.test(state.name))
    ) {
      return {
        toneClassName: "text-linear-triage",
        label: state.name,
        Icon: LinearTriageIcon,
      };
    }
    if (
      state.workflowType === "backlog" ||
      (state.workflowType === undefined && BACKLOG_NAME_PATTERN.test(state.name))
    ) {
      return {
        toneClassName: "text-muted-foreground",
        label: state.name,
        Icon: LinearBacklogIcon,
      };
    }
    if (TEST_NAME_PATTERN.test(state.name)) {
      return {
        toneClassName: "text-linear-test",
        label: state.name,
        Icon: LinearInTestIcon,
      };
    }
    if (REVIEW_NAME_PATTERN.test(state.name)) {
      return {
        toneClassName: "text-linear-review",
        label: state.name,
        Icon: LinearInReviewIcon,
      };
    }
    if (state.workflowType === "started" || STARTED_NAME_PATTERN.test(state.name)) {
      return {
        toneClassName: "text-linear-progress",
        label: state.name,
        Icon: LinearInProgressIcon,
      };
    }
    if (state.workflowType === "unstarted" || TODO_NAME_PATTERN.test(state.name)) {
      return {
        toneClassName: "text-foreground/75",
        label: state.name,
        Icon: LinearTodoIcon,
      };
    }
    return {
      ...PULL_REQUEST_STATE_PRESENTATION.open,
      label: state.name,
      Icon: CircleDotIcon,
    };
  }
  if (
    state.closeReason === "duplicate" ||
    state.workflowType === "duplicate" ||
    DUPLICATE_NAME_PATTERN.test(state.name)
  ) {
    return {
      toneClassName: "text-muted-foreground/80",
      label: state.name,
      Icon: LinearDuplicateIcon,
    };
  }
  if (
    (state.closeReason !== undefined && state.closeReason !== "completed") ||
    state.workflowType === "canceled" ||
    CANCELED_NAME_PATTERN.test(state.name)
  ) {
    return {
      toneClassName: "text-muted-foreground/80",
      label: state.name,
      Icon: LinearCanceledIcon,
    };
  }
  return {
    toneClassName: "text-linear-done",
    label: state.name,
    Icon: LinearDoneIcon,
  };
}

export function IssueStateGlyph({ state, className }: { state: IssueState; className?: string }) {
  const presentation = issueStatePresentation(state);
  return (
    <Tooltip>
      {/* The list row is itself a button, so the trigger stays a span. */}
      <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
        <presentation.Icon
          role="img"
          aria-label={presentation.label}
          className={cn("size-4 shrink-0", presentation.toneClassName, className)}
        />
      </TooltipTrigger>
      <TooltipPopup>{presentation.label}</TooltipPopup>
    </Tooltip>
  );
}

const PRIORITY_LABELS = {
  0: msg({ context: "linear issue priority" })`No priority`,
  1: msg({ context: "linear issue priority" })`Urgent`,
  2: msg({ context: "linear issue priority" })`High`,
  3: msg({ context: "linear issue priority" })`Medium`,
  4: msg({ context: "linear issue priority" })`Low`,
} as const;

export function issuePriorityLabel(
  priority: IssuePriority | undefined,
  resolve: (message: string | Msg) => string = m,
): string {
  const level: IssuePriority = priority ?? 0;
  return resolve(PRIORITY_LABELS[level]);
}

function PriorityBarsSvg({
  activeBars,
  className,
  label,
}: {
  activeBars: 1 | 2 | 3;
  className?: string;
  label: string;
}) {
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 16 16"
      fill="currentColor"
      className={cn("size-3.5 shrink-0 text-foreground/80", className)}
    >
      <rect x="2" y="10" width="2.5" height="4" rx="0.75" />
      <rect
        x="6.75"
        y="6.5"
        width="2.5"
        height="7.5"
        rx="0.75"
        className={activeBars >= 2 ? undefined : "opacity-25"}
      />
      <rect
        x="11.5"
        y="3"
        width="2.5"
        height="11"
        rx="0.75"
        className={activeBars >= 3 ? undefined : "opacity-25"}
      />
    </svg>
  );
}

export function IssuePriorityGlyph({
  priority,
  className,
}: {
  priority: IssuePriority | undefined;
  className?: string;
}) {
  const resolve = useMessages();
  const level: IssuePriority = priority ?? 0;
  const label = resolve(PRIORITY_LABELS[level]);

  const glyph =
    level === 1 ? (
      <svg
        role="img"
        aria-label={label}
        viewBox="0 0 16 16"
        fill="none"
        className={cn("size-3.5 shrink-0 text-linear-triage", className)}
      >
        <rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="currentColor" />
        <path d="M8 4.5v4.25" stroke="var(--background)" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="8" cy="11.25" r="0.95" fill="var(--background)" />
      </svg>
    ) : level === 2 ? (
      <PriorityBarsSvg activeBars={3} label={label} {...(className ? { className } : {})} />
    ) : level === 3 ? (
      <PriorityBarsSvg activeBars={2} label={label} {...(className ? { className } : {})} />
    ) : level === 4 ? (
      <PriorityBarsSvg activeBars={1} label={label} {...(className ? { className } : {})} />
    ) : (
      <svg
        role="img"
        aria-label={label}
        viewBox="0 0 16 16"
        fill="currentColor"
        className={cn("size-3.5 shrink-0 text-muted-foreground/45", className)}
      >
        <rect x="2" y="7.25" width="2.5" height="1.5" rx="0.75" />
        <rect x="6.75" y="7.25" width="2.5" height="1.5" rx="0.75" />
        <rect x="11.5" y="7.25" width="2.5" height="1.5" rx="0.75" />
      </svg>
    );

  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex shrink-0 items-center" />}>
        {glyph}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}
