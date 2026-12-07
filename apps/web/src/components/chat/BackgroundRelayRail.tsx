import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  InboxIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  buildFeishuDirectSendInstruction,
  buildPendingDecisionInstruction,
  type BackgroundRelayFeedItem,
  type BackgroundRelayFilter,
  type BackgroundRelayTagKind,
  type PendingActionKind,
} from "./backgroundRelay.logic";

const TWO_STEP_CONFIRM_TIMEOUT_MS = 3500;

function tagStyleClassName(tagKind: BackgroundRelayTagKind): string {
  switch (tagKind) {
    case "feishu":
      return "bg-info/14 text-info";
    case "action":
      return "bg-warning/14 text-warning";
    case "subthread":
      return "bg-success/14 text-success";
    case "radar":
      return "bg-muted text-muted-foreground";
  }
}

function useTagLabel(tagKind: BackgroundRelayTagKind): string {
  const gt = useGT();
  switch (tagKind) {
    case "feishu":
      return gt({ context: "compact tag for a Feishu relay item" })`Feishu`;
    case "action":
      return gt({ context: "compact tag for an item awaiting user decision" })`Needs decision`;
    case "subthread":
      return gt({ context: "compact tag for a subthread relay item" })`Subthread`;
    case "radar":
      return gt({ context: "compact tag for a background radar item" })`Radar`;
  }
}

function usePendingActionLabel(kind: PendingActionKind): {
  readonly idle: string;
  readonly confirm: string;
} {
  const gt = useGT();
  switch (kind) {
    case "resolve-conflict":
      return {
        idle: gt`Authorize conflict resolution`,
        confirm: gt`Confirm conflict resolution?`,
      };
    case "merge":
      return {
        idle: gt`Approve merge`,
        confirm: gt`Confirm merge?`,
      };
    case "release":
      return {
        idle: gt`Approve release`,
        confirm: gt`Confirm release?`,
      };
    case "approve":
      return {
        idle: gt`Confirm action`,
        confirm: gt`Confirm execution?`,
      };
  }
}

function TwoStepConfirmButton(props: {
  readonly idleLabel: string;
  readonly confirmLabel: string;
  readonly busy: boolean;
  readonly disabled?: boolean;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const [armed, setArmed] = useState(false);
  const timerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the 3.5s two-step confirmation timer on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleClick = () => {
    if (props.busy || props.disabled) return;
    if (armed) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setArmed(false);
      props.onConfirm();
      return;
    }
    setArmed(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setArmed(false);
    }, TWO_STEP_CONFIRM_TIMEOUT_MS);
  };

  return (
    <Button
      type="button"
      size="micro"
      variant={armed ? "warning-outline" : "outline"}
      disabled={props.busy || props.disabled}
      data-relay-action-armed={armed ? "true" : "false"}
      onClick={handleClick}
    >
      {props.busy ? gt`Sending…` : armed ? props.confirmLabel : props.idleLabel}
    </Button>
  );
}

function BackgroundRelayFeedRow(props: {
  readonly environmentId: EnvironmentId;
  readonly item: BackgroundRelayFeedItem;
  readonly timestampFormat: TimestampFormat;
  readonly expanded: boolean;
  readonly completed: boolean;
  readonly canExecuteAction: boolean;
  readonly onToggleExpanded: (id: MessageId) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onExecuteAction: (id: MessageId, instruction: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = props;
  const senderRef =
    item.linkedSender ??
    (item.senderThreadId === undefined
      ? null
      : scopeThreadRef(props.environmentId, item.senderThreadId));
  const senderShell = useQuietThreadShell(item.attribution === "agent" ? senderRef : null);
  const linkedSenderEnvironment = useEnvironment(item.linkedSender?.environmentId ?? null);
  const senderTitle = senderShell?.title.trim() || item.linkedSender?.title.trim() || null;
  const sourceLabel =
    senderTitle ??
    item.inferredTitle ??
    (item.tagKind === "radar"
      ? gt({ context: "fallback title for a background radar item" })`Background radar`
      : gt({ context: "sender of a message from another agent" })`Agent`);
  const canOpenSender =
    senderRef !== null && (item.linkedSender === undefined || linkedSenderEnvironment !== null);
  const tagLabel = useTagLabel(item.tagKind);
  const pendingLabels = usePendingActionLabel(item.pendingAction?.kind ?? "approve");

  const [tone, setTone] = useState<"steady" | "short">("steady");
  const [draftText, setDraftText] = useState<string>(() => item.feishuDraft?.steady ?? "");
  const [busy, setBusy] = useState(false);

  const hasDetail =
    item.fullText.length > item.summary.length + 12 ||
    item.fullText.includes("\n") ||
    (item.replyFullText !== null && item.replyFullText.length > (item.replySummary?.length ?? 0));

  const copyText = (text: string, title: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        toastManager.add({ type: "success", title });
      },
      () => {
        toastManager.add({ type: "error", title: gt`Could not copy text` });
      },
    );
  };

  const dispatchAction = (instruction: string) => {
    setBusy(true);
    void props.onExecuteAction(item.id, instruction).then((ok) => {
      setBusy(false);
      if (!ok) {
        toastManager.add({
          type: "error",
          title: gt`Could not send confirmation`,
        });
      }
    });
  };

  return (
    <article
      data-background-relay-item={item.id}
      data-background-relay-category={item.category}
      className={cn(
        "flex flex-col gap-1.5 border-b border-border/50 px-3 py-2.5 transition-colors last:border-b-0",
        item.isNew && !props.completed && "bg-primary/6",
        props.completed && "opacity-55",
      )}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-3xs font-semibold leading-tight",
              tagStyleClassName(item.tagKind),
            )}
          >
            {tagLabel}
          </span>
          {item.queued ? (
            <span className="shrink-0 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-3xs font-medium leading-tight text-muted-foreground">
              <T>Queued</T>
            </span>
          ) : null}
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {sourceLabel}
          </span>
        </div>
        <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
          {formatDayAwareTimestamp(item.createdAt, props.timestampFormat, undefined, undefined, m)}
        </span>
      </div>

      <p className="line-clamp-3 text-xs leading-relaxed text-foreground/85">
        {item.summary || gt`Background receipt`}
      </p>

      {item.replyStreaming || item.replySummary !== null ? (
        <p className="line-clamp-2 text-2xs leading-snug text-muted-foreground">
          <span aria-hidden>↳ </span>
          {item.replySummary ?? gt`Responding…`}
        </p>
      ) : null}

      {item.feishuDraft !== null && !props.completed ? (
        <div className="flex flex-col gap-1.5 pt-0.5">
          <div className="flex items-center justify-between gap-2">
            {item.feishuDraft.short !== null ? (
              <div
                className="inline-flex items-center gap-0.5 rounded-md bg-muted/80 p-0.5"
                role="group"
                aria-label={gt`Draft tone`}
              >
                <button
                  type="button"
                  aria-pressed={tone === "steady"}
                  onClick={() => {
                    setTone("steady");
                    setDraftText(item.feishuDraft?.steady ?? "");
                  }}
                  className={cn(
                    "cursor-pointer rounded px-2 py-0.5 text-3xs transition-colors",
                    tone === "steady"
                      ? "bg-background font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <T>Steady</T>
                </button>
                <button
                  type="button"
                  aria-pressed={tone === "short"}
                  onClick={() => {
                    setTone("short");
                    setDraftText(item.feishuDraft?.short ?? "");
                  }}
                  className={cn(
                    "cursor-pointer rounded px-2 py-0.5 text-3xs transition-colors",
                    tone === "short"
                      ? "bg-background font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <T>Short</T>
                </button>
              </div>
            ) : (
              <span className="text-3xs font-medium text-muted-foreground">
                <T>Reply draft</T>
              </span>
            )}
            <span className="truncate text-3xs text-muted-foreground">
              <T>↳ Direct send as you</T>
            </span>
          </div>
          <textarea
            aria-label={gt`Feishu reply draft`}
            rows={2}
            value={draftText}
            onChange={(event) => setDraftText(event.target.value)}
            className="min-h-12 w-full resize-y rounded-lg border border-border/75 bg-background/80 px-2 py-1.5 text-xs leading-relaxed text-foreground focus-visible:border-ring focus-visible:outline-none"
          />
        </div>
      ) : null}

      {props.expanded && hasDetail ? (
        <div
          data-background-relay-detail="true"
          className="max-h-52 overflow-y-auto rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 text-2xs leading-relaxed text-muted-foreground"
        >
          <p className="whitespace-pre-wrap break-words text-foreground/85">{item.fullText}</p>
          {item.replyFullText !== null ? (
            <div className="mt-2 border-t border-border/50 pt-1.5">
              <p className="mb-0.5 text-3xs font-medium text-muted-foreground">
                <T>Manager response</T>
              </p>
              <p className="whitespace-pre-wrap break-words">{item.replyFullText}</p>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
        <div className="flex items-center gap-0.5">
          {item.feishuDraft !== null && !props.completed ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={() => copyText(draftText, gt`Draft copied`)}
            >
              <CopyIcon />
              <T>Copy only</T>
            </Button>
          ) : null}
          {hasDetail ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              aria-expanded={props.expanded}
              onClick={() => props.onToggleExpanded(item.id)}
            >
              {props.expanded ? <T>Collapse</T> : <T>Show full text</T>}
              <ChevronDownIcon
                aria-hidden="true"
                className={cn("transition-transform", props.expanded && "rotate-180")}
              />
            </Button>
          ) : null}
          {item.feishuDraft === null ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={() => copyText(item.fullText, gt`Copied`)}
            >
              <CopyIcon />
              <T>Copy</T>
            </Button>
          ) : null}
        </div>

        <div className="ms-auto flex items-center gap-1">
          {props.completed ? (
            <span className="inline-flex items-center gap-1 text-2xs font-medium text-success">
              <CheckIcon aria-hidden="true" className="size-3" />
              <T>Sent to manager</T>
            </span>
          ) : item.feishuDraft !== null ? (
            <TwoStepConfirmButton
              idleLabel={gt`Send to Feishu`}
              confirmLabel={
                item.feishuDraft.targetLabel
                  ? gt`Send to ${{ target: item.feishuDraft.targetLabel }}?`
                  : gt`Confirm Feishu send?`
              }
              busy={busy}
              disabled={!props.canExecuteAction || draftText.trim().length === 0}
              onConfirm={() =>
                dispatchAction(
                  buildFeishuDirectSendInstruction({
                    sourceLabel,
                    targetLabel: item.feishuDraft?.targetLabel ?? null,
                    draftText,
                  }),
                )
              }
            />
          ) : item.pendingAction !== null ? (
            <TwoStepConfirmButton
              idleLabel={pendingLabels.idle}
              confirmLabel={pendingLabels.confirm}
              busy={busy}
              disabled={!props.canExecuteAction}
              onConfirm={() =>
                dispatchAction(
                  buildPendingDecisionInstruction({
                    actionLabel: pendingLabels.idle,
                    sourceLabel,
                    summary: item.summary,
                  }),
                )
              }
            />
          ) : null}

          {senderRef && canOpenSender ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={() => props.onOpenThread(senderRef.threadId, senderRef.environmentId)}
            >
              <T>Open thread</T>
              <ArrowUpRightIcon />
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/**
 * Floating right-gutter card stacked directly below `ThreadDetailsCard` (exact same width,
 * rounded-2xl hairline-border family, zero backdrop-blur, zero heavy shadow, 0 polling).
 * Degrades to a top-bar anchored popover on narrow viewports or when the right panel is open.
 */
export function BackgroundRelayRail(props: {
  readonly environmentId: EnvironmentId;
  readonly items: ReadonlyArray<BackgroundRelayFeedItem>;
  readonly completedIds: ReadonlySet<MessageId>;
  readonly timestampFormat: TimestampFormat;
  readonly mode: "inline" | "popover";
  readonly collapsed: boolean;
  readonly canExecuteAction: boolean;
  readonly shortcutLabel?: string | null;
  readonly onToggleCollapsed: () => void;
  readonly onClosePopover?: () => void;
  readonly onClearNewArrivals: () => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onExecuteAction: (id: MessageId, instruction: string) => Promise<boolean>;
}) {
  const { mode, onClosePopover } = props;
  const gt = useGT();
  const [filter, setFilter] = useState<BackgroundRelayFilter>("all");
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<MessageId>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const topItemIdRef = useRef<MessageId | null>(props.items[0]?.id ?? null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps newly prepended top items visible in the independent scroll container
  useEffect(() => {
    const topId = props.items[0]?.id ?? null;
    if (topId !== null && topId !== topItemIdRef.current) {
      topItemIdRef.current = topId;
      if (scrollRef.current && scrollRef.current.scrollTop > 0) {
        scrollRef.current.scrollTop = 0;
      }
    }
  }, [props.items]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes popover fallback on Escape
  useEffect(() => {
    if (mode !== "popover" || !onClosePopover) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClosePopover();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, onClosePopover]);

  const toggleExpanded = (id: MessageId) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  let allCount = 0;
  let actionCount = 0;
  let relayCount = 0;
  for (const item of props.items) {
    if (props.completedIds.has(item.id)) continue;
    allCount += 1;
    if (item.category === "action") actionCount += 1;
    else relayCount += 1;
  }

  const visibleItems = props.items.filter((item) =>
    filter === "all" ? true : item.category === filter,
  );

  const isCollapsed = props.mode === "inline" && props.collapsed;

  const card = (
    <section
      aria-label={gt`Background activity rail`}
      data-background-relay-rail="true"
      data-background-relay-mode={props.mode}
      data-background-relay-collapsed={isCollapsed ? "true" : "false"}
      onPointerDown={props.onClearNewArrivals}
      className={cn(
        "pointer-events-auto isolate flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border/80 bg-popover/84 text-foreground [contain:content] dark:bg-popover/78",
        props.mode === "popover"
          ? "fixed top-[calc(var(--workspace-topbar-height)+0.5rem)] right-3 z-40 max-h-[min(68dvh,35rem)] w-[min(var(--thread-details-panel-width,21rem),calc(100vw-1.5rem))]"
          : isCollapsed
            ? "shrink-0"
            : "min-h-0 flex-1",
      )}
    >
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-1.5 px-3 py-2",
          !isCollapsed && "border-b border-border/60",
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <InboxIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-xs font-medium text-foreground">
            <T>Background activity</T>
          </span>
          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-3xs font-medium text-muted-foreground tabular-nums">
            {allCount}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {!isCollapsed && expandedIds.size > 0 ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={() => setExpandedIds(new Set())}
            >
              <T>Collapse details</T>
            </Button>
          ) : null}
          {props.mode === "popover" && props.onClosePopover ? (
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Close background activity`}
              onClick={props.onClosePopover}
            >
              <XIcon />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-expanded={!isCollapsed}
              aria-label={
                isCollapsed ? gt`Expand background activity` : gt`Collapse background activity`
              }
              {...(props.shortcutLabel ? { title: props.shortcutLabel } : {})}
              onClick={props.onToggleCollapsed}
            >
              <ChevronDownIcon
                aria-hidden="true"
                className={cn("transition-transform", !isCollapsed && "rotate-180")}
              />
            </Button>
          )}
        </div>
      </div>

      {!isCollapsed ? (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-2.5 py-1.5">
            <div
              className="flex items-center gap-1"
              role="tablist"
              aria-label={gt`Filter background activity`}
            >
              {(
                [
                  { id: "all", label: gt`All`, count: allCount },
                  { id: "action", label: gt`Needs decision`, count: actionCount },
                  { id: "relay", label: gt`Subthreads`, count: relayCount },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab.id}
                  onClick={() => setFilter(tab.id)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    filter === tab.id
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{tab.label}</span>
                  <span className="text-3xs opacity-75">{tab.count}</span>
                </button>
              ))}
            </div>
          </div>

          <div
            ref={scrollRef}
            data-background-relay-scroll="true"
            className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
          >
            {visibleItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1 px-4 py-8 text-center">
                <p className="text-xs font-medium text-muted-foreground">
                  {filter === "action" ? (
                    <T>No pending decisions</T>
                  ) : filter === "relay" ? (
                    <T>No subthread updates yet</T>
                  ) : (
                    <T>No background activity yet</T>
                  )}
                </p>
              </div>
            ) : (
              visibleItems.map((item) => (
                <BackgroundRelayFeedRow
                  key={item.id}
                  environmentId={props.environmentId}
                  item={item}
                  timestampFormat={props.timestampFormat}
                  expanded={expandedIds.has(item.id)}
                  completed={props.completedIds.has(item.id)}
                  canExecuteAction={props.canExecuteAction}
                  onToggleExpanded={toggleExpanded}
                  onOpenThread={props.onOpenThread}
                  onExecuteAction={props.onExecuteAction}
                />
              ))
            )}
          </div>
        </>
      ) : null}
    </section>
  );

  if (props.mode === "popover" && props.onClosePopover) {
    return (
      <>
        <div
          aria-hidden="true"
          data-background-relay-scrim="true"
          onClick={props.onClosePopover}
          className="fixed inset-0 z-30 bg-black/20"
        />
        {card}
      </>
    );
  }
  return card;
}
