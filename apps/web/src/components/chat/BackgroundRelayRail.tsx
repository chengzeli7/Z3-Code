import type { EnvironmentId, ThreadId, WorkflowRunsSnapshot } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  InboxIcon,
  MessageSquarePlusIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import {
  guaguaDraftKey,
  guaguaDraftQuestionPrefix,
  guaguaOrphanKey,
  useGuaguaRailStore,
} from "../../backgroundRelayStore";
import { useQuietThreadShells } from "../../state/entities";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  adaptGuaguaRelayModel,
  countGuaguaPendingDecisions,
  validateFeishuEditDraft,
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
  type GuaguaWorkingItem,
} from "./guaguaRelayAdapter";

const TWO_STEP_ARM_MS = 3500;
const LEAVE_FEEDBACK_MS = 900;
const FEISHU_DRAFT_MAX_CHARS = 800;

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

export interface GuaguaBringToChatInput {
  readonly code: string;
  readonly title: string;
  readonly runId: string;
  readonly questionName: string;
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

function FeishuDecisionCard(props: {
  readonly environmentId: EnvironmentId;
  readonly card: GuaguaFeishuCard;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<boolean>;
  readonly onBringToChat: (input: GuaguaBringToChatInput) => void;
}) {
  const gt = useGT();
  const { card, environmentId } = props;
  const hasStructuredDraft = card.steadyDraft.length > 0 || card.shortDraft.length > 0;
  const hasShort = card.shortDraft.length > 0 && card.shortChoiceValue !== null;
  const [variant, setVariant] = useState<"steady" | "short">("steady");
  const [busy, setBusy] = useState(false);
  const [showFull, setShowFull] = useState(!hasStructuredDraft && Boolean(card.body));

  const draftKey = guaguaDraftKey({
    environmentId,
    runId: card.runId,
    questionName: card.questionName,
    tone: variant,
  });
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

  const primaryLabel = isEdited
    ? card.shadowMode
      ? gt`Record edited (shadow)`
      : gt`Send edited`
    : variant === "short"
      ? card.shadowMode
        ? gt`Use short (shadow)`
        : gt`Send short`
      : card.shadowMode
        ? gt`Use steady (shadow)`
        : gt`Send steady`;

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
      gt`Submitted ${{ code: card.code }}, awaiting background execution`,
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
      gt`Submitted ${{ code: card.code }}, awaiting background execution`,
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
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className={cn(
        "flex flex-col gap-2 rounded-xl border border-border/80 bg-background/90 p-2.5 transition-opacity duration-200",
        props.leaving && "pointer-events-none opacity-40",
      )}
    >
      <CardHeaderRow
        code={card.code}
        label={card.targetLabel ?? gt`Feishu message`}
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={card.shadowMode ? gt`Shadow` : card.urgency}
        badgeTone={card.shadowMode ? "muted" : "info"}
      />

      <p className="text-xs font-medium leading-snug text-foreground">
        {card.summary || card.title}
      </p>

      {card.quote ? (
        <blockquote className="border-l-2 border-border pl-2 text-2xs leading-relaxed text-muted-foreground">
          {card.quote}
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
        <div
          data-guagua-full-body={card.code}
          className="max-h-44 overflow-y-auto rounded-lg border border-border/60 bg-card/70 px-2 py-1.5 text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words"
        >
          {card.body}
        </div>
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
              title: card.summary || card.title,
              runId: card.runId,
              questionName: card.questionName,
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
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<boolean>;
  readonly onBringToChat: (input: GuaguaBringToChatInput) => void;
}) {
  const gt = useGT();
  const { card } = props;
  const [busyChoice, setBusyChoice] = useState<string | null>(null);

  const handleChoice = async (choice: string) => {
    if (busyChoice !== null || !props.canAnswer) return;
    setBusyChoice(choice);
    await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice },
      gt`Submitted ${{ code: card.code }}, awaiting background execution`,
    );
    setBusyChoice(null);
  };

  const displayTitle = card.prNumber !== null ? `#${card.prNumber} ${card.prTitle}` : card.prTitle;

  return (
    <article
      data-guagua-card={card.code}
      data-guagua-kind="pr"
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className={cn(
        "flex flex-col gap-2 rounded-xl border border-border/80 bg-background/90 p-2.5 transition-opacity duration-200",
        props.leaving && "pointer-events-none opacity-40",
      )}
    >
      <CardHeaderRow
        code={card.code}
        label={card.repository ?? gt`GitHub PR`}
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={card.shadowMode ? gt`Shadow` : null}
        badgeTone="muted"
      />

      <p className="text-xs font-medium leading-snug text-foreground">{displayTitle}</p>

      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
        <span className="min-w-0 truncate">
          {card.statusSummary ??
            (card.shadowMode
              ? gt`Shadow mode · CI passed and approved`
              : gt`CI passed · Ready to merge`)}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {card.choices.map((choice) => {
          const isDefer = choice.value.includes("暂不");
          if (isLiveMergeChoice(choice.value, card.shadowMode)) {
            return (
              <TwoStepAnswerButton
                key={choice.value}
                idleLabel={choice.value}
                confirmLabel={gt`Confirm ${{ action: choice.value }}?`}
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
              {busyChoice === choice.value ? gt`Submitting…` : choice.value}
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
              title: displayTitle,
              runId: card.runId,
              questionName: card.questionName,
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
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<boolean>;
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
      gt`Submitted ${{ code: card.code }}, awaiting background execution`,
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
      gt`Submitted rework for ${{ code: card.code }}, awaiting background delivery`,
    );
    setBusy(false);
  };

  return (
    <article
      data-guagua-card={card.code}
      data-guagua-kind="handoff"
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className={cn(
        "flex flex-col gap-2 rounded-xl border border-border/80 bg-background/90 p-2.5 transition-opacity duration-200",
        props.leaving && "pointer-events-none opacity-40",
      )}
    >
      <CardHeaderRow
        code={card.code}
        label={
          card.handoffStatus === "blocked" ? gt`Child thread blocked` : gt`Child thread completed`
        }
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={card.handoffStatus === "blocked" ? gt`Blocked` : null}
        badgeTone="warning"
      />

      <p className="text-xs font-medium leading-snug text-foreground">{card.taskTitle}</p>

      {card.summary ? (
        <p className="text-2xs leading-relaxed text-muted-foreground">{card.summary}</p>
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
            {busy && !rejectOpen ? gt`Submitting…` : gt`Acknowledge`}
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
              title: card.taskTitle,
              runId: card.runId,
              questionName: card.questionName,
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
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<boolean>;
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
      gt`Submitted ${{ code: card.code }}, awaiting background execution`,
    );
    setBusyChoice(null);
  };

  const submitReasonChoice = async () => {
    const trimmed = reasonText.trim();
    if (!reasonChoice || trimmed.length === 0 || busyChoice !== null || !props.canAnswer) return;
    setBusyChoice(reasonChoice);
    const ok = await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice: reasonChoice, reason: trimmed },
      gt`Submitted ${{ code: card.code }}, awaiting background execution`,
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
      className={cn(
        "flex flex-col gap-2 rounded-xl border border-border/80 bg-background/90 p-2.5 transition-opacity duration-200",
        props.leaving && "pointer-events-none opacity-40",
      )}
    >
      <CardHeaderRow
        code={card.code}
        label={card.subtitle ?? gt`Workflow decision`}
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={card.kind === "shadow_exit" ? gt`High risk` : null}
        badgeTone="warning"
      />

      <p className="text-xs font-medium leading-snug text-foreground">{card.title}</p>

      {showFull && card.body ? (
        <div className="max-h-44 overflow-y-auto rounded-lg border border-border/60 bg-card/70 px-2 py-1.5 text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
          {card.body}
        </div>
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
              title: card.title,
              runId: card.runId,
              questionName: card.questionName,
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
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onDismiss: (item: GuaguaOrphanChildItem) => void;
}) {
  const gt = useGT();
  const { item } = props;
  return (
    <div
      data-guagua-orphan-child={item.threadId}
      className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-border/80 bg-background/70 px-2.5 py-2"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "shrink-0 rounded px-1.5 py-0.5 text-3xs font-medium leading-tight",
              item.state === "stuck"
                ? "bg-warning/16 text-warning"
                : "bg-muted text-muted-foreground",
            )}
          >
            {item.state === "stuck" ? gt`Stuck (no receipt)` : gt`Completed (no receipt)`}
          </span>
          <span className="min-w-0 truncate text-xs text-foreground">
            {item.title ?? gt`Child thread task`}
          </span>
        </div>
        {item.errorDetail ? (
          <p className="truncate text-3xs text-muted-foreground">{item.errorDetail}</p>
        ) : null}
      </div>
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
  );
}

function WorkingCard(props: {
  readonly item: GuaguaWorkingItem;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const label = item.kind === "child-thread" ? gt`Child thread` : item.workflow;

  return (
    <article
      data-guagua-working={item.code}
      className="flex flex-col gap-1.5 rounded-xl border border-border/75 bg-background/85 p-2.5"
    >
      <CardHeaderRow
        code={item.code}
        label={label}
        timestamp={item.updatedAt}
        timestampFormat={props.timestampFormat}
      />
      <p className="text-xs font-medium leading-snug text-foreground">
        {item.title ?? gt`Background child thread`}
      </p>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-info" />
          <span className="min-w-0 truncate">
            {item.kind === "child-thread"
              ? gt`Child thread running…`
              : (item.detail ??
                (item.status === "paused" ? gt`Run paused` : gt`Running in background`))}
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
        ) : item.subjectUrl ? (
          <a
            href={item.subjectUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-0.5 text-3xs text-muted-foreground hover:text-foreground"
          >
            <T>Open</T>
            <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
          </a>
        ) : null}
      </div>
    </article>
  );
}

function SummaryCard(props: {
  readonly card: GuaguaSummaryCard;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const { card } = props;
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const label =
    card.kind === "brief"
      ? gt`Daily brief`
      : card.kind === "linear"
        ? gt`Linear update`
        : (card.component ?? gt`Health alert`);

  const handleAck = async () => {
    if (!card.ackChoiceValue || busy || !props.canAnswer) return;
    setBusy(true);
    await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice: card.ackChoiceValue },
      gt`Submitted ${{ code: card.code }}, awaiting background execution`,
    );
    setBusy(false);
  };

  return (
    <article
      data-guagua-summary={card.code}
      data-guagua-leaving={props.leaving ? "true" : "false"}
      className={cn(
        "flex flex-col gap-1.5 rounded-xl border border-border/75 bg-background/85 p-2.5 transition-opacity duration-200",
        props.leaving && "pointer-events-none opacity-40",
      )}
    >
      <CardHeaderRow
        code={card.code}
        label={label}
        timestamp={card.askedAt}
        timestampFormat={props.timestampFormat}
        badge={card.kind === "alert" ? card.severity : null}
        badgeTone={card.severity === "error" || card.severity === "warning" ? "warning" : "muted"}
      />
      <p className="text-xs font-medium leading-snug text-foreground">{card.title}</p>

      {card.summaryLines.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-2xs text-muted-foreground">
          {card.summaryLines.map((line) => (
            <li key={line} className="leading-snug">
              {line}
            </li>
          ))}
        </ul>
      ) : card.detail ? (
        <p className="text-2xs leading-relaxed text-muted-foreground">{card.detail}</p>
      ) : null}

      {card.hint ? (
        <p className="text-3xs leading-snug text-muted-foreground">{card.hint}</p>
      ) : null}

      {expanded && card.body ? (
        <div className="max-h-48 overflow-y-auto rounded-lg border border-border/60 bg-card/70 px-2 py-1.5 text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
          {card.body}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {card.ackChoiceValue ? (
          <Button
            type="button"
            size="micro"
            variant="outline"
            disabled={busy || !props.canAnswer}
            onClick={() => void handleAck()}
          >
            {busy ? gt`Submitting…` : gt`Acknowledge`}
          </Button>
        ) : null}
        {card.body ? (
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? <T>Collapse</T> : <T>Details</T>}
          </Button>
        ) : null}
        {card.links[0] ? (
          <a
            href={card.links[0].url}
            target="_blank"
            rel="noreferrer"
            className="ms-auto inline-flex items-center gap-0.5 text-3xs text-muted-foreground hover:text-foreground"
          >
            {card.links[0].label}
            <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
          </a>
        ) : null}
      </div>
    </article>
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
 * Subscribes to thread shells ONLY while expanded (zero ChatView scan overhead when collapsed),
 * and answers directly via `workflows.answer` (0 model turns).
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
  readonly mode: "inline" | "popover";
  readonly collapsed: boolean;
  readonly canAnswer: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onClosePopover?: () => void;
  readonly onAnswerQuestion: (input: GuaguaAnswerInput) => Promise<boolean>;
  readonly onBringToChat: (input: GuaguaBringToChatInput) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const { mode, onClosePopover } = props;
  const gt = useGT();
  const [tab, setTab] = useState<GuaguaRelayTab>("needs");
  const [alertsExpanded, setAlertsExpanded] = useState(false);
  const [leavingKeys, setLeavingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const leaveTimersRef = useRef<Map<string, number>>(new Map());

  const isCollapsed = props.mode === "inline" && props.collapsed;
  const shouldAdaptLive = props.model === undefined && !isCollapsed;
  const threadShells = useQuietThreadShells({ enabled: shouldAdaptLive });
  const dismissedOrphans = useGuaguaRailStore((state) => state.dismissedOrphansByKey);
  const dismissOrphan = useGuaguaRailStore((state) => state.dismissOrphan);

  const model: GuaguaRelayViewModel =
    props.model !== undefined
      ? props.model
      : isCollapsed
        ? EMPTY_VIEW_MODEL
        : adaptGuaguaRelayModel({
            snapshot: props.snapshot,
            snapshotSummary: props.snapshotSummary,
            environmentId: props.environmentId,
            threads: threadShells,
            activeThreadId: props.activeThreadId ?? null,
            dismissedOrphans,
          });

  // Header badge always matches the sidebar pending-decisions count (workflowNeeds).
  const headerBadgeCount =
    props.model !== undefined
      ? props.model.counts.workflowNeeds
      : props.snapshotSummary != null
        ? props.snapshotSummary.pendingDecisionCount
        : countGuaguaPendingDecisions(props.snapshot);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending leave-animation timers on unmount
  useEffect(() => {
    const timers = leaveTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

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

  const submitAnswer = async (input: GuaguaAnswerInput, successToast: string): Promise<boolean> => {
    const key = `${input.runId}:${input.name}`;
    const ok = await props.onAnswerQuestion(input);
    if (!ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not submit decision`,
      });
      return false;
    }
    setLeavingKeys((current) => {
      const next = new Set(current);
      next.add(key);
      return next;
    });
    const existingTimer = leaveTimersRef.current.get(key);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    const timer = window.setTimeout(() => {
      leaveTimersRef.current.delete(key);
      setLeavingKeys((current) => {
        if (!current.has(key)) return current;
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }, LEAVE_FEEDBACK_MS);
    leaveTimersRef.current.set(key, timer);
    toastManager.add({
      type: "success",
      title: successToast,
    });
    return true;
  };

  const handleDismissOrphan = (item: GuaguaOrphanChildItem) => {
    dismissOrphan(guaguaOrphanKey(item.environmentId, item.threadId), item.updatedAt);
  };

  const renderNeedsItem = (item: GuaguaNeedsItem) => {
    if (item.kind === "orphan-child") {
      return (
        <OrphanChildRow
          key={item.key}
          item={item}
          onOpenThread={props.onOpenThread}
          onDismiss={handleDismissOrphan}
        />
      );
    }
    const leaving = leavingKeys.has(item.key);
    if (item.kind === "feishu") {
      return (
        <FeishuDecisionCard
          key={item.key}
          environmentId={props.environmentId}
          card={item}
          timestampFormat={props.timestampFormat}
          canAnswer={props.canAnswer}
          leaving={leaving}
          onSubmit={submitAnswer}
          onBringToChat={props.onBringToChat}
        />
      );
    }
    if (item.kind === "pr") {
      return (
        <PrDecisionCard
          key={item.key}
          card={item}
          timestampFormat={props.timestampFormat}
          canAnswer={props.canAnswer}
          leaving={leaving}
          onSubmit={submitAnswer}
          onBringToChat={props.onBringToChat}
        />
      );
    }
    if (item.kind === "handoff") {
      return (
        <HandoffDecisionCard
          key={item.key}
          card={item}
          environmentId={props.environmentId}
          timestampFormat={props.timestampFormat}
          canAnswer={props.canAnswer}
          leaving={leaving}
          onSubmit={submitAnswer}
          onBringToChat={props.onBringToChat}
          onOpenThread={props.onOpenThread}
        />
      );
    }
    return (
      <GenericDecisionCard
        key={item.key}
        card={item}
        timestampFormat={props.timestampFormat}
        canAnswer={props.canAnswer}
        leaving={leaving}
        onSubmit={submitAnswer}
        onBringToChat={props.onBringToChat}
      />
    );
  };

  const card = (
    <section
      aria-label={gt`Background activity rail`}
      data-background-relay-rail="true"
      data-background-relay-mode={props.mode}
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
          <InboxIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-xs font-medium text-foreground">
            <T>Background activity</T>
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
          <div className="flex shrink-0 items-center gap-1 border-b border-border/50 bg-muted/45 px-2 py-1.5">
            <div
              className="grid w-full grid-cols-3 gap-1"
              role="tablist"
              aria-label={gt`Filter background activity`}
            >
              {(
                [
                  { id: "needs", label: gt`Needs decision`, count: model.counts.needs },
                  { id: "working", label: gt`In progress`, count: model.counts.working },
                  { id: "brief", label: gt`Summary`, count: model.counts.brief },
                ] as const
              ).map((entry) => {
                const active = tab === entry.id;
                const hasAlertDot = entry.id === "brief" && model.counts.alerts > 0;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(entry.id)}
                    className={cn(
                      "inline-flex cursor-pointer items-center justify-center gap-1 rounded-md border px-1.5 py-1 text-3xs transition-colors",
                      active
                        ? "border-border bg-card font-semibold text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {hasAlertDot ? (
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-warning"
                      />
                    ) : null}
                    <span className="truncate">{entry.label}</span>
                    <span className="text-3xs opacity-75 tabular-nums">{entry.count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-2">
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
                  search={{ env: props.environmentId }}
                  className="shrink-0 font-medium underline"
                >
                  <T>View all</T>
                </Link>
              </div>
            ) : null}

            {tab === "needs" ? (
              model.needs.length === 0 ? (
                <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                  <T>
                    All pending decisions are clear. New items appear here quietly without
                    interrupting chat.
                  </T>
                </div>
              ) : (
                model.needs.map(renderNeedsItem)
              )
            ) : tab === "working" ? (
              model.working.length === 0 ? (
                <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                  <T>No background tasks running right now.</T>
                </div>
              ) : (
                model.working.map((item) => (
                  <WorkingCard
                    key={item.key}
                    item={item}
                    timestampFormat={props.timestampFormat}
                    onOpenThread={props.onOpenThread}
                  />
                ))
              )
            ) : model.briefs.length === 0 && model.alerts.length === 0 ? (
              <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                <T>No morning briefs or alerts right now.</T>
              </div>
            ) : (
              <>
                {model.briefs.map((item) => (
                  <SummaryCard
                    key={item.key}
                    card={item}
                    timestampFormat={props.timestampFormat}
                    canAnswer={props.canAnswer}
                    leaving={leavingKeys.has(item.key)}
                    onSubmit={submitAnswer}
                  />
                ))}

                {model.alerts.length > 0 ? (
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
                    {alertsExpanded
                      ? model.alerts.map((alert) => (
                          <SummaryCard
                            key={alert.key}
                            card={alert}
                            timestampFormat={props.timestampFormat}
                            canAnswer={props.canAnswer}
                            leaving={leavingKeys.has(alert.key)}
                            onSubmit={submitAnswer}
                          />
                        ))
                      : null}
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

  return card;
}
