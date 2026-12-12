import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import type { IssueState } from "@t3tools/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, MessageSquareIcon, PlayIcon } from "lucide-react";
import { memo, useState, type MouseEvent } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { PullRequestLabelChip } from "../pullRequest/pullRequestPresentation";
import { IssuePriorityGlyph, IssueStateGlyph, issueStatePresentation } from "./issuePresentation";
import type { IssueLinkedThreadSummary } from "./issuesSearch.logic";

export type IssueRowTarget = Pick<
  EnvironmentIssueEntry,
  "environmentId" | "projectId" | "tracker" | "host" | "scope" | "key" | "url"
>;

function InlineIssueStatePicker({
  entry,
  availableStates,
  loadingStates,
  onLoadStates,
  onChangeState,
}: {
  entry: EnvironmentIssueEntry;
  availableStates: ReadonlyArray<IssueState> | undefined;
  loadingStates: boolean;
  onLoadStates?: ((entry: EnvironmentIssueEntry) => void) | undefined;
  onChangeState: (entry: EnvironmentIssueEntry, nextState: IssueState) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const currentPresentation = issueStatePresentation(entry.state);
  const states = availableStates ?? [];
  const options =
    states.length > 0 && !states.some((candidate) => candidate.name === entry.state.name)
      ? [entry.state, ...states]
      : states;

  return (
    <Menu
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen && states.length === 0) {
          onLoadStates?.(entry);
        }
      }}
    >
      <SharedTooltipTrigger
        disabled={open}
        label={gt`Change status`}
        render={
          <MenuTrigger
            render={
              <button
                type="button"
                aria-label={gt`Change status: ${{ state: entry.state.name }}`}
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                className="ml-1.5 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors outline-hidden ring-ring hover:bg-foreground/8 active:bg-foreground/12 data-popup-open:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-inset"
              />
            }
          />
        }
      >
        <currentPresentation.Icon
          aria-hidden
          className={cn("size-3.5 shrink-0", currentPresentation.toneClassName)}
        />
      </SharedTooltipTrigger>
      <MenuPopup align="start" sideOffset={4} className="min-w-44 max-w-60">
        {loadingStates && options.length === 0 ? (
          <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
            <Spinner aria-hidden />
            <T>Loading states…</T>
          </div>
        ) : (
          <MenuRadioGroup
            value={entry.state.name}
            onValueChange={(nextName) => {
              const target = (options.length > 0 ? options : [entry.state]).find(
                (candidate) => candidate.name === nextName,
              );
              if (target !== undefined) onChangeState(entry, target);
            }}
          >
            {(options.length > 0 ? options : [entry.state]).map((state) => {
              const presentation = issueStatePresentation(state);
              return (
                <MenuRadioItem
                  key={state.name}
                  value={state.name}
                  closeOnClick
                  onClick={(event) => event.stopPropagation()}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <presentation.Icon
                      aria-hidden
                      className={cn("size-3.5 shrink-0", presentation.toneClassName)}
                    />
                    <span className="min-w-0 flex-1 truncate">{state.name}</span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        )}
      </MenuPopup>
    </Menu>
  );
}

/** Compact single-line Linear row: status picker, priority, key, title, metadata, and hover actions. */
function IssueRowImpl({
  entry,
  rowKey,
  selected,
  showScope,
  showProject = false,
  linkedThread = null,
  availableStates,
  loadingStates = false,
  onLoadStates,
  onChangeState,
  onSelect,
  onIntent,
  onWorkOnIssue,
  onOpenExternal,
}: {
  entry: EnvironmentIssueEntry;
  rowKey?: string;
  selected: boolean;
  /** Only when the list spans more than one Linear team scope. */
  showScope: boolean;
  /** Only when multiple Z3 Code projects share the Linear view. */
  showProject?: boolean;
  linkedThread?: IssueLinkedThreadSummary | null;
  availableStates?: ReadonlyArray<IssueState> | undefined;
  loadingStates?: boolean;
  onLoadStates?: (entry: EnvironmentIssueEntry) => void;
  onChangeState?: (entry: EnvironmentIssueEntry, nextState: IssueState) => void;
  onSelect: (entry: IssueRowTarget) => void;
  onIntent?: (entry: IssueRowTarget | null) => void;
  onWorkOnIssue?: (entry: EnvironmentIssueEntry, linked: IssueLinkedThreadSummary | null) => void;
  onOpenExternal?: (url: string, event: MouseEvent<HTMLElement>) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1500 });
  const updatedLabel = formatRelativeTimeLabel(entry.updatedAt, undefined, resolve);
  const isClosed = entry.state.category === "closed";

  const linkedLabel =
    linkedThread !== null
      ? gt`${plural(
          { count: linkedThread.count },
          {
            one: part`Open linked thread: ${{ title: linkedThread.primaryThread.title }}`,
            other: part`Open latest of ${{ count: linkedThread.count }} linked threads`,
          },
        )}`
      : gt`Start a thread for ${{ key: entry.displayKey }}`;

  return (
    <div
      data-issue-row-key={rowKey}
      className={cn(
        "@container/issue-row group/issue-row relative flex min-h-9 items-center rounded-md transition-colors [content-visibility:auto] [contain-intrinsic-block-size:38px]",
        // The browser anchors scrolling on the selected row; a write that moves it to the top
        // would drag the list there with it.
        selected
          ? "bg-accent ring-1 ring-inset ring-border/70 [overflow-anchor:none] forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
          : "hover:bg-accent/55",
      )}
    >
      {onChangeState ? (
        <InlineIssueStatePicker
          entry={entry}
          availableStates={availableStates}
          loadingStates={loadingStates}
          onLoadStates={onLoadStates}
          onChangeState={onChangeState}
        />
      ) : (
        <span className="ml-2.5 inline-flex shrink-0 items-center">
          <IssueStateGlyph state={entry.state} className="size-3.5" />
        </span>
      )}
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
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md py-2 pl-1.5 pr-2.5 text-left outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset"
      >
        <IssuePriorityGlyph priority={entry.priority} />
        <span className="w-[5.25rem] shrink-0 truncate font-mono text-xs text-muted-foreground tabular-nums">
          {entry.displayKey}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm font-medium",
            isClosed ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {entry.title}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground transition-opacity group-hover/issue-row:opacity-15 group-focus-within/issue-row:opacity-15">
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
            <span className="hidden max-w-20 truncate font-mono text-2xs text-muted-foreground/80 @lg/issue-row:inline">
              {entry.scope}
            </span>
          ) : showProject ? (
            <span className="hidden max-w-28 truncate text-2xs text-muted-foreground/75 @xl/issue-row:inline">
              {entry.projectTitle}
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
              className="w-12 shrink-0 whitespace-nowrap text-right text-xs text-muted-foreground/75 tabular-nums"
            >
              {updatedLabel}
            </time>
          ) : null}
        </span>
      </button>

      {linkedThread !== null ? (
        <div className="mr-1.5 flex shrink-0 items-center transition-opacity group-hover/issue-row:opacity-0 group-focus-within/issue-row:opacity-0">
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={linkedLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  onWorkOnIssue?.(entry, linkedThread);
                }}
                className="inline-flex cursor-pointer items-center rounded-sm outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Badge size="sm" variant="info">
                  <MessageSquareIcon aria-hidden />
                  <span className="tabular-nums">{linkedThread.count}</span>
                  {linkedThread.hasPullRequest ? (
                    <PullRequestGlyph.pullRequest aria-hidden />
                  ) : null}
                </Badge>
              </button>
            }
            label={linkedLabel}
          />
        </div>
      ) : null}

      <div
        className={cn(
          "pointer-events-none absolute right-1.5 flex items-center gap-0.5 rounded-md px-1 py-0.5 opacity-0 transition-opacity",
          "group-hover/issue-row:pointer-events-auto group-hover/issue-row:opacity-100",
          "group-focus-within/issue-row:pointer-events-auto group-focus-within/issue-row:opacity-100",
          selected ? "bg-accent" : "bg-background/95 shadow-xs ring-1 ring-border/50",
        )}
      >
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={
                isCopied
                  ? gt`Copied ${{ key: entry.displayKey }}`
                  : gt`Copy key ${{ key: entry.displayKey }}`
              }
              onClick={(event) => {
                event.stopPropagation();
                copyToClipboard(entry.displayKey, undefined);
              }}
            >
              {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            </Button>
          }
          label={isCopied ? gt`Copied` : gt`Copy ${{ key: entry.displayKey }}`}
        />
        {onWorkOnIssue ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={linkedLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  onWorkOnIssue(entry, linkedThread);
                }}
              >
                {linkedThread !== null ? (
                  <MessageSquareIcon aria-hidden />
                ) : (
                  <PlayIcon aria-hidden />
                )}
              </Button>
            }
            label={linkedLabel}
          />
        ) : null}
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Open ${{ key: entry.displayKey }} in Linear`}
              render={<a href={entry.url} target="_blank" rel="noopener noreferrer" />}
              onClick={(event) => {
                event.stopPropagation();
                if (onOpenExternal) {
                  event.preventDefault();
                  onOpenExternal(entry.url, event);
                }
              }}
            >
              <ExternalLinkIcon aria-hidden />
            </Button>
          }
          label={gt`Open in Linear`}
        />
      </div>
    </div>
  );
}

export const IssueRow = memo(IssueRowImpl);
