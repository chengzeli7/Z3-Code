import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { MessageId, type TurnItemId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import { agentWorkingDirectories } from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { use, useState } from "react";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  GitForkIcon,
  ReplyIcon,
} from "lucide-react";
import { APP_BASE_NAME } from "~/branding";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button, InlineButton } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import {
  readResponseSubagents,
  useAssistantMessageText,
  useQuietThreadShell,
} from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import {
  resolveAssistantMessageCopyState,
  type TimelineBackgroundOrigin,
} from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AssistantTurnAvatar } from "./ChatAvatar";
import { findRevealRef } from "./markdownFindContext";
import { useTallEnoughToFold } from "./useTallEnoughToFold";

const COLLAPSED_BACKGROUND_REPLY_FADE_MASK =
  "linear-gradient(to bottom, black calc(100% - 2rem), transparent)";

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  if (row.backgroundOrigin !== undefined) {
    return <BackgroundReplyAssistantRow row={row} origin={row.backgroundOrigin} />;
  }
  return <DirectAssistantTimelineRow row={row} />;
}

function DirectAssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const messageText =
    !row.message.streaming && !row.suppressEmptyResponse && text.trim().length === 0
      ? gt`(empty response)`
      : text;

  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5">
        {ctx.chatAvatars && row.showAssistantAvatar ? (
          <AssistantTurnAvatar
            environmentId={ctx.activeThreadEnvironmentId}
            runId={row.message.runId}
            runs={ctx.runs}
          />
        ) : null}
        <div className="min-w-0 overflow-x-clip">
          <MessageAuthorHeading>{APP_BASE_NAME}</MessageAuthorHeading>
          <div data-thread-find-text="true">
            <AssistantCitationSource
              messageId={row.message.id}
              {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
              itemKey={row.id}
              request={ctx.citationRequest}
              listRef={ctx.listRef}
            >
              <ChatMarkdown
                text={messageText}
                renderInsights
                previewMarkdownFences
                cwd={ctx.markdownCwd}
                agentDirectories={() =>
                  ctx.threadRef && row.projectedItem
                    ? agentWorkingDirectories(readThreadTurnItems(ctx.threadRef), row.projectedItem)
                    : []
                }
                threadRef={ctx.threadRef ?? undefined}
                isStreaming={Boolean(row.message.streaming)}
                streamingId={row.message.id}
                lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
                skills={ctx.skills}
                headingLevelOffset={MESSAGE_HEADING_LEVEL}
                onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                onRunShellCommand={ctx.onRunShellCommand}
                onImageExpand={ctx.onImageExpand}
              />
            </AssistantCitationSource>
          </div>
          {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
            <div className="mt-1.5 flex">
              <AssistantStatusBadge status="interrupted" />
            </div>
          ) : null}
          {row.showAssistantMeta ? (
            <AssistantMessageMeta
              className="mt-1.5"
              projectedItem={row.projectedItem}
              message={row.message}
              showCopyButton={row.showAssistantCopyButton}
              copyStreaming={row.assistantCopyStreaming}
            />
          ) : null}
        </div>
      </div>
    </>
  );
}

/**
 * Assistant output responding to a subthread/background inbound message. Rendered inside a
 * light-tinted card with a clickable source anchor and one-click collapse so replies to
 * background relays never blend into direct conversation with the user.
 */
function BackgroundReplyAssistantRow({
  row,
  origin,
}: {
  row: Extract<TimelineRow, { kind: "message" }>;
  origin: TimelineBackgroundOrigin;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const messageText =
    !row.message.streaming && !row.suppressEmptyResponse && text.trim().length === 0
      ? gt`(empty response)`
      : text;
  const senderRef =
    origin.linkedSender ??
    (origin.senderThreadId === undefined
      ? null
      : scopeThreadRef(ctx.activeThreadEnvironmentId, origin.senderThreadId));
  const senderShell = useQuietThreadShell(origin.attribution === "agent" ? senderRef : null);
  const linkedSenderEnvironment = useEnvironment(origin.linkedSender?.environmentId ?? null);
  const senderTitle = senderShell?.title.trim() || origin.linkedSender?.title.trim();
  const senderLabel =
    origin.attribution === "t3code"
      ? gt({ context: "label for a background update sent by Z3 Code" })`Background update`
      : senderTitle || gt({ context: "sender of a message from another agent" })`Agent`;
  const canOpenSender =
    senderRef !== null && (origin.linkedSender === undefined || linkedSenderEnvironment !== null);
  const replyKey = row.message.runId ?? row.id;
  const isCited = ctx.citationRequest?.citation.messageId === row.message.id;
  const collapsed =
    ctx.collapsedBackgroundReplyIds.has(replyKey) && !row.message.streaming && !isCited;
  const [bodyExpanded, setBodyExpanded] = useState(false);
  const revealRef = findRevealRef(() => {
    ctx.onRevealBackgroundReply(replyKey);
    setBodyExpanded(true);
  });
  const canPreviewFold =
    !collapsed &&
    !row.message.streaming &&
    !ctx.findActive &&
    !isCited &&
    messageText.trim().length > 0;
  const { ref: bodyContentRef, tallEnough: canFoldBody } = useTallEnoughToFold(canPreviewFold);
  const isBodyFolded = canFoldBody && !bodyExpanded;
  const summaryLine =
    messageText
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";

  return (
    <div className="relative min-w-0 py-0.5">
      {ctx.chatAvatars && row.showAssistantAvatar ? (
        <AssistantTurnAvatar
          environmentId={ctx.activeThreadEnvironmentId}
          runId={row.message.runId}
          runs={ctx.runs}
        />
      ) : null}
      <div
        data-background-reply-card="true"
        data-background-reply-collapsed={collapsed ? "true" : "false"}
        className="min-w-0 overflow-hidden rounded-xl border border-border/65 bg-card/55 dark:bg-card/45"
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-2 px-3 py-1.5 text-xs",
            !collapsed && "border-b border-border/45",
          )}
        >
          <CornerDownRightIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground/80"
          />
          <span className="shrink-0 text-muted-foreground">
            <T>Replying to</T>
          </span>
          {senderRef && canOpenSender ? (
            <InlineButton
              tone="default"
              onClick={() => ctx.onOpenThread(senderRef.threadId, senderRef.environmentId)}
            >
              <span className="max-w-52 truncate">{senderLabel}</span>
              <ArrowUpRightIcon
                aria-hidden="true"
                className="size-3 shrink-0 text-muted-foreground"
              />
            </InlineButton>
          ) : (
            <span className="max-w-52 truncate font-medium text-foreground/85">{senderLabel}</span>
          )}
          {collapsed && summaryLine ? (
            <span className="min-w-0 flex-1 truncate text-muted-foreground/80">{summaryLine}</span>
          ) : null}
          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            {row.message.streaming ? (
              <span className="text-2xs text-muted-foreground">
                <T>Responding…</T>
              </span>
            ) : null}
            {!row.message.streaming ? (
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                aria-expanded={!collapsed}
                data-scroll-anchor-ignore
                onClick={() => ctx.onToggleBackgroundReply(replyKey)}
              >
                {collapsed ? <T>Expand</T> : <T>Collapse</T>}
                <ChevronDownIcon
                  aria-hidden="true"
                  className={cn("transition-transform", !collapsed && "rotate-180")}
                />
              </Button>
            ) : null}
          </div>
        </div>
        {!collapsed || ctx.findActive ? (
          <div ref={revealRef} hidden={collapsed} className="min-w-0 overflow-x-clip px-3 py-2.5">
            <MessageAuthorHeading>{APP_BASE_NAME}</MessageAuthorHeading>
            <div
              data-thread-find-text="true"
              className={cn("relative", isBodyFolded && "max-h-56 overflow-hidden")}
              style={
                isBodyFolded
                  ? {
                      WebkitMaskImage: COLLAPSED_BACKGROUND_REPLY_FADE_MASK,
                      maskImage: COLLAPSED_BACKGROUND_REPLY_FADE_MASK,
                    }
                  : undefined
              }
            >
              <div ref={bodyContentRef}>
                <AssistantCitationSource
                  messageId={row.message.id}
                  {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
                  itemKey={row.id}
                  request={ctx.citationRequest}
                  listRef={ctx.listRef}
                >
                  <ChatMarkdown
                    text={messageText}
                    renderInsights
                    previewMarkdownFences
                    cwd={ctx.markdownCwd}
                    agentDirectories={() =>
                      ctx.threadRef && row.projectedItem
                        ? agentWorkingDirectories(
                            readThreadTurnItems(ctx.threadRef),
                            row.projectedItem,
                          )
                        : []
                    }
                    threadRef={ctx.threadRef ?? undefined}
                    isStreaming={Boolean(row.message.streaming)}
                    streamingId={row.message.id}
                    lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
                    skills={ctx.skills}
                    headingLevelOffset={MESSAGE_HEADING_LEVEL}
                    onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                    onRunShellCommand={ctx.onRunShellCommand}
                    onImageExpand={ctx.onImageExpand}
                  />
                </AssistantCitationSource>
              </div>
            </div>
            {canFoldBody ? (
              <div className="mt-1.5 flex items-center justify-end">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  aria-expanded={bodyExpanded}
                  data-scroll-anchor-ignore
                  onClick={() => setBodyExpanded((value) => !value)}
                >
                  {bodyExpanded ? <T>Show less</T> : <T>Show full response</T>}
                </Button>
              </div>
            ) : null}
            {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
              <div className="mt-1.5 flex">
                <AssistantStatusBadge status="interrupted" />
              </div>
            ) : null}
            {row.showAssistantMeta ? (
              <AssistantMessageMeta
                className="mt-2"
                projectedItem={row.projectedItem}
                message={row.message}
                showCopyButton={row.showAssistantCopyButton}
                copyStreaming={row.assistantCopyStreaming}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>{APP_BASE_NAME}</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          previewMarkdownFences
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
              () => setBusy(false),
            );
          }}
          aria-label={gt`Fork from this response`}
        />
      }
      label={
        <>
          <T>Fork from this response</T>
        </>
      }
    >
      <GitForkIcon className={cn("size-3", busy && "motion-safe:animate-pulse")} />
    </SharedTooltipTrigger>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();

  return (
    <div
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200",
        alwaysVisible || !message.streaming
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {!message.streaming && projectedItem ? (
        <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
      ) : null}
      {!message.streaming && (
        <SharedTooltipTrigger
          render={<p className="text-muted-foreground text-xs tabular-nums" />}
          label={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
        >
          {formatDayAwareTimestamp(message.updatedAt, ctx.timestampFormat, undefined, undefined, m)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = () => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={reply}
          aria-label={gt`Reply to this response`}
        />
      }
      label={
        <>
          <T>Reply to this response</T>
        </>
      }
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="html-preview-lane min-w-0 px-1">
      <HtmlRenderFrame
        key={row.htmlRender.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        htmlRender={row.htmlRender}
        threadRef={ctx.threadRef ?? undefined}
        onFullscreenChange={onFullscreenChange}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}
