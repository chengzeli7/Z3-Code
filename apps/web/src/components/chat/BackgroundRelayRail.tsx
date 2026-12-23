import type { EnvironmentId, ThreadId, WorkflowRunsSnapshot } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ClockIcon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  InboxIcon,
  MessageSquarePlusIcon,
  MessagesSquareIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { cn } from "~/lib/utils";
import {
  guaguaDraftKey,
  guaguaDraftQuestionPrefix,
  guaguaOrphanKey,
  useGuaguaRailStore,
  type GuaguaCardExitCommand,
  type GuaguaExecutionReceipt,
  type GuaguaTrackedSubmission,
} from "../../backgroundRelayStore";
import { useQuietThreadShells } from "../../state/entities";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  GUAGUA_BANNER_COLLAPSE_MS,
  GUAGUA_EXIT_COLLAPSE_MS,
  GUAGUA_EXIT_FADE_MS,
  mergeLiveAndExitingItems,
  prefersReducedMotion,
  type GuaguaCardExitPhase,
  type GuaguaExitingCardEntry,
} from "./guaguaCardExit.logic";
import type { GuaguaBringToChatInput } from "./guaguaCardQuote";
import {
  adaptGuaguaRelayModel,
  compactGuaguaQuoteText,
  countGuaguaActionableNeeds,
  isFeishuSending,
  supersededFeishuSubmissionKeys,
  focusGuaguaRelayModelOnFeishu,
  groupFeishuSources,
  type FeishuSource,
  summarizeGuaguaRelaySnapshot,
  resolveGuaguaExecutionOutcome,
  validateFeishuEditDraft,
  type GuaguaBriefMetricTone,
  type GuaguaCardKind,
  type GuaguaExecutionReceiptKind,
  type GuaguaFeishuCard,
  type GuaguaGenericDecisionCard,
  type GuaguaHandoffCard,
  type GuaguaNeedsItem,
  type GuaguaOrphanChildItem,
  type GuaguaPrCard,
  type GuaguaRelaySnapshotSummary,
  type GuaguaRelayTab,
  type GuaguaRelayViewModel,
  type GuaguaSummaryCard,
  type GuaguaWorkflowKind,
  type GuaguaWorkingItem,
} from "./guaguaRelayAdapter";

const TWO_STEP_ARM_MS = 3500;
const FEEDBACK_BANNER_MS = 5000;
const FEISHU_DRAFT_MAX_CHARS = 800;

const EMPTY_PENDING_SUBMISSIONS: ReadonlyArray<GuaguaTrackedSubmission> = [];
const EMPTY_RECENT_RECEIPTS: ReadonlyArray<GuaguaExecutionReceipt> = [];

interface GuaguaSubmitContext {
  readonly code: string;
  readonly cardKind: GuaguaCardKind;
  readonly title: string;
  readonly shadowMode: boolean;
  readonly instantDismiss?: boolean;
}

function formatWorkflowLabel(gt: ReturnType<typeof useGT>, kind: GuaguaWorkflowKind): string {
  switch (kind) {
    case "pr_watch":
      return gt`PR watch`;
    case "feishu":
      return gt`Feishu message`;
    case "brief":
      return gt`Daily brief`;
    case "handoff":
      return gt`Task receipt`;
    case "linear":
      return gt`Linear update`;
    case "shadow_exit":
      return gt`Mode switch`;
    case "alert":
      return gt`Health alert`;
    default:
      return gt`Background task`;
  }
}

const FEISHU_REDRAFT_DETAIL_RE =
  /refresh|redraft|re-draft|update|follow[-_]?up|new[-_]?message|新消息|更新草稿|刷新/i;
const TRAILING_TRIAL_LABEL_RE = /\s*[（(](?:试跑|影子期|影子仅记录|trial)[）)]\s*$/i;

function formatCleanChoiceLabel(choice: string): string {
  const cleaned = choice.replace(TRAILING_TRIAL_LABEL_RE, "").trim();
  return cleaned.length > 0 ? cleaned : choice;
}

function formatWorkingStatusLabel(
  gt: ReturnType<typeof useGT>,
  item: Extract<GuaguaWorkingItem, { readonly kind: "workflow-run" }>,
): string {
  if (item.stepKind === "paused") return gt`Paused`;
  if (isFeishuSending(item)) return gt`Sending…`;
  if (item.stepKind === "retry_wait") return gt`Waiting to retry`;
  switch (item.workflowKind) {
    case "feishu": {
      const detailOrTitle = `${item.detail ?? ""} ${item.title ?? ""}`;
      if (item.stepKind === "recheck_wait" || FEISHU_REDRAFT_DETAIL_RE.test(detailOrTitle)) {
        return gt`New message arrived, updating draft…`;
      }
      return gt`Drafting reply…`;
    }
    case "pr_watch":
      return gt`Watching CI & reviews…`;
    default:
      return gt`Processing in background…`;
  }
}

export function formatGuaguaExecutionReceiptMessage(
  resolve: MessageResolver,
  receiptKind: GuaguaExecutionReceiptKind,
  title: string,
): string {
  switch (receiptKind) {
    case "dismissed":
      return resolve(msg`Dismissed: ${{ title }}`);
    case "dismissed_no_send":
      return resolve(msg`Dismissed without sending to Feishu: ${{ title }}`);
    case "dismissed_no_merge":
      return resolve(msg`Deferred PR merge: ${{ title }}`);
    case "feishu_shadow":
      return resolve(msg`Trial run complete (not sent to Feishu): ${{ title }}`);
    case "feishu_unverified":
      return resolve(msg`Delivery unconfirmed. Check Feishu before retrying: ${{ title }}`);
    case "feishu_sent":
      return resolve(msg`Sent Feishu reply: ${{ title }}`);
    case "pr_shadow":
      return resolve(msg`Trial merge complete (PR not merged): ${{ title }}`);
    case "pr_merged":
      return resolve(msg`Merged PR: ${{ title }}`);
    case "handoff_rework":
      return resolve(msg`Sent back to child thread for rework: ${{ title }}`);
    case "blocked":
      return resolve(msg`Not executed (blocked or stopped): ${{ title }}`);
    default:
      return resolve(msg`Completed: ${{ title }}`);
  }
}

const LIVE_MERGE_CHOICES: ReadonlySet<string> = new Set([
  "Squash 合并",
  "普通合并",
  "Merge 合并",
  "合并",
  "Squash and merge",
  "Merge pull request",
]);

export interface GuaguaAnswerInput {
  readonly runId: string;
  readonly name: string;
  readonly choice: string;
  readonly reason?: string;
}

export type { GuaguaBringToChatInput };

interface GuaguaExitTimerPair {
  readonly collapseTimer: number;
  readonly finishTimer: number;
}

function ExitAnimatedCard(props: {
  readonly exitPhase: GuaguaCardExitPhase | null;
  readonly spacing?: "sm" | "md";
  readonly children: ReactNode;
}) {
  const isExiting = props.exitPhase !== null;
  const isCollapsing = props.exitPhase === "collapsing";
  return (
    <div
      data-guagua-exit-wrapper="true"
      data-guagua-exit-phase={props.exitPhase ?? "idle"}
      className={cn(
        "grid min-w-0 grid-cols-1 transition-[grid-template-rows,margin-bottom] duration-200 ease-out motion-reduce:transition-none",
        isCollapsing
          ? "mb-0 grid-rows-[0fr]"
          : cn("grid-rows-[1fr] last:mb-0", props.spacing === "sm" ? "mb-1.5" : "mb-2"),
      )}
    >
      <div className={cn("min-h-0 min-w-0", isExiting ? "overflow-hidden" : "overflow-visible")}>
        <div
          className={cn(
            "min-w-0 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none motion-reduce:transform-none",
            isExiting && "pointer-events-none -translate-y-1 scale-[0.985] opacity-0",
          )}
        >
          {props.children}
        </div>
      </div>
    </div>
  );
}

function isLiveMergeChoice(choice: string, shadowMode: boolean): boolean {
  if (shadowMode) return false;
  return LIVE_MERGE_CHOICES.has(choice.trim());
}

function TwoStepAnswerButton(props: {
  readonly idleLabel: string;
  readonly confirmLabel: string;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const [armed, setArmed] = useState(false);
  const timerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the two-step arming timeout on unmount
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
    }, TWO_STEP_ARM_MS);
  };

  return (
    <Button
      type="button"
      size="micro"
      variant={armed ? "warning-outline" : "default"}
      disabled={props.busy || props.disabled}
      data-guagua-action-armed={armed ? "true" : "false"}
      onClick={handleClick}
    >
      {props.busy ? gt`Submitting…` : armed ? props.confirmLabel : props.idleLabel}
    </Button>
  );
}

function RelayMarkdownBody(props: {
  readonly text: string;
  readonly maxHeightClass?: string;
  readonly fullBodyCode?: string;
  readonly summaryBodyCode?: string;
}) {
  return (
    <div
      data-guagua-full-body={props.fullBodyCode}
      data-guagua-summary-body={props.summaryBodyCode}
      className={cn(
        props.maxHeightClass ?? "max-h-56",
        "overflow-y-auto rounded-lg border border-border/60 bg-card/70 px-2.5 py-2",
      )}
    >
      <ChatMarkdown
        text={props.text}
        cwd={undefined}
        isStreaming={false}
        parseRawHtml={false}
        className="text-2xs leading-relaxed text-muted-foreground [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_h1]:mt-2 [&_h1]:mb-1 [&_h1]:text-xs [&_h1]:font-semibold [&_h1]:text-foreground [&_h2]:mt-2 [&_h2]:mb-1 [&_h2]:text-xs [&_h2]:font-semibold [&_h2]:text-foreground [&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:text-2xs [&_h3]:font-semibold [&_h3]:text-foreground [&_blockquote]:my-1 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-2 [&_blockquote]:text-foreground/90 [&_ul]:my-1 [&_ul]:pl-3.5 [&_ol]:my-1 [&_ol]:pl-3.5 [&_li]:my-0.5 [&_p]:my-1 [&_strong]:font-medium [&_strong]:text-foreground"
      />
    </div>
  );
}

function CardHeaderRow(props: {
  readonly code: string;
  readonly label: string;
  readonly timestamp: string;
  readonly timestampFormat: TimestampFormat;
  readonly badge?: string | null;
  readonly badgeTone?: "warning" | "info" | "muted";
}) {
  const m = useMessages();
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-3xs font-semibold leading-tight text-foreground">
          {props.code}
        </span>
        {props.badge ? (
          <span
            className={cn(
              "shrink-0 rounded px-1.5 py-0.5 text-3xs font-medium leading-tight",
              props.badgeTone === "warning"
                ? "bg-warning/16 text-warning"
                : props.badgeTone === "info"
                  ? "bg-info/14 text-info"
                  : "bg-muted text-muted-foreground",
            )}
          >
            {props.badge}
          </span>
        ) : null}
        <span className="min-w-0 truncate text-3xs text-muted-foreground">{props.label}</span>
      </div>
      <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
        {formatDayAwareTimestamp(props.timestamp, props.timestampFormat, undefined, undefined, m)}
      </span>
    </div>
  );
}

function feishuDraftKey(
  input: Parameters<typeof guaguaDraftKey>[0],
  version: number | null | undefined,
) {
  // Keep a delimiter after the revision so prefix deletion cannot match a longer number.
  return guaguaDraftKey(
    version == null ? input : { ...input, questionName: input.questionName + ":v" + version },
  );
}

function FeishuDecisionCard(props: {
  readonly environmentId: EnvironmentId;
  readonly card: GuaguaFeishuCard;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, context: GuaguaSubmitContext) => Promise<boolean>;
  readonly onBringToChat: (input: GuaguaBringToChatInput) => void;
}) {
  const gt = useGT();
  const { card, environmentId } = props;
  const hasStructuredDraft = card.steadyDraft.length > 0 || card.shortDraft.length > 0;
  const hasShort = card.shortDraft.length > 0 && card.shortChoiceValue !== null;
  const [variant, setVariant] = useState<"steady" | "short">("steady");
  const [busy, setBusy] = useState(false);
  const [showFull, setShowFull] = useState(!hasStructuredDraft && Boolean(card.body));

  const draftKey = feishuDraftKey(
    {
      environmentId,
      runId: card.runId,
      questionName: card.questionName,
      tone: variant,
    },
    card.chatId ? card.messageVersion : null,
  );
  const persistedDraft = useGuaguaRailStore((state) => state.draftsByKey[draftKey]);
  const setStoredDraft = useGuaguaRailStore((state) => state.setDraft);
  const clearDraftsForQuestion = useGuaguaRailStore((state) => state.clearDraftsForQuestion);

  const baseDraft = variant === "short" && hasShort ? card.shortDraft : card.steadyDraft;
  const currentText = persistedDraft !== undefined ? persistedDraft : baseDraft;
  const draftValidation = validateFeishuEditDraft(currentText, FEISHU_DRAFT_MAX_CHARS);
  const baseNormalized = validateFeishuEditDraft(baseDraft, FEISHU_DRAFT_MAX_CHARS).normalizedText;
  const charCount = draftValidation.charCount;
  const exceedsLimit = draftValidation.issue === "too_long";

  const isEdited =
    persistedDraft !== undefined &&
    baseDraft.length > 0 &&
    draftValidation.normalizedText !== baseNormalized &&
    card.editSendChoiceValue !== null;
  const editBlockedIssue = isEdited ? draftValidation.issue : null;

  // Guard against blind sending on legacy live cards that lack structured draft text.
  const requiresNativeVerification = !card.shadowMode && !hasStructuredDraft;

  const primaryChoice = requiresNativeVerification
    ? null
    : isEdited
      ? card.editSendChoiceValue
      : variant === "short" && card.shortChoiceValue
        ? card.shortChoiceValue
        : (card.steadyChoiceValue ?? card.choices[0]?.value ?? null);

  const primaryLabel = gt({ context: "verb, sends a Feishu reply" })`Send`;
  const displayQuote = card.quote ? compactGuaguaQuoteText(card.quote) : null;

  const displayTitle = card.summary || card.title;

  const submitPrimary = async () => {
    if (!primaryChoice || busy || !props.canAnswer) return;
    if (isEdited && editBlockedIssue !== null) return;
    setBusy(true);
    const ok = await props.onSubmit(
      {
        runId: card.runId,
        name: card.questionName,
        choice: primaryChoice,
        ...(isEdited ? { reason: draftValidation.normalizedText } : {}),
      },
      {
        code: card.code,
        cardKind: "feishu",
        title: displayTitle,
        shadowMode: card.shadowMode,
      },
    );
    if (ok) {
      clearDraftsForQuestion(
        guaguaDraftQuestionPrefix({
          environmentId,
          runId: card.runId,
          questionName: card.questionName,
        }),
      );
    }
    setBusy(false);
  };

  const submitDismiss = async () => {
    if (!card.dismissChoiceValue || busy || !props.canAnswer) return;
    setBusy(true);
    const ok = await props.onSubmit(
      {
        runId: card.runId,
        name: card.questionName,
        choice: card.dismissChoiceValue,
      },
      {
        code: card.code,
        cardKind: "feishu",
        title: displayTitle,
        shadowMode: card.shadowMode,
        instantDismiss: true,
      },
    );
    if (ok) {
      clearDraftsForQuestion(
        guaguaDraftQuestionPrefix({
          environmentId,
          runId: card.runId,
          questionName: card.questionName,
        }),
      );
    }
    setBusy(false);
  };

  return (
    <article
      data-guagua-card={card.code}
      data-guagua-kind="feishu"
      data-chat-id={card.chatId}
      data-topic-key={card.topicKey}
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className="flex min-w-0 flex-col gap-2 overflow-x-hidden rounded-xl border border-border/80 bg-background/90 p-2.5"
    >
      <CardHeaderRow
        code={card.code}
        label={card.targetLabel ?? gt`Feishu message`}
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={card.urgency}
        badgeTone="info"
      />

      <p className="line-clamp-2 break-words text-xs font-medium leading-snug text-foreground [overflow-wrap:anywhere]">
        {displayTitle}
      </p>

      {displayQuote ? (
        <blockquote className="min-w-0 overflow-x-hidden border-l-2 border-border pl-2 text-2xs leading-relaxed text-muted-foreground break-words [overflow-wrap:anywhere]">
          {displayQuote}
        </blockquote>
      ) : null}

      {hasStructuredDraft ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            {hasShort ? (
              <div
                className="inline-flex w-fit items-center gap-0.5 rounded-md bg-muted/80 p-0.5"
                role="group"
                aria-label={gt`Draft tone`}
              >
                <button
                  type="button"
                  aria-pressed={variant === "steady"}
                  onClick={() => {
                    if (variant !== "steady") setVariant("steady");
                  }}
                  className={cn(
                    "cursor-pointer rounded px-2 py-0.5 text-3xs transition-colors",
                    variant === "steady"
                      ? "bg-background font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <T>Steady</T>
                </button>
                <button
                  type="button"
                  aria-pressed={variant === "short"}
                  onClick={() => {
                    if (variant !== "short") setVariant("short");
                  }}
                  className={cn(
                    "cursor-pointer rounded px-2 py-0.5 text-3xs transition-colors",
                    variant === "short"
                      ? "bg-background font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <T>Short</T>
                </button>
              </div>
            ) : (
              <span className="text-3xs text-muted-foreground">
                <T>Draft</T>
              </span>
            )}
            <span
              data-guagua-draft-count={card.code}
              className={cn(
                "text-3xs tabular-nums",
                exceedsLimit ? "font-semibold text-destructive" : "text-muted-foreground",
              )}
            >
              {charCount}/{FEISHU_DRAFT_MAX_CHARS}
            </span>
          </div>

          <textarea
            aria-label={gt`Feishu reply draft`}
            data-guagua-draft-input={card.code}
            rows={3}
            value={currentText}
            readOnly={card.editSendChoiceValue === null}
            onChange={(event) => setStoredDraft(draftKey, event.target.value)}
            className={cn(
              "min-h-14 w-full resize-y rounded-lg border bg-card px-2 py-1.5 text-xs leading-relaxed text-foreground focus-visible:outline-none",
              exceedsLimit ||
                editBlockedIssue === "forbidden_content" ||
                editBlockedIssue === "disallowed_url"
                ? "border-destructive focus-visible:border-destructive"
                : "border-border/80 focus-visible:border-ring",
            )}
          />

          {exceedsLimit ? (
            <p className="text-3xs text-destructive">
              <T>Exceeds the 800-character limit. Shorten before sending.</T>
            </p>
          ) : editBlockedIssue === "forbidden_content" ? (
            <p data-guagua-draft-error={card.code} className="text-3xs text-destructive">
              <T>Remove code fences, HTML tags, secrets, or local paths before sending.</T>
            </p>
          ) : editBlockedIssue === "disallowed_url" ? (
            <p data-guagua-draft-error={card.code} className="text-3xs text-destructive">
              <T>
                Contains a link outside the allowed domains. Remove or replace it before sending.
              </T>
            </p>
          ) : isEdited && editBlockedIssue === null ? (
            <p
              data-guagua-final-preview={card.code}
              className="rounded-md bg-muted/60 px-2 py-1 text-3xs leading-snug text-muted-foreground"
            >
              {gt`Will send edited text (${{ count: charCount }} chars)`}
            </p>
          ) : null}
        </div>
      ) : null}

      {showFull && card.body ? (
        <RelayMarkdownBody text={card.body} fullBodyCode={card.code} maxHeightClass="max-h-44" />
      ) : null}

      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {requiresNativeVerification ? (
          <Link
            to="/workflows"
            search={{ env: environmentId, run: card.runId }}
            data-guagua-native-detail={card.code}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-secondary px-2 text-3xs font-medium text-foreground hover:bg-accent"
          >
            <T>Review in Workflows</T>
            <ArrowUpRightIcon aria-hidden="true" className="size-3" />
          </Link>
        ) : primaryChoice ? (
          <Button
            type="button"
            size="micro"
            variant="default"
            data-guagua-primary-action={card.code}
            disabled={busy || !props.canAnswer || (isEdited && editBlockedIssue !== null)}
            onClick={() => void submitPrimary()}
          >
            {busy ? gt`Submitting…` : primaryLabel}
          </Button>
        ) : null}

        <Button
          type="button"
          size="micro"
          variant="outline"
          data-guagua-bring-to-chat={card.code}
          onClick={() =>
            props.onBringToChat({
              code: card.code,
              cardKind: "feishu",
              title: displayTitle,
              runId: card.runId,
              questionName: card.questionName,
              targetLabel: card.targetLabel,
              summary: card.summary,
              quote: card.quote,
              body: card.body,
              choices: card.choices.map((choice) => choice.value),
              shadowMode: card.shadowMode,
              dismissChoiceValue: card.dismissChoiceValue,
            })
          }
        >
          <MessageSquarePlusIcon />
          <T>Bring to chat</T>
        </Button>

        {card.dismissChoiceValue ? (
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            data-guagua-dismiss={card.code}
            disabled={busy || !props.canAnswer}
            onClick={() => void submitDismiss()}
          >
            <T>Ignore</T>
          </Button>
        ) : null}

        <div className="ms-auto flex items-center gap-1.5">
          {card.body ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              data-guagua-toggle-body={card.code}
              onClick={() => setShowFull((open) => !open)}
            >
              {showFull ? <T>Collapse</T> : <T>Details</T>}
            </Button>
          ) : null}
          {!requiresNativeVerification ? (
            <Link
              to="/workflows"
              search={{ env: environmentId, run: card.runId }}
              data-guagua-native-link={card.code}
              className="inline-flex items-center gap-0.5 text-3xs text-muted-foreground hover:text-foreground"
            >
              <T>Native</T>
              <ArrowUpRightIcon aria-hidden="true" className="size-2.5" />
            </Link>
          ) : null}
          {card.links[0] ? (
            <a
              href={card.links[0].url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 text-3xs text-muted-foreground hover:text-foreground"
            >
              <T>Source</T>
              <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
            </a>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function PrDecisionCard(props: {
  readonly card: GuaguaPrCard;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, context: GuaguaSubmitContext) => Promise<boolean>;
  readonly onBringToChat: (input: GuaguaBringToChatInput) => void;
}) {
  const gt = useGT();
  const { card } = props;
  const [busyChoice, setBusyChoice] = useState<string | null>(null);

  const displayTitle = card.prNumber !== null ? `#${card.prNumber} ${card.prTitle}` : card.prTitle;

  const handleChoice = async (choice: string) => {
    if (busyChoice !== null || !props.canAnswer) return;
    setBusyChoice(choice);
    await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice },
      {
        code: card.code,
        cardKind: "pr",
        title: displayTitle,
        shadowMode: card.shadowMode,
        instantDismiss: choice.includes("暂不"),
      },
    );
    setBusyChoice(null);
  };

  return (
    <article
      data-guagua-card={card.code}
      data-guagua-kind="pr"
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className="flex min-w-0 flex-col gap-2 overflow-x-hidden rounded-xl border border-border/80 bg-background/90 p-2.5"
    >
      <CardHeaderRow
        code={card.code}
        label={card.repository ?? gt`PR watch`}
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={null}
        badgeTone="muted"
      />

      <p className="line-clamp-2 break-words text-xs font-medium leading-snug text-foreground [overflow-wrap:anywhere]">
        {displayTitle}
      </p>

      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
        <span className="min-w-0 truncate">
          {card.statusSummary ?? gt`CI passed · Ready to merge`}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {card.choices.map((choice) => {
          const isDefer = choice.value.includes("暂不");
          const displayChoiceLabel = formatCleanChoiceLabel(choice.value);
          if (isLiveMergeChoice(displayChoiceLabel, card.shadowMode)) {
            return (
              <TwoStepAnswerButton
                key={choice.value}
                idleLabel={displayChoiceLabel}
                confirmLabel={gt`Confirm ${{ action: displayChoiceLabel }}?`}
                busy={busyChoice === choice.value}
                disabled={!props.canAnswer || (busyChoice !== null && busyChoice !== choice.value)}
                onConfirm={() => void handleChoice(choice.value)}
              />
            );
          }
          return (
            <Button
              key={choice.value}
              type="button"
              size="micro"
              variant={isDefer ? "ghost-muted" : "default"}
              disabled={busyChoice !== null || !props.canAnswer}
              onClick={() => void handleChoice(choice.value)}
            >
              {busyChoice === choice.value ? gt`Submitting…` : displayChoiceLabel}
            </Button>
          );
        })}

        <Button
          type="button"
          size="micro"
          variant="outline"
          data-guagua-bring-to-chat={card.code}
          onClick={() =>
            props.onBringToChat({
              code: card.code,
              cardKind: "pr",
              title: displayTitle,
              runId: card.runId,
              questionName: card.questionName,
              targetLabel: card.repository ?? gt`PR watch`,
              statusSummary: card.statusSummary,
              body: card.body,
              choices: card.choices.map((choice) => choice.value),
              shadowMode: card.shadowMode,
              dismissChoiceValue:
                card.choices.find(
                  (choice) => !choice.requireReason && choice.value.includes("暂不"),
                )?.value ?? null,
            })
          }
        >
          <MessageSquarePlusIcon />
          <T>Bring to chat</T>
        </Button>

        {card.prUrl ? (
          <a
            href={card.prUrl}
            target="_blank"
            rel="noreferrer"
            className="ms-auto inline-flex items-center gap-0.5 text-3xs text-muted-foreground hover:text-foreground"
          >
            <T>PR</T>
            <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
          </a>
        ) : null}
      </div>
    </article>
  );
}

function HandoffDecisionCard(props: {
  readonly card: GuaguaHandoffCard;
  readonly environmentId: EnvironmentId;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, context: GuaguaSubmitContext) => Promise<boolean>;
  readonly onBringToChat: (input: GuaguaBringToChatInput) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const gt = useGT();
  const { card } = props;
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const submitAck = async () => {
    if (!card.ackChoiceValue || busy || !props.canAnswer) return;
    setBusy(true);
    await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice: card.ackChoiceValue },
      {
        code: card.code,
        cardKind: "handoff",
        title: card.taskTitle,
        shadowMode: false,
        instantDismiss: true,
      },
    );
    setBusy(false);
  };

  const submitReject = async () => {
    const trimmed = reason.trim();
    if (!card.rejectChoiceValue || trimmed.length === 0 || busy || !props.canAnswer) return;
    setBusy(true);
    await props.onSubmit(
      {
        runId: card.runId,
        name: card.questionName,
        choice: card.rejectChoiceValue,
        reason: trimmed,
      },
      {
        code: card.code,
        cardKind: "handoff",
        title: card.taskTitle,
        shadowMode: false,
      },
    );
    setBusy(false);
  };

  return (
    <article
      data-guagua-card={card.code}
      data-guagua-kind="handoff"
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className="flex min-w-0 flex-col gap-2 overflow-x-hidden rounded-xl border border-border/80 bg-background/90 p-2.5"
    >
      <CardHeaderRow
        code={card.code}
        label={gt`Task receipt`}
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={card.handoffStatus === "blocked" ? gt`Blocked` : null}
        badgeTone="warning"
      />

      <p className="line-clamp-2 text-xs font-medium leading-snug text-foreground">
        {card.taskTitle}
      </p>

      {card.summary ? (
        <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
          {card.summary}
        </p>
      ) : null}

      {card.needsDecision ? (
        <p className="rounded-md bg-warning/10 px-2 py-1 text-2xs leading-snug text-warning">
          {card.needsDecision}
        </p>
      ) : null}

      {card.changes.length > 0 ? (
        <ul className="flex flex-col gap-0.5 pl-3 text-3xs text-muted-foreground list-disc">
          {card.changes.slice(0, 3).map((change) => (
            <li key={change} className="truncate">
              {change}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {card.ackChoiceValue ? (
          <Button
            type="button"
            size="micro"
            variant="default"
            data-guagua-ack={card.code}
            disabled={busy || !props.canAnswer}
            onClick={() => void submitAck()}
          >
            {busy && !rejectOpen ? gt`Dismissing…` : gt`Mark read & hide`}
          </Button>
        ) : null}

        {card.rejectChoiceValue ? (
          <Button
            type="button"
            size="micro"
            variant="outline"
            data-guagua-reject-toggle={card.code}
            disabled={busy || !props.canAnswer}
            onClick={() => setRejectOpen((open) => !open)}
          >
            <T>Request rework</T>
          </Button>
        ) : null}

        {card.threadId ? (
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            data-guagua-open-thread={card.code}
            onClick={() => props.onOpenThread(card.threadId!, props.environmentId)}
          >
            <T>Open thread</T>
            <ArrowUpRightIcon />
          </Button>
        ) : null}

        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          data-guagua-bring-to-chat={card.code}
          onClick={() =>
            props.onBringToChat({
              code: card.code,
              cardKind: "handoff",
              title: card.taskTitle,
              runId: card.runId,
              questionName: card.questionName,
              targetLabel: gt`Task receipt`,
              summary: card.summary,
              needsDecision: card.needsDecision,
              body: card.body,
              choices: card.choices.map((choice) => choice.value),
              dismissChoiceValue: card.ackChoiceValue,
            })
          }
        >
          <MessageSquarePlusIcon />
          <T>Bring to chat</T>
        </Button>
      </div>

      {rejectOpen ? (
        <div
          data-guagua-reject-box={card.code}
          className="flex flex-col gap-1.5 border-t border-dashed border-border pt-2"
        >
          <textarea
            rows={2}
            aria-label={gt`Rework reason`}
            data-guagua-reject-input={card.code}
            placeholder={gt`Describe changes for the child thread… (⌘/Ctrl+Enter to submit)`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.metaKey || event.ctrlKey) &&
                reason.trim().length > 0
              ) {
                event.preventDefault();
                void submitReject();
              }
            }}
            className="min-h-12 w-full resize-y rounded-md border border-border bg-card px-2 py-1.5 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none"
          />
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="micro"
              variant="default"
              data-guagua-reject-submit={card.code}
              disabled={busy || !props.canAnswer || reason.trim().length === 0}
              onClick={() => void submitReject()}
            >
              {busy ? gt`Submitting…` : gt`Confirm rework`}
            </Button>
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={() => setRejectOpen(false)}
            >
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function GenericDecisionCard(props: {
  readonly card: GuaguaGenericDecisionCard;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, context: GuaguaSubmitContext) => Promise<boolean>;
  readonly onBringToChat: (input: GuaguaBringToChatInput) => void;
}) {
  const gt = useGT();
  const { card } = props;
  const [busyChoice, setBusyChoice] = useState<string | null>(null);
  const [showFull, setShowFull] = useState(false);
  const [reasonChoice, setReasonChoice] = useState<string | null>(null);
  const [reasonText, setReasonText] = useState("");

  const handleChoice = async (choice: string, requireReason: boolean) => {
    if (busyChoice !== null || !props.canAnswer) return;
    if (requireReason) {
      setReasonChoice(choice);
      return;
    }
    setBusyChoice(choice);
    await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice },
      {
        code: card.code,
        cardKind: card.kind,
        title: card.title,
        shadowMode: false,
        instantDismiss: choice.startsWith("已知晓") || choice.startsWith("已读"),
      },
    );
    setBusyChoice(null);
  };

  const submitReasonChoice = async () => {
    const trimmed = reasonText.trim();
    if (!reasonChoice || trimmed.length === 0 || busyChoice !== null || !props.canAnswer) return;
    setBusyChoice(reasonChoice);
    const ok = await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice: reasonChoice, reason: trimmed },
      {
        code: card.code,
        cardKind: card.kind,
        title: card.title,
        shadowMode: false,
      },
    );
    if (ok) {
      setReasonChoice(null);
      setReasonText("");
    }
    setBusyChoice(null);
  };

  return (
    <article
      data-guagua-card={card.code}
      data-guagua-kind={card.kind}
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className="flex min-w-0 flex-col gap-2 overflow-x-hidden rounded-xl border border-border/80 bg-background/90 p-2.5"
    >
      <CardHeaderRow
        code={card.code}
        label={card.kind === "shadow_exit" ? gt`Mode switch` : gt`Pending decision`}
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={card.kind === "shadow_exit" ? gt`High risk` : null}
        badgeTone="warning"
      />

      <p className="line-clamp-2 text-xs font-medium leading-snug text-foreground">{card.title}</p>

      {showFull && card.body ? (
        <RelayMarkdownBody text={card.body} maxHeightClass="max-h-44" />
      ) : null}

      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {card.choices.map((choice, index) => (
          <Button
            key={choice.value}
            type="button"
            size="micro"
            variant={index === 0 ? "default" : "ghost-muted"}
            disabled={busyChoice !== null || !props.canAnswer}
            onClick={() => void handleChoice(choice.value, choice.requireReason)}
          >
            {busyChoice === choice.value ? gt`Submitting…` : choice.value}
          </Button>
        ))}

        <Button
          type="button"
          size="micro"
          variant="outline"
          onClick={() =>
            props.onBringToChat({
              code: card.code,
              cardKind: card.kind,
              title: card.title,
              runId: card.runId,
              questionName: card.questionName,
              targetLabel: card.kind === "shadow_exit" ? gt`Mode switch` : gt`Pending decision`,
              body: card.body,
              choices: card.choices.map((choice) => choice.value),
              dismissChoiceValue:
                card.choices.find(
                  (choice) =>
                    !choice.requireReason &&
                    (choice.value.startsWith("已知晓") ||
                      choice.value.startsWith("已读") ||
                      choice.value.includes("忽略") ||
                      choice.value.includes("暂不")),
                )?.value ?? null,
            })
          }
        >
          <MessageSquarePlusIcon />
          <T>Bring to chat</T>
        </Button>

        {card.body ? (
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            onClick={() => setShowFull((open) => !open)}
          >
            {showFull ? <T>Collapse</T> : <T>Details</T>}
          </Button>
        ) : null}
      </div>

      {reasonChoice ? (
        <div
          data-guagua-generic-reason-box={card.code}
          className="flex flex-col gap-1.5 border-t border-dashed border-border pt-2"
        >
          <textarea
            rows={2}
            aria-label={gt`Decision reason`}
            placeholder={gt`Enter required reason… (⌘/Ctrl+Enter to submit)`}
            value={reasonText}
            onChange={(event) => setReasonText(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.metaKey || event.ctrlKey) &&
                reasonText.trim().length > 0
              ) {
                event.preventDefault();
                void submitReasonChoice();
              }
            }}
            className="min-h-12 w-full resize-y rounded-md border border-border bg-card px-2 py-1.5 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none"
          />
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="micro"
              variant="default"
              disabled={busyChoice !== null || !props.canAnswer || reasonText.trim().length === 0}
              onClick={() => void submitReasonChoice()}
            >
              {busyChoice !== null ? gt`Submitting…` : reasonChoice}
            </Button>
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={() => setReasonChoice(null)}
            >
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function OrphanChildRow(props: {
  readonly item: GuaguaOrphanChildItem;
  readonly leaving: boolean;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onDismiss: (item: GuaguaOrphanChildItem) => void;
}) {
  const gt = useGT();
  const { item } = props;
  return (
    <article
      data-guagua-orphan-child={item.threadId}
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className="flex min-w-0 flex-col gap-1.5 overflow-x-hidden rounded-xl border border-dashed border-warning/35 bg-background/80 p-2.5"
    >
      <p className="line-clamp-2 text-xs font-medium leading-snug text-foreground">
        {item.title ?? gt`Child thread task`}
      </p>
      {item.errorDetail ? (
        <p className="line-clamp-1 text-3xs leading-snug text-muted-foreground">
          {item.errorDetail}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span className="shrink-0 rounded bg-warning/16 px-1.5 py-0.5 text-3xs font-medium leading-tight text-warning">
          <T>Stuck</T>
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            data-guagua-orphan-open={item.threadId}
            onClick={() => props.onOpenThread(item.threadId, item.environmentId)}
          >
            <T>Open thread</T>
            <ArrowUpRightIcon />
          </Button>
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            data-guagua-orphan-dismiss={item.threadId}
            onClick={() => props.onDismiss(item)}
          >
            <T>Ignore</T>
          </Button>
        </div>
      </div>
    </article>
  );
}

function feishuSourceLabel(
  gt: ReturnType<typeof useGT>,
  kind: "at_me" | "p2p_dm" | "group_watch" | null,
): string {
  switch (kind) {
    case "at_me":
      return gt`@me`;
    case "p2p_dm":
      return gt`Direct message`;
    case "group_watch":
      return gt`Watched group`;
    default:
      return gt`Feishu message`;
  }
}

/**
 * A Feishu message that just landed and is still being read or drafted. Rendered from the topic
 * run's preview tags, so it shows up seconds after the colleague hits send, before any model call.
 */
function FeishuPreviewCard(props: {
  readonly environmentId: EnvironmentId;
  readonly canAnswer: boolean;
  readonly item: Extract<GuaguaWorkingItem, { readonly kind: "workflow-run" }>;
  readonly timestampFormat: TimestampFormat;
  readonly canCancelWorkflow: boolean;
  readonly cancelling: boolean;
  readonly onCancelWorkflowRun?: (runId: string) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const preview = item.feishuPreview ?? null;
  const draftKey = preview?.questionName
    ? feishuDraftKey(
        {
          environmentId: props.environmentId,
          runId: item.runId,
          questionName: preview.questionName,
          tone: "steady",
        },
        preview.chatId ? preview.messageVersion : null,
      )
    : null;
  const text = useGuaguaRailStore((state) => (draftKey ? state.draftsByKey[draftKey] : undefined));
  const sender = preview?.senderName ?? null;
  const where = preview?.chatName ?? null;
  const heading = sender
    ? where
      ? gt`${{ sender }} in ${{ where }}`
      : sender
    : item.title || gt`Feishu message`;
  return (
    <article
      data-guagua-working={item.code}
      data-guagua-feishu-preview={preview?.stage ?? "drafting"}
      data-chat-id={preview?.chatId}
      data-topic-key={preview?.topicKey}
      className="flex min-w-0 flex-col gap-1.5 overflow-x-hidden rounded-xl border border-info/30 bg-info/5 p-2.5"
    >
      <CardHeaderRow
        code={item.code}
        label={feishuSourceLabel(gt, preview?.kind ?? null)}
        timestamp={preview?.messageAt ?? item.updatedAt}
        timestampFormat={props.timestampFormat}
        badge={null}
        badgeTone="info"
      />
      <p className="line-clamp-1 break-words text-xs font-medium leading-snug text-foreground [overflow-wrap:anywhere]">
        {heading}
      </p>
      {preview?.quote ? (
        <blockquote className="line-clamp-3 min-w-0 overflow-x-hidden border-l-2 border-info/40 pl-2 text-2xs leading-relaxed text-muted-foreground break-words [overflow-wrap:anywhere]">
          {preview.quote}
        </blockquote>
      ) : null}
      {draftKey && props.canAnswer ? (
        <textarea
          aria-label={gt`Feishu reply draft`}
          rows={2}
          className="min-h-14 w-full resize-y rounded-lg border border-border/80 bg-card px-2 py-1.5 text-xs leading-relaxed focus-visible:border-ring"
          value={text ?? ""}
          onChange={(event) => {
            const store = useGuaguaRailStore.getState();
            const value = event.target.value;
            if (value === "") store.clearDraftsForQuestion(draftKey);
            else store.setDraft(draftKey, value);
          }}
        />
      ) : null}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span role="status" className="min-w-0 truncate text-2xs text-muted-foreground">
          {formatWorkingStatusLabel(gt, item)}
        </span>
        {props.canCancelWorkflow && props.onCancelWorkflowRun !== undefined ? (
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            data-guagua-cancel-working={item.code}
            disabled={props.cancelling}
            onClick={() => props.onCancelWorkflowRun?.(item.runId)}
          >
            <T>Ignore</T>
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function WorkingCard(props: {
  readonly item: GuaguaWorkingItem;
  readonly timestampFormat: TimestampFormat;
  readonly canCancelWorkflow: boolean;
  readonly cancelling: boolean;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onCancelWorkflowRun?: (runId: string) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const label =
    item.kind === "child-thread" ? gt`Child thread` : formatWorkflowLabel(gt, item.workflowKind);
  const isGitHubUrl =
    item.kind === "workflow-run" &&
    item.subjectUrl !== null &&
    item.subjectUrl.includes("github.com");
  const showCancelButton =
    item.kind === "workflow-run" &&
    !isFeishuSending(item) &&
    props.canCancelWorkflow &&
    props.onCancelWorkflowRun !== undefined;

  return (
    <article
      data-guagua-working={item.code}
      className="flex min-w-0 flex-col gap-1.5 overflow-x-hidden rounded-xl border border-border/75 bg-background/85 p-2.5"
    >
      <CardHeaderRow
        code={item.code}
        label={label}
        timestamp={item.updatedAt}
        timestampFormat={props.timestampFormat}
        badge={null}
        badgeTone="muted"
      />
      <p className="line-clamp-2 break-words text-xs font-medium leading-snug text-foreground [overflow-wrap:anywhere]">
        {item.title ?? gt`Background child thread`}
      </p>
      {item.kind === "workflow-run" && item.subtitle ? (
        <p className="line-clamp-1 text-2xs leading-snug text-muted-foreground">{item.subtitle}</p>
      ) : null}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              item.kind === "workflow-run" && item.statusTone === "warning"
                ? "bg-warning"
                : "bg-info",
            )}
          />
          <span className="min-w-0 truncate">
            {item.kind === "child-thread"
              ? item.completed
                ? gt`Completed`
                : gt`Working in background…`
              : formatWorkingStatusLabel(gt, item)}
          </span>
        </div>
        {item.kind === "child-thread" ? (
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            onClick={() => props.onOpenThread(item.threadId, item.environmentId)}
          >
            <T>Open thread</T>
            <ArrowUpRightIcon />
          </Button>
        ) : (
          <div className="flex shrink-0 items-center gap-1.5">
            {showCancelButton ? (
              <Button
                type="button"
                size="micro"
                variant="ghost-muted"
                data-guagua-cancel-working={item.code}
                disabled={props.cancelling}
                onClick={() => props.onCancelWorkflowRun?.(item.runId)}
              >
                <T>Ignore</T>
              </Button>
            ) : null}
            {item.subjectUrl ? (
              <a
                href={item.subjectUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-0.5 text-3xs text-muted-foreground hover:text-foreground"
              >
                {isGitHubUrl ? <T>Open GitHub</T> : <T>Open</T>}
                <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
              </a>
            ) : null}
          </div>
        )}
      </div>
    </article>
  );
}

const QUICK_LINK_PREFIX_RE = /^(PR\s*#\d+|[A-Z][A-Z0-9]{1,9}-\d+)(?:[\s·:：—–-]+(.*))?$/;

function splitSummaryQuickLinkLabel(label: string): {
  readonly prefix: string | null;
  readonly rest: string;
} {
  const trimmed = label.trim();
  const match = QUICK_LINK_PREFIX_RE.exec(trimmed);
  if (!match?.[1]) {
    return { prefix: null, rest: trimmed };
  }
  const prefix = match[1].replace(/\s+/g, " ");
  const rest = match[2]?.trim() ?? "";
  return { prefix, rest };
}

function briefMetricDotClass(tone: GuaguaBriefMetricTone): string {
  switch (tone) {
    case "ok":
      return "bg-success";
    case "warning":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-info";
  }
}

function SummaryCard(props: {
  readonly card: GuaguaSummaryCard;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, context: GuaguaSubmitContext) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card } = props;
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const label =
    card.kind === "brief"
      ? gt`Daily brief`
      : card.kind === "linear"
        ? gt`Linear update`
        : gt`Health alert`;

  const hasBriefMetrics = card.kind === "brief" && card.briefMetrics.length > 0;
  const primaryLink = card.links[0] ?? null;
  const primaryLinkParts = primaryLink ? splitSummaryQuickLinkLabel(primaryLink.label) : null;

  const handleAck = async () => {
    if (!card.ackChoiceValue || busy || !props.canAnswer) return;
    setBusy(true);
    await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice: card.ackChoiceValue },
      {
        code: card.code,
        cardKind: card.kind,
        title: card.title,
        shadowMode: card.shadowMode,
        instantDismiss: true,
      },
    );
    setBusy(false);
  };

  return (
    <article
      data-guagua-summary={card.code}
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className="flex min-w-0 flex-col gap-2 overflow-x-hidden rounded-xl border border-border/75 bg-background/85 p-2.5"
    >
      {card.kind === "brief" ? (
        <div
          data-guagua-brief-header={card.code}
          className="flex min-w-0 items-center justify-between gap-2"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-3xs font-semibold leading-tight text-foreground">
              {card.code}
            </span>
            <span className="min-w-0 truncate text-xs font-medium leading-tight text-foreground">
              {label}
            </span>
            {card.dateLabel ? (
              <span
                data-guagua-brief-date={card.code}
                className="shrink-0 font-mono text-3xs leading-tight text-muted-foreground tabular-nums"
              >
                {card.dateLabel}
              </span>
            ) : null}
          </div>
          <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
            {formatDayAwareTimestamp(card.askedAt, props.timestampFormat, undefined, undefined, m)}
          </span>
        </div>
      ) : (
        <>
          <CardHeaderRow
            code={card.code}
            label={label}
            timestamp={card.askedAt}
            timestampFormat={props.timestampFormat}
            badge={
              card.kind === "alert" ? (card.severity === "error" ? gt`Error` : gt`Warning`) : null
            }
            badgeTone={
              card.kind === "alert" && (card.severity === "error" || card.severity === "warning")
                ? "warning"
                : "muted"
            }
          />
          <p className="line-clamp-2 text-xs font-medium leading-snug text-foreground">
            {card.title}
          </p>
        </>
      )}

      {hasBriefMetrics ? (
        <div data-guagua-brief-metrics={card.code} className="grid grid-cols-2 gap-1.5">
          {card.briefMetrics.map((metric) => (
            <div
              key={metric.key}
              data-guagua-brief-metric={metric.key}
              data-guagua-metric-tone={metric.tone}
              className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border/60 bg-secondary/50 px-2 py-1.5"
            >
              <div className="flex min-w-0 items-center gap-1">
                <span
                  aria-hidden="true"
                  className={cn("size-1.5 shrink-0 rounded-full", briefMetricDotClass(metric.tone))}
                />
                <span className="min-w-0 truncate text-3xs leading-tight text-muted-foreground">
                  {metric.label}
                </span>
              </div>
              <span className="truncate text-xs font-semibold leading-snug text-foreground tabular-nums">
                {metric.value}
              </span>
              {metric.subtext ? (
                <span className="truncate text-3xs leading-tight text-muted-foreground">
                  {metric.subtext}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : card.summaryLines.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-2xs text-muted-foreground">
          {card.summaryLines.slice(0, 2).map((line) => (
            <li key={line} className="line-clamp-1 leading-snug">
              {line}
            </li>
          ))}
        </ul>
      ) : card.detail ? (
        <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">{card.detail}</p>
      ) : null}

      {card.kind === "brief" && card.briefAlerts.length > 0 ? (
        <div data-guagua-brief-alerts={card.code} className="flex min-w-0 flex-col gap-1">
          {card.briefAlerts.map((alert) => (
            <div
              key={`${alert.tone}:${alert.label}`}
              data-guagua-brief-alert-tone={alert.tone}
              className={cn(
                "flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-3xs leading-snug",
                alert.tone === "error"
                  ? "border-destructive/25 bg-destructive/12 text-destructive"
                  : "border-warning/25 bg-warning/12 text-warning",
              )}
            >
              <AlertTriangleIcon aria-hidden="true" className="size-3 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{alert.label}</span>
            </div>
          ))}
        </div>
      ) : null}

      {card.hint ? (
        <p className="line-clamp-1 text-3xs leading-snug text-muted-foreground">{card.hint}</p>
      ) : null}

      {expanded && card.body ? (
        <RelayMarkdownBody text={card.body} summaryBodyCode={card.code} />
      ) : null}

      {primaryLink ? (
        <a
          href={primaryLink.url}
          target="_blank"
          rel="noreferrer"
          data-guagua-summary-link={card.code}
          className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/40 px-2 py-1.5 text-3xs text-muted-foreground transition-colors hover:border-border hover:bg-accent/50 hover:text-foreground"
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            {primaryLinkParts?.prefix ? (
              <span
                data-guagua-summary-link-prefix={card.code}
                className="shrink-0 font-mono font-semibold text-foreground"
              >
                {primaryLinkParts.prefix}
              </span>
            ) : null}
            {primaryLinkParts?.rest ? (
              <span data-guagua-summary-link-title={card.code} className="min-w-0 truncate">
                {primaryLinkParts.rest}
              </span>
            ) : null}
          </span>
          <ExternalLinkIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
        </a>
      ) : null}

      {card.ackChoiceValue || card.body ? (
        <div
          data-guagua-summary-actions={card.code}
          className="flex items-center justify-between gap-2 pt-0.5"
        >
          <div>
            {card.ackChoiceValue ? (
              <Button
                type="button"
                size="micro"
                variant="outline"
                data-guagua-summary-ack={card.code}
                disabled={busy || !props.canAnswer}
                onClick={() => void handleAck()}
              >
                {busy ? gt`Dismissing…` : gt`Mark read & hide`}
              </Button>
            ) : null}
          </div>
          {card.body ? (
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              aria-expanded={expanded}
              data-guagua-summary-toggle={card.code}
              onClick={() => setExpanded((open) => !open)}
            >
              {expanded ? <T>Collapse</T> : <T>Details</T>}
              <ChevronDownIcon
                aria-hidden="true"
                className={cn("transition-transform", expanded && "rotate-180")}
              />
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function ExecutionOutcomeIcon(props: { readonly outcome: GuaguaExecutionReceipt["outcome"] }) {
  if (props.outcome === "shadow") {
    return <FlaskConicalIcon aria-hidden="true" className="size-3 shrink-0 text-info" />;
  }
  if (props.outcome === "rework") {
    return <RotateCcwIcon aria-hidden="true" className="size-3 shrink-0 text-info" />;
  }
  if (props.outcome === "blocked") {
    return <AlertTriangleIcon aria-hidden="true" className="size-3 shrink-0 text-warning" />;
  }
  return <CheckCircle2Icon aria-hidden="true" className="size-3 shrink-0 text-success" />;
}

type DisplayedExecutionBanner =
  | { readonly kind: "pending"; readonly title: string }
  | { readonly kind: "receipt"; readonly receipt: GuaguaExecutionReceipt };

function ExecutionStatusBanner(props: {
  readonly latestPending: GuaguaTrackedSubmission | null;
  readonly bannerReceipt: GuaguaExecutionReceipt | null;
  readonly onViewAlert: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const activeBanner: DisplayedExecutionBanner | null = props.latestPending
    ? { kind: "pending", title: props.latestPending.title }
    : props.bannerReceipt
      ? { kind: "receipt", receipt: props.bannerReceipt }
      : null;
  const [retainedBanner, setRetainedBanner] = useState<DisplayedExecutionBanner | null>(
    activeBanner,
  );
  if (activeBanner !== null && retainedBanner !== activeBanner) {
    setRetainedBanner(activeBanner);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the exiting receipt banner after its collapse transition finishes
  useEffect(() => {
    if (activeBanner !== null || retainedBanner === null) return;
    const delay = prefersReducedMotion() ? 0 : GUAGUA_BANNER_COLLAPSE_MS;
    const timer = window.setTimeout(() => {
      setRetainedBanner(null);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [activeBanner, retainedBanner]);

  const shown = activeBanner ?? retainedBanner;
  if (shown === null) return null;
  const isOpen = activeBanner !== null;

  return (
    <div
      aria-hidden={!isOpen || undefined}
      data-guagua-execution-banner-state={isOpen ? "open" : "collapsing"}
      className={cn(
        "grid min-w-0 shrink-0 grid-cols-1 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        isOpen ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 min-w-0 overflow-hidden">
        {shown.kind === "pending" ? (
          <div
            data-guagua-execution-banner={isOpen ? "pending" : undefined}
            role={isOpen ? "status" : undefined}
            className="flex items-center gap-1.5 border-b border-border/50 bg-info/8 px-2.5 py-1.5 text-3xs text-foreground"
          >
            <ClockIcon aria-hidden="true" className="size-3 shrink-0 text-info" />
            <span className="min-w-0 flex-1 truncate">
              {gt`Running in background: ${{ title: shown.title }}`}
            </span>
          </div>
        ) : (
          <div
            data-guagua-execution-banner={isOpen ? shown.receipt.outcome : undefined}
            role={isOpen ? "status" : undefined}
            className={cn(
              "flex items-start gap-1.5 border-b border-border/50 px-2.5 py-1.5 text-3xs text-foreground",
              shown.receipt.outcome === "blocked" ? "bg-warning/12" : "bg-muted/55",
            )}
          >
            <span className="mt-0.5">
              <ExecutionOutcomeIcon outcome={shown.receipt.outcome} />
            </span>
            <span className="min-w-0 flex-1 leading-snug">{shown.receipt.summary}</span>
            {shown.receipt.hasAlertHint ? (
              <Button type="button" size="micro" variant="ghost-muted" onClick={props.onViewAlert}>
                <T>View alert</T>
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Dismiss status`}
              onClick={props.onDismiss}
            >
              <XIcon />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

const EMPTY_VIEW_MODEL: GuaguaRelayViewModel = {
  needs: [],
  working: [],
  briefs: [],
  alerts: [],
  counts: {
    needs: 0,
    workflowNeeds: 0,
    orphanNeeds: 0,
    working: 0,
    brief: 0,
    alerts: 0,
    unlistedOpenQuestions: 0,
    total: 0,
  },
};

/**
 * Direct-connected right-hand workflow activity rail for Guagua (呱呱).
 * Answers directly via `workflows.answer` (0 model turns) and tracks execution receipts until
 * `workflowsLive` confirms the run settled.
 */
export function BackgroundRelayRail(props: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId?: ThreadId | null;
  readonly snapshot?: WorkflowRunsSnapshot | null;
  /** Optional pre-derived snapshot summary shared with ChatView to avoid duplicate scans. */
  readonly snapshotSummary?: GuaguaRelaySnapshotSummary | null | undefined;
  /** Optional pre-built model for isolated component tests. */
  readonly model?: GuaguaRelayViewModel;
  readonly timestampFormat: TimestampFormat;
  /** The manager inbox falls back to task results when Feishu is clear. */
  readonly focus?: "all" | "feishu" | "inbox";
  /** Preserve workflow controls while the manager groups activity by date. */
  readonly renderActivity?: (
    inbox: ReactNode,
    relay: GuaguaRelayViewModel & { stop?: (id: string) => void; stopping?: ReadonlySet<string> },
  ) => ReactNode;
  /** Give the host the rail and its height budget in the same render. */
  readonly renderLayout?: (rail: ReactNode, expanded: boolean) => ReactNode;
  readonly mode: "inline" | "popover";
  readonly collapsed: boolean;
  readonly canAnswer: boolean;
  readonly canCancelWorkflow?: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onClosePopover?: () => void;
  readonly onAnswerQuestion: (input: GuaguaAnswerInput) => Promise<boolean>;
  readonly onCancelWorkflowRun?: (runId: string) => Promise<boolean>;
  readonly onBringToChat: (input: GuaguaBringToChatInput) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const { mode, onClosePopover, environmentId, snapshot } = props;
  const gt = useGT();
  const m = useMessages();
  const [manualTab, setManualTab] = useState<GuaguaRelayTab | null>(null);
  const [alertsExpanded, setAlertsExpanded] = useState(false);
  const [recentExpanded, setRecentExpanded] = useState(false);
  const [cancellingRunIds, setCancellingRunIds] = useState<ReadonlySet<string>>(() => new Set());
  const [cancelledRunIds, setCancelledRunIds] = useState<ReadonlySet<string>>(() => new Set());
  const [exitingNeeds, setExitingNeeds] = useState<
    ReadonlyMap<string, GuaguaExitingCardEntry<GuaguaNeedsItem>>
  >(() => new Map());
  const [exitingBriefs, setExitingBriefs] = useState<
    ReadonlyMap<string, GuaguaExitingCardEntry<GuaguaSummaryCard>>
  >(() => new Map());
  const [exitingAlerts, setExitingAlerts] = useState<
    ReadonlyMap<string, GuaguaExitingCardEntry<GuaguaSummaryCard>>
  >(() => new Map());
  const [settledKeys, setSettledKeys] = useState<ReadonlySet<string>>(() => new Set());
  const exitTimersRef = useRef<Map<string, GuaguaExitTimerPair>>(new Map());

  const requestedCollapse = props.mode === "inline" && props.collapsed;
  const threadShells = useQuietThreadShells({ enabled: props.model === undefined });
  const dismissedOrphans = useGuaguaRailStore((state) => state.dismissedOrphansByKey);
  const dismissOrphan = useGuaguaRailStore((state) => state.dismissOrphan);
  const dismissOrphans = useGuaguaRailStore((state) => state.dismissOrphans);
  const pendingSubmissions = useGuaguaRailStore(
    (state) => state.pendingByEnv[environmentId] ?? EMPTY_PENDING_SUBMISSIONS,
  );
  const recentReceipts = useGuaguaRailStore(
    (state) => state.recentReceiptsByEnv[environmentId] ?? EMPTY_RECENT_RECEIPTS,
  );
  const bannerReceipt = useGuaguaRailStore(
    (state) => state.activeBannerByEnv[environmentId] ?? null,
  );
  const trackSubmission = useGuaguaRailStore((state) => state.trackSubmission);
  const completeSubmissions = useGuaguaRailStore((state) => state.completeSubmissions);
  const clearBannerReceipt = useGuaguaRailStore((state) => state.clearBannerReceipt);

  const inbox = props.focus === "inbox";
  const feishuFocus = inbox || props.focus === "feishu";
  const [expandedEmpty, setExpandedEmpty] = useState(false);
  const splitSequence = useRef(0);
  const [links, setLinks] = useState<ReadonlyMap<string, string>>(() => new Map());
  const fullModel: GuaguaRelayViewModel =
    props.model !== undefined
      ? props.model
      : requestedCollapse && !inbox
        ? EMPTY_VIEW_MODEL
        : adaptGuaguaRelayModel({
            snapshot,
            pendingSubmissions,
            snapshotSummary: props.snapshotSummary,
            environmentId,
            threads: threadShells,
            activeThreadId: props.activeThreadId ?? null,
            dismissedOrphans,
            resolve: m,
          });
  const focused = feishuFocus ? focusGuaguaRelayModelOnFeishu(fullModel, inbox) : null;
  // Decisions must remain actionable even when Feishu and other workflows overlap.
  // The manager activity list owns child progress and results.
  const model: GuaguaRelayViewModel =
    props.renderActivity && focused
      ? {
          ...fullModel,
          working: focused.model.working.filter(
            (item) => item.kind === "workflow-run" && item.workflowKind === "feishu",
          ),
        }
      : (focused?.model ?? fullModel);

  // A manual collapse applies to the items already on screen, never to new arrivals.
  const [collapsedItems, setCollapsedItems] = useState<ReadonlySet<string> | null>(null);
  const currentItems =
    inbox && requestedCollapse
      ? [
          ...model.needs.map((item) => item.key),
          ...model.working.map((item) =>
            item.kind === "child-thread"
              ? item.key + ":" + item.updatedAt
              : item.key + ":" + (item.feishuPreview?.messageVersion ?? ""),
          ),
          ...model.alerts.map((item) => item.key),
        ]
      : [];
  if (!requestedCollapse && collapsedItems) setCollapsedItems(null);
  if (requestedCollapse && inbox && !collapsedItems) setCollapsedItems(new Set(currentItems));
  const isCollapsed =
    requestedCollapse &&
    (!inbox || !collapsedItems || currentItems.every((key) => collapsedItems.has(key)));

  // Count actionable cards independently of the thread read receipt.
  const headerBadgeCount =
    inbox || props.model !== undefined
      ? model.counts.needs
      : isCollapsed
        ? feishuFocus
          ? ((props.snapshotSummary ?? summarizeGuaguaRelaySnapshot(snapshot)).pendingFeishuCount ??
            0)
          : countGuaguaActionableNeeds({
              snapshot,
              snapshotSummary: props.snapshotSummary,
              environmentId,
              activeThreadId: props.activeThreadId ?? null,
              threads: threadShells,
              dismissedOrphans,
            })
        : model.counts.needs;

  // Smart default tab: when the user hasn't picked a tab and "Needs decision" is empty,
  // land directly on the first non-empty tab ("In progress" first, then "Summary").
  // Keep the active list's tab visible while any exiting cards finish collapsing.
  const defaultTab: GuaguaRelayTab =
    model.counts.needs > 0 || exitingNeeds.size > 0
      ? "needs"
      : model.counts.working > 0
        ? "working"
        : model.counts.brief > 0 ||
            exitingBriefs.size > 0 ||
            exitingAlerts.size > 0 ||
            recentReceipts.length > 0
          ? "brief"
          : "needs";
  const tab = manualTab ?? defaultTab;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-hides the completion feedback banner after 5 seconds
  useEffect(() => {
    if (bannerReceipt === null || (feishuFocus && bannerReceipt.outcome === "blocked")) return;
    const receiptId = bannerReceipt.id;
    const timer = window.setTimeout(() => {
      clearBannerReceipt(environmentId, receiptId);
    }, FEEDBACK_BANNER_MS);
    return () => window.clearTimeout(timer);
  }, [bannerReceipt, clearBannerReceipt, environmentId, feishuFocus]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending two-stage exit animation timers on unmount
  useEffect(() => {
    const timers = exitTimersRef.current;
    return () => {
      for (const pair of timers.values()) {
        window.clearTimeout(pair.collapseTimer);
        window.clearTimeout(pair.finishTimer);
      }
      timers.clear();
    };
  }, []);

  // Prune settled keys once the live snapshot no longer contains them.
  if (settledKeys.size > 0) {
    const liveKeys = new Set<string>([
      ...model.needs.map((item) => item.key),
      ...model.briefs.map((item) => item.key),
      ...model.alerts.map((item) => item.key),
    ]);
    const retained = new Set<string>();
    for (const key of settledKeys) {
      if (liveKeys.has(key)) retained.add(key);
    }
    if (retained.size !== settledKeys.size) {
      setSettledKeys(retained);
    }
  }
  if (cancelledRunIds.size > 0) {
    const liveRunIds = new Set(
      fullModel.working
        .filter(
          (item): item is Extract<GuaguaWorkingItem, { readonly kind: "workflow-run" }> =>
            item.kind === "workflow-run",
        )
        .map((item) => item.runId),
    );
    const retained = new Set<string>();
    for (const runId of cancelledRunIds) {
      if (liveRunIds.has(runId)) retained.add(runId);
    }
    if (retained.size !== cancelledRunIds.size) {
      setCancelledRunIds(retained);
    }
  }

  const visibleWorking =
    cancelledRunIds.size === 0
      ? model.working
      : model.working.filter(
          (item) => item.kind !== "workflow-run" || !cancelledRunIds.has(item.runId),
        );

  const handleCancelWorkingRun = (runId: string) => {
    const cancelFn = props.onCancelWorkflowRun;
    if (!cancelFn || !props.canCancelWorkflow || cancellingRunIds.has(runId)) return;
    if (
      !fullModel.working.some(
        (item) => item.kind === "workflow-run" && item.runId === runId && !isFeishuSending(item),
      )
    )
      return;
    setCancellingRunIds((current) => {
      const next = new Set(current);
      next.add(runId);
      return next;
    });
    void cancelFn(runId).then((ok) => {
      setCancellingRunIds((current) => {
        if (!current.has(runId)) return current;
        const next = new Set(current);
        next.delete(runId);
        return next;
      });
      if (ok) {
        setCancelledRunIds((current) => {
          const next = new Set(current);
          next.add(runId);
          return next;
        });
      } else {
        toastManager.add({
          type: "error",
          title: gt`Could not dismiss background task`,
        });
      }
    });
  };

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves tracked workflow answers into execution receipts as workflowsLive updates
  useEffect(() => {
    if (pendingSubmissions.length === 0 || !snapshot) return;
    const runsById = new Map(snapshot.runs.map((run) => [run.runId, run] as const));
    const openQuestionKeys = new Set(snapshot.questions.map((q) => `${q.runId}:${q.name}`));
    const completed: Array<{
      readonly key: string;
      readonly receipt: GuaguaExecutionReceipt;
    }> = [];

    const superseded = supersededFeishuSubmissionKeys(
      pendingSubmissions,
      snapshot.questions,
      recentReceipts,
      runsById,
    );
    for (const submission of pendingSubmissions) {
      if (superseded.has(submission.key)) continue;
      const run = runsById.get(submission.runId);
      const isTerminalRun =
        run !== undefined &&
        (run.endedAt !== null ||
          run.status === "completed" ||
          run.status === "stopped" ||
          run.status === "skipped" ||
          run.status === "cancelled");
      const questionGone = !openQuestionKeys.has(submission.key);
      if (!isTerminalRun && (!questionGone || submission.cardKind === "feishu")) continue;

      const resolved = resolveGuaguaExecutionOutcome({
        submission,
        run,
        hasActiveAlerts: !feishuFocus && model.counts.alerts > 0,
      });
      const completedAt = run?.endedAt ?? run?.updatedAt ?? new Date().toISOString();
      completed.push({
        key: submission.key,
        receipt: {
          id: `${submission.key}:${submission.submittedAt}`,
          runId: submission.runId,
          questionName: submission.questionName,
          code: submission.code,
          title: submission.title,
          outcome: resolved.outcome,
          summary: formatGuaguaExecutionReceiptMessage(m, resolved.receiptKind, submission.title),
          completedAt,
          hasAlertHint: resolved.hasAlertHint,
        },
      });
    }

    completeSubmissions(environmentId, completed, superseded);
  }, [
    completeSubmissions,
    environmentId,
    feishuFocus,
    m,
    model.counts.alerts,
    pendingSubmissions,
    recentReceipts,
    snapshot,
  ]);

  const scheduleCardExit = <T extends { readonly key: string }>(
    item: T,
    index: number,
    setMap: Dispatch<SetStateAction<ReadonlyMap<string, GuaguaExitingCardEntry<T>>>>,
    markSettledOnFinish: boolean,
  ) => {
    const { key } = item;
    const existing = exitTimersRef.current.get(key);
    if (existing !== undefined) {
      window.clearTimeout(existing.collapseTimer);
      window.clearTimeout(existing.finishTimer);
      exitTimersRef.current.delete(key);
    }
    if (prefersReducedMotion()) {
      if (markSettledOnFinish) {
        setSettledKeys((current) => {
          if (current.has(key)) return current;
          const next = new Set(current);
          next.add(key);
          return next;
        });
      }
      return;
    }
    setMap((current) => {
      const next = new Map(current);
      next.set(key, { item, index, phase: "fading" });
      return next;
    });
    const collapseTimer = window.setTimeout(() => {
      setMap((current) => {
        const entry = current.get(key);
        if (!entry || entry.phase === "collapsing") return current;
        const next = new Map(current);
        next.set(key, { ...entry, phase: "collapsing" });
        return next;
      });
    }, GUAGUA_EXIT_FADE_MS);
    const finishTimer = window.setTimeout(() => {
      exitTimersRef.current.delete(key);
      if (markSettledOnFinish) {
        setSettledKeys((current) => {
          if (current.has(key)) return current;
          const next = new Set(current);
          next.add(key);
          return next;
        });
      }
      setMap((current) => {
        if (!current.has(key)) return current;
        const next = new Map(current);
        next.delete(key);
        return next;
      });
    }, GUAGUA_EXIT_FADE_MS + GUAGUA_EXIT_COLLAPSE_MS);
    exitTimersRef.current.set(key, { collapseTimer, finishTimer });
  };

  const cancelScheduledCardExit = (key: string) => {
    const existing = exitTimersRef.current.get(key);
    if (existing !== undefined) {
      window.clearTimeout(existing.collapseTimer);
      window.clearTimeout(existing.finishTimer);
      exitTimersRef.current.delete(key);
    }
    setExitingNeeds((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    setExitingBriefs((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    setExitingAlerts((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    setSettledKeys((current) => {
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  };

  const visibleNeeds = mergeLiveAndExitingItems(model.needs, exitingNeeds, settledKeys);
  const visibleBriefs = mergeLiveAndExitingItems(model.briefs, exitingBriefs, settledKeys);
  const visibleAlerts = mergeLiveAndExitingItems(model.alerts, exitingAlerts, settledKeys);

  const lockTabIfUnset = (targetTab: GuaguaRelayTab) => {
    setManualTab((current) => current ?? targetTab);
  };

  const handleBringToChat = (input: GuaguaBringToChatInput) => {
    lockTabIfUnset("needs");
    props.onBringToChat(input);
  };

  const handleExternalCardExitCommand = useStableCallback((command: GuaguaCardExitCommand) => {
    if (command.environmentId !== environmentId) return;
    if (command.action === "cancel") {
      cancelScheduledCardExit(command.key);
      return;
    }
    const needsIndex = visibleNeeds.findIndex((entry) => entry.item.key === command.key);
    const needsItem = needsIndex >= 0 ? visibleNeeds[needsIndex]?.item : undefined;
    if (needsItem !== undefined) {
      lockTabIfUnset("needs");
      scheduleCardExit(needsItem, needsIndex, setExitingNeeds, true);
      return;
    }
    const briefIndex = visibleBriefs.findIndex((entry) => entry.item.key === command.key);
    const briefItem = briefIndex >= 0 ? visibleBriefs[briefIndex]?.item : undefined;
    if (briefItem !== undefined) {
      lockTabIfUnset("brief");
      scheduleCardExit(briefItem, briefIndex, setExitingBriefs, true);
      return;
    }
    const alertIndex = visibleAlerts.findIndex((entry) => entry.item.key === command.key);
    const alertItem = alertIndex >= 0 ? visibleAlerts[alertIndex]?.item : undefined;
    if (alertItem !== undefined) {
      lockTabIfUnset("brief");
      scheduleCardExit(alertItem, alertIndex, setExitingAlerts, true);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external auto-dismiss exit signals triggered when a front-desk message quoting a card succeeds
  useEffect(() => {
    return useGuaguaRailStore.subscribe((state, prevState) => {
      const command = state.cardExitCommand;
      if (command !== null && command !== prevState.cardExitCommand) {
        handleExternalCardExitCommand(command);
      }
    });
  }, [handleExternalCardExitCommand]);

  const submitAnswer = async (
    input: GuaguaAnswerInput,
    context: GuaguaSubmitContext,
  ): Promise<boolean> => {
    const key = `${input.runId}:${input.name}`;
    const needsIndex = visibleNeeds.findIndex((entry) => entry.item.key === key);
    const needsItem = needsIndex >= 0 ? visibleNeeds[needsIndex]?.item : undefined;
    const briefIndex = visibleBriefs.findIndex((entry) => entry.item.key === key);
    const briefItem = briefIndex >= 0 ? visibleBriefs[briefIndex]?.item : undefined;
    const alertIndex = visibleAlerts.findIndex((entry) => entry.item.key === key);
    const alertItem = alertIndex >= 0 ? visibleAlerts[alertIndex]?.item : undefined;

    const ok = await props.onAnswerQuestion(input);
    if (!ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not submit decision`,
      });
      return false;
    }

    if (needsItem !== undefined) {
      lockTabIfUnset("needs");
      scheduleCardExit(needsItem, needsIndex, setExitingNeeds, true);
    } else if (briefItem !== undefined) {
      lockTabIfUnset("brief");
      scheduleCardExit(briefItem, briefIndex, setExitingBriefs, true);
    } else if (alertItem !== undefined) {
      lockTabIfUnset("brief");
      scheduleCardExit(alertItem, alertIndex, setExitingAlerts, true);
    }

    const submittedAt = new Date().toISOString();
    const submission: GuaguaTrackedSubmission = {
      key,
      runId: input.runId,
      questionName: input.name,
      code: context.code,
      cardKind: context.cardKind,
      title: context.title,
      choice: input.choice,
      shadowMode: context.shadowMode,
      instantDismiss: context.instantDismiss === true,
      submittedAt,
    };

    if (submission.instantDismiss) {
      const resolved = resolveGuaguaExecutionOutcome({
        submission,
        run: undefined,
        hasActiveAlerts: false,
      });
      const receipt: GuaguaExecutionReceipt = {
        id: `${key}:${submittedAt}`,
        runId: input.runId,
        questionName: input.name,
        code: context.code,
        title: context.title,
        outcome: resolved.outcome,
        summary: formatGuaguaExecutionReceiptMessage(m, resolved.receiptKind, context.title),
        completedAt: submittedAt,
      };
      completeSubmissions(environmentId, [{ key, receipt }]);
    } else {
      trackSubmission(environmentId, submission);
    }
    return true;
  };

  const handleDismissOrphan = (item: GuaguaOrphanChildItem) => {
    lockTabIfUnset("needs");
    const index = visibleNeeds.findIndex((entry) => entry.item.key === item.key);
    scheduleCardExit<GuaguaNeedsItem>(item, index >= 0 ? index : 0, setExitingNeeds, false);
    dismissOrphan(guaguaOrphanKey(item.environmentId, item.threadId), item.updatedAt);
  };

  const stuckOrphans = model.needs.filter(
    (item): item is GuaguaOrphanChildItem =>
      item.kind === "orphan-child" && !exitingNeeds.has(item.key) && !settledKeys.has(item.key),
  );
  const handleDismissAllOrphans = () => {
    if (stuckOrphans.length === 0) return;
    lockTabIfUnset("needs");
    for (const item of stuckOrphans) {
      const index = visibleNeeds.findIndex((entry) => entry.item.key === item.key);
      scheduleCardExit<GuaguaNeedsItem>(item, index >= 0 ? index : 0, setExitingNeeds, false);
    }
    dismissOrphans(
      stuckOrphans.map((item) => ({
        key: guaguaOrphanKey(item.environmentId, item.threadId),
        updatedAt: item.updatedAt,
      })),
    );
  };

  const latestPending = pendingSubmissions.at(-1) ?? null;

  const renderNeedsItem = (entry: {
    readonly item: GuaguaNeedsItem;
    readonly exitPhase: GuaguaCardExitPhase | null;
  }) => {
    const { item, exitPhase } = entry;
    const leaving = exitPhase !== null;
    if (item.kind === "orphan-child") {
      return (
        <ExitAnimatedCard key={item.key} exitPhase={exitPhase}>
          <OrphanChildRow
            item={item}
            leaving={leaving}
            onOpenThread={props.onOpenThread}
            onDismiss={handleDismissOrphan}
          />
        </ExitAnimatedCard>
      );
    }
    if (item.kind === "feishu") {
      return (
        <ExitAnimatedCard key={item.key} exitPhase={exitPhase}>
          <FeishuDecisionCard
            environmentId={environmentId}
            card={item}
            timestampFormat={props.timestampFormat}
            canAnswer={props.canAnswer}
            leaving={leaving}
            onSubmit={submitAnswer}
            onBringToChat={handleBringToChat}
          />
        </ExitAnimatedCard>
      );
    }
    if (item.kind === "pr") {
      return (
        <ExitAnimatedCard key={item.key} exitPhase={exitPhase}>
          <PrDecisionCard
            card={item}
            timestampFormat={props.timestampFormat}
            canAnswer={props.canAnswer}
            leaving={leaving}
            onSubmit={submitAnswer}
            onBringToChat={handleBringToChat}
          />
        </ExitAnimatedCard>
      );
    }
    if (item.kind === "handoff") {
      return (
        <ExitAnimatedCard key={item.key} exitPhase={exitPhase}>
          <HandoffDecisionCard
            card={item}
            environmentId={environmentId}
            timestampFormat={props.timestampFormat}
            canAnswer={props.canAnswer}
            leaving={leaving}
            onSubmit={submitAnswer}
            onBringToChat={handleBringToChat}
            onOpenThread={props.onOpenThread}
          />
        </ExitAnimatedCard>
      );
    }
    return (
      <ExitAnimatedCard key={item.key} exitPhase={exitPhase}>
        <GenericDecisionCard
          card={item}
          timestampFormat={props.timestampFormat}
          canAnswer={props.canAnswer}
          leaving={leaving}
          onSubmit={submitAnswer}
          onBringToChat={handleBringToChat}
        />
      </ExitAnimatedCard>
    );
  };

  const empty =
    inbox &&
    (props.model !== undefined || snapshot != null) &&
    mode === "inline" &&
    focused?.clear &&
    (!props.renderActivity || !focused.sending.length) &&
    model.counts.unlistedOpenQuestions === 0 &&
    !visibleNeeds.length &&
    !visibleWorking.length &&
    !visibleAlerts.length &&
    !latestPending &&
    !bannerReceipt;
  if (expandedEmpty && !empty) setExpandedEmpty(false);

  const renderRail = (rail: ReactNode) =>
    props.renderActivity
      ? props.renderActivity(empty ? null : rail, {
          ...fullModel,
          working: fullModel.working.filter(
            (item) => item.kind !== "workflow-run" || !cancelledRunIds.has(item.runId),
          ),
          ...(props.canCancelWorkflow && props.onCancelWorkflowRun
            ? { stop: handleCancelWorkingRun, stopping: cancellingRunIds }
            : {}),
        })
      : props.renderLayout
        ? props.renderLayout(rail, !empty && !isCollapsed)
        : rail;

  if (empty && !expandedEmpty) {
    return renderRail(
      <button
        type="button"
        data-background-relay-rail="true"
        data-background-relay-collapsed="true"
        data-feishu-compact="true"
        aria-label={gt`Expand background activity`}
        aria-expanded={false}
        aria-description={gt`Feishu inbox clear`}
        className="pointer-events-auto flex h-24 shrink-0 cursor-pointer flex-col items-center justify-center gap-2 self-end rounded-xl border border-border bg-popover text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        style={{ width: 36 }}
        onClick={() => {
          setExpandedEmpty(true);
          if (requestedCollapse) props.onToggleCollapsed();
        }}
      >
        <MessagesSquareIcon aria-hidden="true" className="size-4" />
        <ChevronDownIcon aria-hidden="true" className="size-3 rotate-90" />
      </button>,
    );
  }

  const sources: FeishuSource[] = [];
  if (feishuFocus) {
    for (const { item } of visibleNeeds) if (item.kind === "feishu") sources.push(item);
    for (const item of visibleWorking)
      if (item.kind === "workflow-run" && item.workflowKind === "feishu") sources.push(item);
  }
  const groups = groupFeishuSources(sources, links);
  const exits = new Map(visibleNeeds.map((entry) => [entry.item.key, entry.exitPhase]));
  const activeSources = new Set(sources.map((item) => item.runId));
  if (Array.from(links.keys()).some((id) => !activeSources.has(id))) {
    setLinks(new Map(Array.from(links).filter(([id]) => activeSources.has(id))));
  }
  const sourceLabel = (item: FeishuSource) =>
    item.kind === "feishu"
      ? (item.targetLabel ?? item.title)
      : (item.feishuPreview?.chatName ?? item.feishuPreview?.senderName ?? item.title);
  const renderGroup = ([key, members]: [string, FeishuSource[]]) => (
    <div key={key} data-feishu-group={key} className="flex min-w-0 shrink-0 flex-col gap-1.5">
      {members.length > 1 ? (
        <div className="flex min-w-0 flex-col gap-1 px-1 text-2xs text-muted-foreground">
          <strong className="font-medium text-foreground">
            <T>Related messages</T>
          </strong>
          {members.map((item) => (
            <p key={item.runId} className="line-clamp-2 [overflow-wrap:anywhere]">
              <span className="font-medium">{sourceLabel(item)}</span>
              {" · "}
              {item.kind === "feishu" ? item.quote || item.summary : item.feishuPreview?.quote}
            </p>
          ))}
        </div>
      ) : null}
      {members.map((item) => (
        <div key={item.runId} className="flex min-w-0 flex-col gap-1">
          {sources.length > 1 ? (
            <div className="flex min-w-0 items-center justify-between gap-1 px-1 text-3xs text-muted-foreground">
              <span className="truncate">
                {item.code} · {sourceLabel(item)}
              </span>
              {groups.size > 1 ? (
                <select
                  aria-label={gt`Link message`}
                  className="max-w-28 shrink-0 cursor-pointer truncate rounded bg-transparent py-1 hover:text-foreground"
                  value=""
                  onChange={(event) => setLinks(new Map(links).set(item.runId, event.target.value))}
                >
                  <option value="" disabled>{gt`Link message`}</option>
                  {Array.from(groups, ([id, group]) =>
                    id === key || !group[0] ? null : (
                      <option key={id} value={id}>
                        {group[0].code} · {sourceLabel(group[0])}
                      </option>
                    ),
                  )}
                </select>
              ) : null}
              {members.length > 1 ? (
                <Button
                  type="button"
                  size="micro"
                  variant="ghost-muted"
                  onClick={() =>
                    setLinks(new Map(links).set(item.runId, "split:" + ++splitSequence.current))
                  }
                >
                  <T>Unlink message</T>
                </Button>
              ) : null}
            </div>
          ) : null}
          {item.kind === "feishu" ? (
            renderNeedsItem({
              item,
              exitPhase: exits.get(item.key) ?? null,
            })
          ) : (
            <FeishuPreviewCard
              item={item}
              environmentId={environmentId}
              canAnswer={props.canAnswer}
              timestampFormat={props.timestampFormat}
              canCancelWorkflow={props.canCancelWorkflow ?? props.canAnswer}
              cancelling={cancellingRunIds.has(item.runId)}
              {...(props.onCancelWorkflowRun !== undefined
                ? { onCancelWorkflowRun: handleCancelWorkingRun }
                : {})}
            />
          )}
        </div>
      ))}
    </div>
  );

  const card = (
    <section
      aria-label={gt`Background activity rail`}
      data-background-relay-rail="true"
      data-background-relay-mode={props.mode}
      data-manager-inbox={props.renderActivity ? "" : undefined}
      data-background-relay-collapsed={isCollapsed ? "true" : "false"}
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
          {feishuFocus ? (
            <MessagesSquareIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : (
            <InboxIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate text-xs font-medium text-foreground">
            {inbox && focused?.clear ? (
              <T>Feishu inbox clear</T>
            ) : inbox && model.needs.some((item) => item.kind === "pr") ? (
              gt`Needs decision`
            ) : feishuFocus ? (
              <T>Feishu</T>
            ) : (
              <T>Background activity</T>
            )}
          </span>
          <span
            data-background-relay-count-pill="true"
            data-has-action={headerBadgeCount > 0 ? "true" : "false"}
            className={cn(
              "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums",
              headerBadgeCount > 0
                ? "bg-warning/18 text-warning"
                : "bg-muted text-muted-foreground",
            )}
          >
            {headerBadgeCount}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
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
              onClick={() => {
                if (empty) setExpandedEmpty(false);
                else if (requestedCollapse && !isCollapsed)
                  setCollapsedItems(new Set(currentItems));
                else props.onToggleCollapsed();
              }}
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
          {feishuFocus ? null : (
            <div className="flex shrink-0 items-center gap-1 border-b border-border/50 bg-muted/45 px-2 py-1.5">
              <div
                className="grid w-full grid-cols-3 gap-1"
                role="tablist"
                aria-label={gt`Filter background activity`}
              >
                {(
                  [
                    { id: "needs", label: gt`Needs decision`, count: model.counts.needs },
                    { id: "working", label: gt`In progress`, count: visibleWorking.length },
                    { id: "brief", label: gt`Summary`, count: model.counts.brief },
                  ] as const
                ).map((entry) => {
                  const active = tab === entry.id;
                  const hasNeedsAttention =
                    entry.id === "needs" && !active && model.counts.needs > 0;
                  const hasAlertDot = entry.id === "brief" && model.counts.alerts > 0;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-guagua-tab={entry.id}
                      data-guagua-tab-highlight={hasNeedsAttention ? "true" : "false"}
                      onClick={() => setManualTab(entry.id)}
                      className={cn(
                        "inline-flex cursor-pointer items-center justify-center gap-1 rounded-md border px-1.5 py-1 text-3xs transition-colors",
                        active
                          ? "border-border bg-card font-semibold text-foreground shadow-2xs"
                          : hasNeedsAttention
                            ? "border-transparent font-medium text-foreground/85 hover:bg-background/40 hover:text-foreground"
                            : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {hasNeedsAttention || hasAlertDot ? (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-warning"
                        />
                      ) : null}
                      <span className="truncate">{entry.label}</span>
                      <span
                        className={cn(
                          "text-3xs tabular-nums",
                          hasNeedsAttention ? "font-semibold text-warning" : "opacity-75",
                        )}
                      >
                        {entry.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <ExecutionStatusBanner
            latestPending={latestPending}
            bannerReceipt={bannerReceipt}
            onViewAlert={() => {
              setManualTab("brief");
              setAlertsExpanded(true);
            }}
            onDismiss={() => clearBannerReceipt(environmentId)}
          />

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto overscroll-contain p-2">
            {model.counts.unlistedOpenQuestions > 0 ? (
              <div
                data-guagua-unlisted-notice="true"
                className="flex items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-3xs text-warning"
              >
                <span>
                  {gt`${{ count: model.counts.unlistedOpenQuestions }} older open cards fall outside the recent run window`}
                </span>
                <Link
                  to="/workflows"
                  search={{ env: environmentId }}
                  className="shrink-0 font-medium underline"
                >
                  <T>View all</T>
                </Link>
              </div>
            ) : null}

            {feishuFocus ? (
              <>
                {visibleAlerts.map((entry) => (
                  <ExitAnimatedCard key={entry.item.key} exitPhase={entry.exitPhase} spacing="sm">
                    <SummaryCard
                      card={entry.item}
                      timestampFormat={props.timestampFormat}
                      canAnswer={props.canAnswer}
                      leaving={entry.exitPhase !== null}
                      onSubmit={submitAnswer}
                    />
                  </ExitAnimatedCard>
                ))}
                {focused?.sending.map((item) => (
                  <div
                    key={item.key}
                    data-guagua-feishu-sending={item.runId}
                    role="status"
                    className="flex items-center gap-2 rounded-lg bg-info/5 p-2.5 text-xs text-info"
                  >
                    <ClockIcon aria-hidden="true" className="size-3 shrink-0" />
                    <span>{formatWorkingStatusLabel(gt, item)}</span>
                    <span className="min-w-0 truncate">
                      {item.feishuPreview?.senderName ?? item.title}
                    </span>
                  </div>
                ))}
                {!inbox && focused?.clear ? (
                  <div
                    data-feishu-focus-empty="true"
                    className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground"
                  >
                    <T>No pending Feishu messages</T>
                  </div>
                ) : null}
                {Array.from(groups, renderGroup)}
                {visibleNeeds.filter((entry) => entry.item.kind !== "feishu").map(renderNeedsItem)}
                {visibleWorking
                  .filter((item) => item.kind === "child-thread" || item.workflowKind !== "feishu")
                  .map((item) => (
                    <WorkingCard
                      key={item.key}
                      item={item}
                      timestampFormat={props.timestampFormat}
                      canCancelWorkflow={false}
                      cancelling={false}
                      onOpenThread={props.onOpenThread}
                    />
                  ))}
              </>
            ) : tab === "needs" ? (
              visibleNeeds.length === 0 ? (
                <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                  <T>
                    All pending decisions are clear. New items appear here quietly without
                    interrupting chat.
                  </T>
                </div>
              ) : (
                <>
                  {stuckOrphans.length >= 2 ? (
                    <div className="flex items-center justify-between gap-2 px-1 text-3xs text-muted-foreground">
                      <span>{gt`${{ count: stuckOrphans.length }} stuck child threads`}</span>
                      <Button
                        type="button"
                        size="micro"
                        variant="ghost-muted"
                        data-guagua-dismiss-all-orphans="true"
                        onClick={handleDismissAllOrphans}
                      >
                        <T>Ignore all</T>
                      </Button>
                    </div>
                  ) : null}
                  <div className="flex flex-col">{visibleNeeds.map(renderNeedsItem)}</div>
                </>
              )
            ) : tab === "working" ? (
              visibleWorking.length === 0 ? (
                <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                  <T>No background tasks running right now.</T>
                </div>
              ) : (
                visibleWorking.map((item) => (
                  <WorkingCard
                    key={item.key}
                    item={item}
                    timestampFormat={props.timestampFormat}
                    canCancelWorkflow={props.canCancelWorkflow ?? props.canAnswer}
                    cancelling={item.kind === "workflow-run" && cancellingRunIds.has(item.runId)}
                    onOpenThread={props.onOpenThread}
                    {...(props.onCancelWorkflowRun !== undefined
                      ? { onCancelWorkflowRun: handleCancelWorkingRun }
                      : {})}
                  />
                ))
              )
            ) : (
              <>
                {visibleBriefs.length === 0 && visibleAlerts.length === 0 ? (
                  <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                    <T>No morning briefs or alerts right now.</T>
                  </div>
                ) : (
                  <>
                    {visibleBriefs.length > 0 ? (
                      <div className="flex flex-col">
                        {visibleBriefs.map((entry) => (
                          <ExitAnimatedCard key={entry.item.key} exitPhase={entry.exitPhase}>
                            <SummaryCard
                              card={entry.item}
                              timestampFormat={props.timestampFormat}
                              canAnswer={props.canAnswer}
                              leaving={entry.exitPhase !== null}
                              onSubmit={submitAnswer}
                            />
                          </ExitAnimatedCard>
                        ))}
                      </div>
                    ) : null}

                    {visibleAlerts.length > 0 ? (
                      <div className="flex flex-col gap-1.5">
                        <button
                          type="button"
                          data-guagua-alerts-toggle="true"
                          aria-expanded={alertsExpanded}
                          onClick={() => setAlertsExpanded((open) => !open)}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed border-warning/40 bg-warning/8 px-2.5 py-1.5 text-left text-2xs text-foreground transition-colors hover:bg-warning/14"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <AlertTriangleIcon aria-hidden="true" className="size-3 text-warning" />
                            <span>{gt`Health alerts (${{ count: model.alerts.length }})`}</span>
                          </span>
                          <ChevronDownIcon
                            aria-hidden="true"
                            className={cn(
                              "size-3 transition-transform",
                              alertsExpanded && "rotate-180",
                            )}
                          />
                        </button>
                        {alertsExpanded ? (
                          <div className="flex flex-col">
                            {visibleAlerts.map((entry) => (
                              <ExitAnimatedCard
                                key={entry.item.key}
                                exitPhase={entry.exitPhase}
                                spacing="sm"
                              >
                                <SummaryCard
                                  card={entry.item}
                                  timestampFormat={props.timestampFormat}
                                  canAnswer={props.canAnswer}
                                  leaving={entry.exitPhase !== null}
                                  onSubmit={submitAnswer}
                                />
                              </ExitAnimatedCard>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                )}

                {recentReceipts.length > 0 ? (
                  <div
                    data-guagua-recent-executions="true"
                    className="flex flex-col gap-1.5 border-t border-border/50 pt-2"
                  >
                    <button
                      type="button"
                      data-guagua-recent-toggle="true"
                      aria-expanded={recentExpanded}
                      onClick={() => setRecentExpanded((open) => !open)}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-muted/45 px-2.5 py-1.5 text-left text-2xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <span>{gt`Recent actions (${{ count: recentReceipts.length }})`}</span>
                      <ChevronDownIcon
                        aria-hidden="true"
                        className={cn(
                          "size-3 transition-transform",
                          recentExpanded && "rotate-180",
                        )}
                      />
                    </button>
                    {recentExpanded ? (
                      <ul className="flex flex-col gap-1">
                        {recentReceipts.map((receipt) => (
                          <li
                            key={receipt.id}
                            data-guagua-recent-item={receipt.outcome}
                            className="flex items-start gap-1.5 rounded-lg border border-border/60 bg-background/75 px-2 py-1.5 text-3xs"
                          >
                            <span className="mt-0.5">
                              <ExecutionOutcomeIcon outcome={receipt.outcome} />
                            </span>
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span className="leading-snug text-foreground">
                                {receipt.summary}
                              </span>
                              <span className="text-3xs text-muted-foreground tabular-nums">
                                {formatDayAwareTimestamp(
                                  receipt.completedAt,
                                  props.timestampFormat,
                                  undefined,
                                  undefined,
                                  m,
                                )}
                              </span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </>
      ) : null}
    </section>
  );

  if (props.mode === "popover") {
    return (
      <div className="pointer-events-none fixed inset-0 z-30">
        <div
          aria-hidden="true"
          className="pointer-events-auto fixed inset-0"
          onClick={props.onClosePopover}
        />
        {card}
      </div>
    );
  }

  return renderRail(card);
}
