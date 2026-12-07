import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  InboxIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import type { BackgroundRelayHandledReason } from "../../backgroundRelayStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import {
  buildFeishuDirectSendInstruction,
  buildPendingDecisionInstruction,
  type BackgroundRelayArchivedItem,
  type BackgroundRelayArchiveReason,
  type BackgroundRelayFeedCounts,
  type BackgroundRelayFeedItem,
  type BackgroundRelayFilter,
  type BackgroundRelayTagKind,
  type PendingActionKind,
} from "./backgroundRelay.logic";

const TWO_STEP_CONFIRM_TIMEOUT_MS = 3500;
export const ACTIVE_RELAY_RENDER_LIMIT = 25;
export const ARCHIVE_RELAY_RENDER_LIMIT = 20;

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

function useArchiveReasonLabel(reason: BackgroundRelayArchiveReason): string {
  const gt = useGT();
  switch (reason) {
    case "system-handoff":
      return gt`System handoff filtered`;
    case "human-replied":
      return gt`Replied in main chat`;
    case "sender-settled":
      return gt`Thread settled`;
    case "feishu-sent":
      return gt`Sent to Feishu`;
    case "action-sent":
      return gt`Confirmed`;
    case "dismissed":
      return gt`Marked handled`;
    case "cleared-read":
      return gt`Cleared read`;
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
  readonly stackExpanded: boolean;
  readonly canExecuteAction: boolean;
  readonly onToggleExpanded: (id: MessageId) => void;
  readonly onToggleStackExpanded: (id: MessageId) => void;
  readonly onDismiss: (id: MessageId) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onExecuteAction: (
    id: MessageId,
    instruction: string,
    reason: Extract<BackgroundRelayHandledReason, "feishu-sent" | "action-sent">,
  ) => Promise<boolean>;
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
    (item.tagKind === "feishu"
      ? gt({ context: "fallback title for a Feishu relay item" })`Feishu message`
      : item.tagKind === "radar"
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

  const dispatchAction = (
    instruction: string,
    reason: Extract<BackgroundRelayHandledReason, "feishu-sent" | "action-sent">,
  ) => {
    setBusy(true);
    void props.onExecuteAction(item.id, instruction, reason).then((ok) => {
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
      data-background-relay-tab={item.tab}
      className={cn(
        "flex flex-col gap-1.5 border-b border-border/50 px-3 py-2.5 transition-colors last:border-b-0",
        item.isNew && "bg-primary/6",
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
        <div className="flex shrink-0 items-center gap-1">
          <span className="text-3xs text-muted-foreground tabular-nums">
            {formatDayAwareTimestamp(
              item.createdAt,
              props.timestampFormat,
              undefined,
              undefined,
              m,
            )}
          </span>
          <SharedTooltipTrigger
            label={gt`Mark handled and archive`}
            render={
              <button
                type="button"
                data-background-relay-dismiss={item.id}
                aria-label={gt`Mark handled`}
                onClick={() => props.onDismiss(item.id)}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-success/16 hover:text-success focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <CheckIcon aria-hidden="true" className="size-3" />
          </SharedTooltipTrigger>
        </div>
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

      {item.stackedHistory.length > 0 ? (
        <div className="flex flex-col gap-1 pt-0.5">
          <button
            type="button"
            data-background-relay-stack-toggle={item.id}
            aria-expanded={props.stackExpanded}
            onClick={() => props.onToggleStackExpanded(item.id)}
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed border-border/80 bg-muted/45 px-2 py-1 text-left text-3xs text-muted-foreground transition-colors hover:bg-muted/75 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="truncate tabular-nums">
              {gt`Auto-collapsed ${{ count: item.stackedHistory.length }} older updates`}
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5">
              {props.stackExpanded ? <T>Collapse</T> : <T>View</T>}
              <ChevronDownIcon
                aria-hidden="true"
                className={cn("size-3 transition-transform", props.stackExpanded && "rotate-180")}
              />
            </span>
          </button>
          {props.stackExpanded ? (
            <div
              data-background-relay-stack-list={item.id}
              className="flex flex-col gap-1 rounded-lg border border-border/55 bg-background/65 px-2 py-1.5"
            >
              {item.stackedHistory.map((older) => (
                <div
                  key={older.id}
                  className="flex items-start gap-1.5 text-3xs leading-snug text-muted-foreground"
                >
                  <span className="shrink-0 tabular-nums opacity-70">
                    {formatDayAwareTimestamp(
                      older.createdAt,
                      props.timestampFormat,
                      undefined,
                      undefined,
                      m,
                    )}
                  </span>
                  <span className="min-w-0 break-words">{older.summary}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {item.feishuDraft !== null ? (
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
          {item.feishuDraft !== null ? (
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
          {item.feishuDraft !== null ? (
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
                  "feishu-sent",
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
                  "action-sent",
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

function BackgroundRelayArchiveRow(props: {
  readonly environmentId: EnvironmentId;
  readonly item: BackgroundRelayArchivedItem;
  readonly timestampFormat: TimestampFormat;
  readonly onRestore: (id: MessageId) => void;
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
  const sourceLabel =
    senderShell?.title.trim() ||
    item.linkedSender?.title.trim() ||
    item.inferredTitle ||
    (item.tagKind === "feishu"
      ? gt({ context: "fallback title for a Feishu relay item" })`Feishu message`
      : item.tagKind === "radar"
        ? gt({ context: "fallback title for a background radar item" })`Background radar`
        : gt({ context: "sender of a message from another agent" })`Agent`);
  const reasonLabel = useArchiveReasonLabel(item.reason);

  return (
    <div
      data-background-relay-archive-item={item.id}
      data-background-relay-archive-reason={item.reason}
      className="flex items-start justify-between gap-2 border-b border-border/40 px-3 py-2 last:border-b-0"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5 text-3xs text-muted-foreground">
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
            {reasonLabel}
          </span>
          <span className="min-w-0 truncate text-foreground/75">{sourceLabel}</span>
          <span className="shrink-0 tabular-nums opacity-75">
            {formatDayAwareTimestamp(
              item.createdAt,
              props.timestampFormat,
              undefined,
              undefined,
              m,
            )}
          </span>
        </div>
        <p className="truncate text-3xs text-muted-foreground">{item.summary}</p>
      </div>
      {item.restorable ? (
        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          data-background-relay-restore={item.id}
          onClick={() => props.onRestore(item.id)}
        >
          <RotateCcwIcon />
          <T>Undo</T>
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Floating right-gutter card stacked directly below `ThreadDetailsCard` (exact same width,
 * rounded-2xl hairline-border family, zero backdrop-blur, zero heavy shadow, 0 polling).
 * Sizes naturally to its content with restrained min/max bounds so short feeds leave no empty
 * void while long feeds scroll smoothly inside the feed region without clipping header/archive.
 */
export function BackgroundRelayRail(props: {
  readonly environmentId: EnvironmentId;
  readonly activeItems: ReadonlyArray<BackgroundRelayFeedItem>;
  readonly archivedItems: ReadonlyArray<BackgroundRelayArchivedItem>;
  readonly counts: BackgroundRelayFeedCounts;
  readonly timestampFormat: TimestampFormat;
  readonly mode: "inline" | "popover";
  readonly collapsed: boolean;
  readonly canExecuteAction: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onClosePopover?: () => void;
  readonly onClearNewArrivals: () => void;
  readonly onDismissItem: (id: MessageId) => void;
  readonly onClearReadSubthreads: (ids: ReadonlyArray<MessageId>) => void;
  readonly onRestoreArchived: (id: MessageId) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onExecuteAction: (
    id: MessageId,
    instruction: string,
    reason: Extract<BackgroundRelayHandledReason, "feishu-sent" | "action-sent">,
  ) => Promise<boolean>;
}) {
  const { mode, onClosePopover } = props;
  const gt = useGT();
  const [filter, setFilter] = useState<BackgroundRelayFilter>("all");
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<MessageId>>(() => new Set());
  const [expandedStackIds, setExpandedStackIds] = useState<ReadonlySet<MessageId>>(() => new Set());
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [activeLimit, setActiveLimit] = useState(ACTIVE_RELAY_RENDER_LIMIT);
  const [archiveLimit, setArchiveLimit] = useState(ARCHIVE_RELAY_RENDER_LIMIT);
  const scrollRef = useRef<HTMLDivElement>(null);
  const topItemIdRef = useRef<MessageId | null>(props.activeItems[0]?.id ?? null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps newly prepended top items visible in the independent scroll container
  useEffect(() => {
    const topId = props.activeItems[0]?.id ?? null;
    if (topId !== null && topId !== topItemIdRef.current) {
      topItemIdRef.current = topId;
      if (scrollRef.current && scrollRef.current.scrollTop > 0) {
        scrollRef.current.scrollTop = 0;
      }
    }
  }, [props.activeItems]);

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

  const toggleStackExpanded = (id: MessageId) => {
    setExpandedStackIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filteredItems =
    filter === "all" ? props.activeItems : props.activeItems.filter((item) => item.tab === filter);
  const visibleItems = filteredItems.slice(0, activeLimit);
  const remainingActiveCount = Math.max(0, filteredItems.length - visibleItems.length);

  const visibleArchiveItems = props.archivedItems.slice(0, archiveLimit);
  const remainingArchiveCount = Math.max(
    0,
    props.archivedItems.length - visibleArchiveItems.length,
  );

  const subthreadIds = props.activeItems
    .filter((item) => item.tab === "subthread")
    .map((item) => item.id);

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
          ? "fixed top-[calc(var(--workspace-topbar-height)+0.5rem)] right-3 z-40 min-h-40 max-h-[min(68dvh,38rem)] w-[min(var(--thread-details-panel-width,21rem),calc(100vw-1.5rem))]"
          : isCollapsed
            ? "shrink-0"
            : "min-h-0 flex-initial max-h-152",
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
          <span
            data-background-relay-count-pill="true"
            data-has-action={props.counts.action > 0 ? "true" : "false"}
            className={cn(
              "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums",
              props.counts.action > 0
                ? "bg-warning/18 text-warning"
                : "bg-muted text-muted-foreground",
            )}
          >
            {props.counts.all}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {!isCollapsed ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              data-background-relay-clear-read="true"
              disabled={subthreadIds.length === 0}
              onClick={() => props.onClearReadSubthreads(subthreadIds)}
            >
              <T>Clear read</T>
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
          <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/50 px-2.5 py-1.5">
            <div
              className="flex items-center gap-0.5"
              role="tablist"
              aria-label={gt`Filter background activity`}
            >
              {(
                [
                  { id: "all", label: gt`All`, count: props.counts.all, dotClass: null },
                  {
                    id: "action",
                    label: gt`Needs decision`,
                    count: props.counts.action,
                    dotClass: props.counts.action > 0 ? "bg-warning" : null,
                  },
                  {
                    id: "feishu",
                    label: gt({ context: "filter tab for Feishu relay items" })`Feishu`,
                    count: props.counts.feishu,
                    dotClass: props.counts.feishu > 0 ? "bg-info" : null,
                  },
                  {
                    id: "subthread",
                    label: gt`Subthreads`,
                    count: props.counts.subthread,
                    dotClass: null,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab.id}
                  onClick={() => {
                    setFilter(tab.id);
                    setActiveLimit(ACTIVE_RELAY_RENDER_LIMIT);
                  }}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap tabular-nums transition-colors focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                    filter === tab.id
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.dotClass !== null ? (
                    <span
                      aria-hidden="true"
                      className={cn("size-1.5 shrink-0 rounded-full", tab.dotClass)}
                    />
                  ) : null}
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
              <div className="flex min-h-24 flex-col items-center justify-center gap-1 px-4 py-7 text-center">
                <p className="text-xs text-muted-foreground">
                  {filter === "action" ? (
                    <T>No pending decisions</T>
                  ) : filter === "feishu" ? (
                    <T>No pending Feishu messages</T>
                  ) : filter === "subthread" ? (
                    <T>No unread subthread updates</T>
                  ) : (
                    <T>All caught up</T>
                  )}
                </p>
              </div>
            ) : (
              <>
                {visibleItems.map((item) => (
                  <BackgroundRelayFeedRow
                    key={item.id}
                    environmentId={props.environmentId}
                    item={item}
                    timestampFormat={props.timestampFormat}
                    expanded={expandedIds.has(item.id)}
                    stackExpanded={expandedStackIds.has(item.id)}
                    canExecuteAction={props.canExecuteAction}
                    onToggleExpanded={toggleExpanded}
                    onToggleStackExpanded={toggleStackExpanded}
                    onDismiss={props.onDismissItem}
                    onOpenThread={props.onOpenThread}
                    onExecuteAction={props.onExecuteAction}
                  />
                ))}
                {remainingActiveCount > 0 ? (
                  <div className="flex justify-center border-t border-border/40 px-3 py-2">
                    <Button
                      type="button"
                      size="micro"
                      variant="ghost-muted"
                      data-background-relay-load-more="active"
                      onClick={() => setActiveLimit((limit) => limit + ACTIVE_RELAY_RENDER_LIMIT)}
                    >
                      <T>
                        Load more (<Var>{remainingActiveCount}</Var>)
                      </T>
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>

          {props.archivedItems.length > 0 ? (
            <div
              data-background-relay-archive="true"
              className="shrink-0 border-t border-border/60 bg-muted/30"
            >
              <button
                type="button"
                data-background-relay-archive-toggle="true"
                aria-expanded={archiveOpen}
                onClick={() => setArchiveOpen((open) => !open)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="tabular-nums">
                  {gt`Handled & auto-archived (${{ count: props.archivedItems.length }})`}
                </span>
                <ChevronDownIcon
                  aria-hidden="true"
                  className={cn("size-3.5 transition-transform", archiveOpen && "rotate-180")}
                />
              </button>
              {archiveOpen ? (
                <div
                  data-background-relay-archive-list="true"
                  className="max-h-52 overflow-y-auto overscroll-y-contain border-t border-border/45"
                >
                  {visibleArchiveItems.map((archivedItem) => (
                    <BackgroundRelayArchiveRow
                      key={archivedItem.id}
                      environmentId={props.environmentId}
                      item={archivedItem}
                      timestampFormat={props.timestampFormat}
                      onRestore={props.onRestoreArchived}
                    />
                  ))}
                  {remainingArchiveCount > 0 ? (
                    <div className="flex justify-center border-t border-border/40 px-3 py-1.5">
                      <Button
                        type="button"
                        size="micro"
                        variant="ghost-muted"
                        data-background-relay-load-more="archive"
                        onClick={() =>
                          setArchiveLimit((limit) => limit + ARCHIVE_RELAY_RENDER_LIMIT)
                        }
                      >
                        <T>
                          Load more (<Var>{remainingArchiveCount}</Var>)
                        </T>
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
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
