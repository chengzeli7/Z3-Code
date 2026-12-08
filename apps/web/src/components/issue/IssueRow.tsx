import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { useMessages } from "gt-react";
import { MessageSquareIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { PullRequestLabelChip } from "../pullRequest/pullRequestPresentation";
import { IssuePriorityGlyph, IssueStateGlyph } from "./issuePresentation";

export type IssueRowTarget = Pick<
  EnvironmentIssueEntry,
  "environmentId" | "projectId" | "tracker" | "host" | "scope" | "key" | "url"
>;

/** Compact single-line Linear row: priority, key, state glyph, title, labels, and updated date. */
function IssueRowImpl({
  entry,
  selected,
  showScope,
  environmentLabel,
  onSelect,
  onIntent,
}: {
  entry: EnvironmentIssueEntry;
  selected: boolean;
  /** Only when the list spans more than one Linear team scope. */
  showScope: boolean;
  /** Names the server this row was read from, where the list spans more than one. */
  environmentLabel?: string | undefined;
  onSelect: (entry: IssueRowTarget) => void;
  onIntent?: (entry: IssueRowTarget | null) => void;
}) {
  const resolve = useMessages();
  const updatedLabel = formatRelativeTimeLabel(entry.updatedAt, undefined, resolve);
  return (
    <div
      className={cn(
        "@container/issue-row flex items-center rounded-md [content-visibility:auto] [contain-intrinsic-block-size:40px]",
        // The browser anchors scrolling on the selected row; a write that moves it to the top
        // would drag the list there with it.
        selected ? "bg-accent [overflow-anchor:none]" : "hover:bg-accent/60",
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(entry)}
        onPointerEnter={() => onIntent?.(entry)}
        onPointerLeave={(event) => {
          if (event.currentTarget !== document.activeElement) onIntent?.(null);
        }}
        onFocus={() => onIntent?.(entry)}
        onBlur={(event) => {
          if (!event.currentTarget.matches(":hover")) onIntent?.(null);
        }}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-3 py-2 text-left outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset"
      >
        <IssuePriorityGlyph priority={entry.priority} />
        <span className="w-[5.25rem] shrink-0 truncate font-mono text-xs text-muted-foreground tabular-nums">
          {entry.displayKey}
        </span>
        <IssueStateGlyph state={entry.state} className="size-3.5" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {entry.title}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          {entry.labels.length > 0 ? (
            <span className="hidden min-w-0 items-center gap-1 @md/issue-row:flex">
              {entry.labels.slice(0, 2).map((label, index) => (
                <PullRequestLabelChip key={label.name} label={label}>
                  {index === 1 && entry.labels.length > 2 ? (
                    <span className="shrink-0">+{entry.labels.length - 2}</span>
                  ) : null}
                </PullRequestLabelChip>
              ))}
            </span>
          ) : null}
          {showScope ? (
            <span className="hidden max-w-20 truncate @lg/issue-row:inline">{entry.scope}</span>
          ) : null}
          {environmentLabel ? (
            <span className="hidden max-w-24 truncate @lg/issue-row:inline">
              {environmentLabel}
            </span>
          ) : null}
          {entry.commentCount > 0 ? (
            <span className="inline-flex items-center gap-0.5 tabular-nums">
              <MessageSquareIcon aria-hidden className="size-3" />
              {entry.commentCount}
            </span>
          ) : null}
          {updatedLabel ? (
            <time
              dateTime={entry.updatedAt}
              className="shrink-0 whitespace-nowrap text-right text-xs text-muted-foreground/80 tabular-nums"
            >
              {updatedLabel}
            </time>
          ) : null}
        </span>
      </button>
    </div>
  );
}

export const IssueRow = memo(IssueRowImpl);
