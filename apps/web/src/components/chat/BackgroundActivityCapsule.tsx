import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpRightIcon,
  ChevronUpIcon,
  CornerDownRightIcon,
  InboxIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { BackgroundRelayNotification } from "./backgroundRelay.logic";

function useBackgroundRelaySource(environmentId: EnvironmentId, item: BackgroundRelayNotification) {
  const gt = useGT();
  const senderRef =
    item.linkedSender ??
    (item.senderThreadId === undefined ? null : scopeThreadRef(environmentId, item.senderThreadId));
  const senderShell = useQuietThreadShell(item.attribution === "agent" ? senderRef : null);
  const linkedSenderEnvironment = useEnvironment(item.linkedSender?.environmentId ?? null);
  const senderTitle = senderShell?.title.trim() || item.linkedSender?.title.trim();
  const label =
    item.attribution === "t3code"
      ? gt({ context: "label for a background update sent by Z3 Code" })`Background update`
      : senderTitle || gt({ context: "sender of a message from another agent" })`Agent`;
  const canOpenSender =
    senderRef !== null && (item.linkedSender === undefined || linkedSenderEnvironment !== null);
  return { senderRef, label, canOpenSender };
}

function BackgroundActivityLatestSource({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: BackgroundRelayNotification;
}) {
  const { label } = useBackgroundRelaySource(environmentId, item);
  return (
    <span className="hidden max-w-32 truncate text-muted-foreground sm:inline">
      <span aria-hidden>· </span>
      {label}
    </span>
  );
}

function BackgroundActivityDrawerRow({
  environmentId,
  item,
  timestampFormat,
  onJumpToItem,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: BackgroundRelayNotification;
  readonly timestampFormat: TimestampFormat;
  readonly onJumpToItem: (item: BackgroundRelayNotification) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { senderRef, label, canOpenSender } = useBackgroundRelaySource(environmentId, item);

  return (
    <div className="flex items-start gap-1.5 px-2.5 py-2 transition-colors hover:bg-accent/50">
      <button
        type="button"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => onJumpToItem(item)}
        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-md text-left focus-visible:outline-2 focus-visible:outline-ring"
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 truncate text-xs font-medium text-foreground">{label}</span>
          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {formatDayAwareTimestamp(item.createdAt, timestampFormat, undefined, undefined, m)}
          </span>
        </div>
        <p className="line-clamp-1 text-xs text-muted-foreground">
          {item.summary || gt`Background receipt`}
        </p>
        {item.replyStreaming || item.replyPreview !== null ? (
          <p className="flex min-w-0 items-center gap-1 text-2xs text-muted-foreground/85">
            <CornerDownRightIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="min-w-0 truncate">{item.replyPreview ?? gt`Responding…`}</span>
          </p>
        ) : null}
      </button>
      {senderRef && canOpenSender ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Open thread`}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => onOpenThread(senderRef.threadId, senderRef.environmentId)}
            />
          }
          label={<T>Open thread</T>}
        >
          <ArrowUpRightIcon />
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
}

/**
 * Floating non-intrusive capsule docked above the composer while live background receipts arrive
 * during active human chat. Clicking toggles a reversible preview drawer without moving scroll;
 * direct jump locates and expands the target receipt and clears unread state.
 */
export function BackgroundActivityCapsule(props: {
  readonly environmentId: EnvironmentId;
  readonly items: ReadonlyArray<BackgroundRelayNotification>;
  readonly timestampFormat: TimestampFormat;
  readonly onJumpToLatest: (item: BackgroundRelayNotification) => void;
  readonly onJumpToItem: (item: BackgroundRelayNotification) => void;
  readonly onDismissAll: () => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const gt = useGT();
  const [drawerOpen, setDrawerOpen] = useState(false);

  if (props.items.length === 0) {
    return null;
  }

  const latestItem = props.items.at(-1)!;
  const newestFirst = [...props.items].reverse();

  return (
    <div
      data-background-activity-capsule="true"
      className="pointer-events-auto relative flex flex-col items-center gap-1.5"
    >
      {drawerOpen ? (
        <div
          role="region"
          aria-label={gt`Background updates`}
          data-background-activity-drawer="true"
          className="w-[min(28rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-border/80 bg-popover/96 text-popover-foreground shadow-md backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
              <InboxIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">
                <T>
                  <Plural
                    n={props.items.length}
                    one={
                      <>
                        <Var>{props.items.length}</Var> background update
                      </>
                    }
                  >
                    <Var>{props.items.length}</Var> background updates
                  </Plural>
                </T>
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  setDrawerOpen(false);
                  props.onJumpToLatest(latestItem);
                }}
              >
                <ArrowDownIcon />
                <T>Jump to latest</T>
              </Button>
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  setDrawerOpen(false);
                  props.onDismissAll();
                }}
              >
                <T>Mark read</T>
              </Button>
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Collapse background updates`}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => setDrawerOpen(false)}
              >
                <ChevronUpIcon className="rotate-180" />
              </Button>
            </div>
          </div>
          <div className="max-h-56 divide-y divide-border/50 overflow-y-auto">
            {newestFirst.map((item) => (
              <BackgroundActivityDrawerRow
                key={item.messageId}
                environmentId={props.environmentId}
                item={item}
                timestampFormat={props.timestampFormat}
                onJumpToItem={(selected) => {
                  setDrawerOpen(false);
                  props.onJumpToItem(selected);
                }}
                onOpenThread={props.onOpenThread}
              />
            ))}
          </div>
        </div>
      ) : null}

      <div className="surface-glass flex items-center gap-0.5 rounded-full border border-border/70 ps-2.5 pe-1 py-0.5 text-xs text-foreground shadow-sm">
        <button
          type="button"
          aria-expanded={drawerOpen}
          data-background-activity-toggle="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => setDrawerOpen((value) => !value)}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full py-0.5 pe-1 text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <InboxIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 tabular-nums">
            <T>
              <Plural
                n={props.items.length}
                one={
                  <>
                    <Var>{props.items.length}</Var> background update
                  </>
                }
              >
                <Var>{props.items.length}</Var> background updates
              </Plural>
            </T>
          </span>
          <BackgroundActivityLatestSource environmentId={props.environmentId} item={latestItem} />
          <ChevronUpIcon
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform",
              drawerOpen && "rotate-180",
            )}
          />
        </button>
        <span aria-hidden="true" className="h-3.5 w-px bg-border/70" />
        <Button
          type="button"
          size="xs-pill"
          variant="ghost-muted"
          data-background-activity-jump="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            setDrawerOpen(false);
            props.onJumpToLatest(latestItem);
          }}
        >
          <T>View</T>
        </Button>
        <Button
          type="button"
          size="icon-xs-pill"
          variant="ghost-muted"
          aria-label={gt`Dismiss background updates`}
          data-background-activity-dismiss="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            setDrawerOpen(false);
            props.onDismissAll();
          }}
        >
          <XIcon />
        </Button>
      </div>
    </div>
  );
}
