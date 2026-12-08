import type { IssuePriority, IssueState, IssueTrackerKind } from "@t3tools/contracts";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleSlashIcon,
  TicketIcon,
} from "lucide-react";
import { msg, useMessages } from "gt-react";
import type { SVGProps } from "react";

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

function LinearInProgressIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4a4 4 0 0 1 0 8V4Z" fill="currentColor" />
    </svg>
  );
}

const BACKLOG_NAME_PATTERN = /\bbacklog\b|待排期/i;
const REVIEW_OR_TEST_PATTERN = /\b(?:review|test|qa)\b|评审|测试/i;
const STARTED_NAME_PATTERN = /\b(?:progress|doing|active)\b|进行中/i;

/** Maps tracker workflow states to icons and semantic tones shared with the pull-request list. */
export function issueStatePresentation(state: IssueState) {
  if (state.category === "open") {
    if (
      state.workflowType === "backlog" ||
      (state.workflowType === undefined && BACKLOG_NAME_PATTERN.test(state.name))
    ) {
      return {
        toneClassName: "text-muted-foreground/80",
        label: state.name,
        Icon: CircleDashedIcon,
      };
    }
    if (REVIEW_OR_TEST_PATTERN.test(state.name)) {
      return {
        ...PULL_REQUEST_STATE_PRESENTATION.open,
        label: state.name,
        Icon: CircleDotIcon,
      };
    }
    if (state.workflowType === "started" || STARTED_NAME_PATTERN.test(state.name)) {
      return {
        toneClassName: "text-warning",
        label: state.name,
        Icon: LinearInProgressIcon,
      };
    }
    if (state.workflowType === "unstarted" || /\btodo\b|待办/i.test(state.name)) {
      return {
        toneClassName: "text-muted-foreground",
        label: state.name,
        Icon: CircleIcon,
      };
    }
    return {
      ...PULL_REQUEST_STATE_PRESENTATION.open,
      label: state.name,
      Icon: CircleDotIcon,
    };
  }
  if (state.closeReason !== undefined && state.closeReason !== "completed") {
    return {
      ...PULL_REQUEST_STATE_PRESENTATION.draft,
      label: state.name,
      Icon: CircleSlashIcon,
    };
  }
  return {
    ...PULL_REQUEST_STATE_PRESENTATION.merged,
    label: state.name,
    Icon: CircleCheckIcon,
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
        className={cn("size-3.5 shrink-0 text-warning", className)}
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
