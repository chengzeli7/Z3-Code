import { useGuaguaDisplayNameIf } from "~/guaguaAvatarStore";
import { AssistantTurnAvatar } from "./ChatAvatar";
import { APP_BASE_NAME } from "../../branding";
import { ReadAloudButton, toastReadAloudError } from "./ReadAloudButton";
import {
  clearReadAloudHover,
  hoverReadAloudWord,
  jumpReadAloudOnClick,
  readAloudHighlightRoot,
} from "../../speech/readAloudHighlight";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import {
  hasCodexGenUiAutomationCandidate,
  renderCodexGenUiAutomationsForCopy,
} from "@t3tools/shared/codexGenUiAutomations";
import { MessageId, type TurnItemId } from "@t3tools/contracts";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import {
  agentDelegateWorktrees,
  agentWorkingDirectories,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { use, useState } from "react";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { GitForkIcon, LayoutGridIcon, ReplyIcon } from "lucide-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { readResponseSubagents, useAssistantMessageText } from "../../state/entities";
import { MANAGER_AVATAR_CLASS_NAME } from "./chatAvatar.logic";
import { MessageCopyButton } from "./MessageCopyButton";
import { resolveMessageAutomationMetadata, useAutomationCopyLabels } from "./AutomationDisplayCard";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readEnvironmentThreadsWithFamily, readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function ReplyAvatar({ row }: { row: Extract<TimelineRow, { kind: "message" | "html-render" }> }) {
  const ctx = use(TimelineRowCtx);
  return ctx.chatAvatars && row.showAssistantAvatar ? (
    <AssistantTurnAvatar
      environmentId={ctx.activeThreadEnvironmentId}
      guaguaAvatarSrc={row.guaguaAvatarSrc}
      runId={row.kind === "message" ? row.message.runId : row.runId}
      runs={ctx.runs}
      isGuaguaManager={ctx.isGuaguaManager === true}
      avatarShape={ctx.chatAvatars.shape}
      className={ctx.managerChat ? MANAGER_AVATAR_CLASS_NAME : undefined}
    />
  ) : null;
}

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const guaguaDisplayName = useGuaguaDisplayNameIf(ctx.isGuaguaManager === true);
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const readAloudId = `${ctx.routeThreadKey}:${row.message.id}`;
  const messageText =
    !row.message.streaming && !row.suppressEmptyResponse && text.trim().length === 0
      ? gt`(empty response)`
      : text;
  const automationMetadata = hasCodexGenUiAutomationCandidate(messageText)
    ? resolveMessageAutomationMetadata(
        row.message.automations,
        ctx.automationMetadataIndex,
        row.message.runId,
        row.message.id,
      )
    : undefined;
  const automationCopyLabels = useAutomationCopyLabels(ctx.timestampFormat);
  const readAloudSourceText = hasCodexGenUiAutomationCandidate(text)
    ? renderCodexGenUiAutomationsForCopy(text, automationMetadata, automationCopyLabels)
    : text;

  return (
    <>
      <div className={cn("relative min-w-0 px-1", row.groupedWithPrevious ? "pb-0.5" : "py-0.5")}>
        <ReplyAvatar row={row} />
        <div className="min-w-0 overflow-x-clip">
          <MessageAuthorHeading>{guaguaDisplayName ?? APP_BASE_NAME}</MessageAuthorHeading>
          <div
            data-thread-find-text="true"
            data-follows-html={row.groupedWithPrevious || undefined}
            ref={readAloudHighlightRoot(readAloudId)}
            onMouseMove={(event) => hoverReadAloudWord(readAloudId, event.nativeEvent)}
            onMouseLeave={() => clearReadAloudHover(readAloudId)}
            onClick={(event) => {
              const reading = jumpReadAloudOnClick(
                readAloudId,
                readAloudSourceText,
                event.nativeEvent,
              );
              if (reading)
                void reading.then(() => toastReadAloudError(readAloudId, gt`Could not read aloud`));
            }}
          >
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
                renderAutomations
                automationMetadata={automationMetadata}
                timestampFormat={ctx.timestampFormat}
                previewMarkdownFences
                cwd={ctx.markdownCwd}
                agentDirectories={() => {
                  const { threadRef, markdownCwd } = ctx;
                  const reply = row.projectedItem;
                  if (!threadRef || !reply || !markdownCwd) return [];
                  const items = readThreadTurnItems(threadRef);
                  const visited = agentWorkingDirectories(items, reply, markdownCwd);
                  return [
                    () => visited,
                    async () =>
                      agentDelegateWorktrees(
                        items,
                        reply,
                        [markdownCwd, ...visited],
                        await readEnvironmentThreadsWithFamily(
                          threadRef.environmentId,
                          reply.sourceThreadId,
                        ),
                      ),
                  ];
                }}
                threadRef={ctx.threadRef ?? undefined}
                isStreaming={Boolean(row.message.streaming)}
                streamingId={row.message.id}
                lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
                skills={ctx.skills}
                headingLevelOffset={MESSAGE_HEADING_LEVEL}
                onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                onRunShellCommand={ctx.onRunShellCommand}
                onImageExpand={ctx.onImageExpand}
                mediaSizes={row.message.mediaSizes}
              />
            </AssistantCitationSource>
          </div>
          {row.projectedItem?.item.status === "interrupted" && (
            <InterruptedReply text={text} local={row.projectedItem.visibility === "local"} />
          )}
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

/** A phone Home Screen widget an agent saved; only the mobile app can place it. */
export function HomeWidgetTimelineRow() {
  return (
    <div className="mx-1 flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-sm">
      <LayoutGridIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="font-medium">
          <T>Home Screen widget</T>
        </p>
        <p className="text-muted-foreground text-xs">
          <T>
            Home Screen widgets aren't supported on this platform. The next version of the Z3 Code
            phone app can add this widget.
          </T>
        </p>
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
  const automationMetadata = hasCodexGenUiAutomationCandidate(row.text)
    ? resolveMessageAutomationMetadata(undefined, ctx.automationMetadataIndex, null, row.id)
    : undefined;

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
          renderAutomations
          automationMetadata={automationMetadata}
          timestampFormat={ctx.timestampFormat}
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
  const automationCopyLabels = useAutomationCopyLabels(ctx.timestampFormat);
  const messageAutomations =
    message.text && hasCodexGenUiAutomationCandidate(message.text)
      ? resolveMessageAutomationMetadata(
          message.automations,
          ctx.automationMetadataIndex,
          message.runId,
          message.id,
        )
      : undefined;
  const readAloudText =
    message.text && hasCodexGenUiAutomationCandidate(message.text)
      ? renderCodexGenUiAutomationsForCopy(message.text, messageAutomations, automationCopyLabels)
      : message.text;

  return (
    <div
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums",
        // The buttons come when the reply ends. The room is there before, so nothing below moves.
        ctx.managerChat && "min-h-6 pointer-coarse:min-h-8",
        className,
      )}
    >
      <div
        data-assistant-actions=""
        className={cn(
          "flex items-center gap-2 empty:hidden",
          !alwaysVisible &&
            message.streaming &&
            "opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100 motion-reduce:transition-none",
        )}
      >
        {!ctx.managerChat &&
        projectedItem &&
        projectedItem.item.status !== "completed" &&
        projectedItem.item.status !== "interrupted" ? (
          <AssistantStatusBadge status={projectedItem.item.status} />
        ) : null}
        <AssistantCopyButton
          message={message}
          showCopyButton={showCopyButton}
          streaming={copyStreaming}
          automations={messageAutomations}
          automationLabels={automationCopyLabels}
        />
        {projectedItem?.item.type === "assistant_message" ? (
          <AssistantForkButton projectedItem={projectedItem} />
        ) : null}
        {!message.streaming && projectedItem ? (
          <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
        ) : null}
        {!copyStreaming && readAloudText?.trim() && (
          <ReadAloudButton id={`${ctx.routeThreadKey}:${message.id}`} text={readAloudText} />
        )}
      </div>
      {!message.streaming && (
        <SharedTooltipTrigger
          render={<p className="text-muted-foreground text-xs tabular-nums" />}
          label={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
        >
          {formatDayAwareTimestamp(message.updatedAt, "bubble", undefined, undefined, m)}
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

function InterruptedReply({ text, local }: { text: string; local: boolean }) {
  const gt = useGT();
  const { canOperateThread, onSendAppMessage } = use(TimelineRowCtx);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const ending = Array.from(text.trim()).slice(-160).join("");
  return (
    <div
      data-interrupted-reply=""
      className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
    >
      <span>{gt`Reply interrupted`}</span>
      {local && canOperateThread && onSendAppMessage && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setFailed(false);
            const prompt = ending
              ? gt`Continue the interrupted reply ending with “${{ ending }}”.`
              : gt`Continue the interrupted reply.`;
            void onSendAppMessage(prompt)
              .catch(() => setFailed(true))
              .finally(() => setBusy(false));
          }}
        >{gt`Continue reply`}</Button>
      )}
      {failed && (
        <span role="alert" className="text-destructive">{gt`Could not send. Try again.`}</span>
      )}
    </div>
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
  automations,
  automationLabels,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
  automations?:
    | Readonly<
        Record<string, import("@t3tools/shared/codexGenUiAutomations").AutomationDisplayMetadata>
      >
    | undefined;
  automationLabels?:
    | import("@t3tools/shared/codexGenUiAutomations").AutomationCopyFormatLabels
    | undefined;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
    automations,
    automationLabels,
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
  const frame = (
    <HtmlRenderFrame
      key={row.htmlRender.attachmentId}
      environmentId={ctx.activeThreadEnvironmentId}
      htmlRender={row.htmlRender}
      inBubble={ctx.managerChat === true}
      threadRef={ctx.threadRef ?? undefined}
      onFullscreenChange={onFullscreenChange}
    />
  );
  if (!ctx.managerChat) return <div className="html-preview-lane min-w-0 px-1">{frame}</div>;
  return (
    <div className={cn("relative min-w-0 px-1", !row.groupedWithPrevious && "pt-0.5")}>
      <ReplyAvatar row={row} />
      <div
        data-manager-html=""
        data-follows-html={row.groupedWithPrevious || undefined}
        data-continues-html={row.groupedWithNext || undefined}
      >
        {frame}
      </div>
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
