import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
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
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type {
  GuaguaFeishuCard,
  GuaguaGenericDecisionCard,
  GuaguaHandoffCard,
  GuaguaNeedsItem,
  GuaguaOrphanChildItem,
  GuaguaPrCard,
  GuaguaRelayTab,
  GuaguaRelayViewModel,
  GuaguaSummaryCard,
  GuaguaWorkingItem,
} from "./guaguaRelayAdapter";

const TWO_STEP_ARM_MS = 3500;
const LEAVE_FEEDBACK_MS = 900;

export interface GuaguaAnswerInput {
  readonly runId: string;
  readonly name: string;
  readonly choice: string;
  readonly reason?: string;
}

function isLiveMergeChoice(choice: string, shadowMode: boolean): boolean {
  if (shadowMode) return false;
  return choice.includes("合并") || /merge/i.test(choice);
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
  readonly card: GuaguaFeishuCard;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<void>;
  readonly onBringToChat: (code: string, title: string) => void;
}) {
  const gt = useGT();
  const { card } = props;
  const hasShort = card.shortDraft.length > 0 && card.shortChoiceValue !== null;
  const [variant, setVariant] = useState<"steady" | "short">("steady");
  const [editedText, setEditedText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showFull, setShowFull] = useState(false);

  const baseDraft = variant === "short" && hasShort ? card.shortDraft : card.steadyDraft;
  const currentText = editedText !== null ? editedText : baseDraft;
  const isEdited =
    editedText !== null &&
    baseDraft.length > 0 &&
    editedText.trim() !== baseDraft.trim() &&
    card.editSendChoiceValue !== null;

  const primaryChoice = isEdited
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
    if (isEdited && currentText.trim().length === 0) return;
    setBusy(true);
    await props.onSubmit(
      {
        runId: card.runId,
        name: card.questionName,
        choice: primaryChoice,
        ...(isEdited ? { reason: currentText.trim() } : {}),
      },
      isEdited
        ? gt`Submitted edited reply for ${{ code: card.code }}`
        : gt`Submitted ${{ code: card.code }}`,
    );
    setBusy(false);
  };

  const submitDismiss = async () => {
    if (!card.dismissChoiceValue || busy || !props.canAnswer) return;
    setBusy(true);
    await props.onSubmit(
      {
        runId: card.runId,
        name: card.questionName,
        choice: card.dismissChoiceValue,
      },
      gt`Dismissed ${{ code: card.code }}`,
    );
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

      {card.steadyDraft || card.shortDraft ? (
        <div className="flex flex-col gap-1.5">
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
                  setVariant("steady");
                  setEditedText(null);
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
                  setVariant("short");
                  setEditedText(null);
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
          ) : null}

          <textarea
            aria-label={gt`Feishu reply draft`}
            data-guagua-draft-input={card.code}
            rows={3}
            value={currentText}
            readOnly={card.editSendChoiceValue === null}
            onChange={(event) => setEditedText(event.target.value)}
            className="min-h-14 w-full resize-y rounded-lg border border-border/80 bg-card px-2 py-1.5 text-xs leading-relaxed text-foreground focus-visible:border-ring focus-visible:outline-none"
          />
        </div>
      ) : null}

      {showFull && card.body ? (
        <div className="max-h-44 overflow-y-auto rounded-lg border border-border/60 bg-card/70 px-2 py-1.5 text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
          {card.body}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {primaryChoice ? (
          <Button
            type="button"
            size="micro"
            variant="default"
            data-guagua-primary-action={card.code}
            disabled={busy || !props.canAnswer || (isEdited && currentText.trim().length === 0)}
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
          onClick={() => props.onBringToChat(card.code, card.summary || card.title)}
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

        {card.links[0] ? (
          <a
            href={card.links[0].url}
            target="_blank"
            rel="noreferrer"
            className="ms-auto inline-flex items-center gap-0.5 text-3xs text-muted-foreground hover:text-foreground"
          >
            <T>Source</T>
            <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
          </a>
        ) : card.body ? (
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
    </article>
  );
}

function PrDecisionCard(props: {
  readonly card: GuaguaPrCard;
  readonly timestampFormat: TimestampFormat;
  readonly canAnswer: boolean;
  readonly leaving: boolean;
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<void>;
  readonly onBringToChat: (code: string, title: string) => void;
}) {
  const gt = useGT();
  const { card } = props;
  const [busyChoice, setBusyChoice] = useState<string | null>(null);

  const handleChoice = async (choice: string) => {
    if (busyChoice !== null || !props.canAnswer) return;
    setBusyChoice(choice);
    await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice },
      gt`Submitted ${{ choice }} for ${{ code: card.code }}`,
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
          onClick={() => props.onBringToChat(card.code, displayTitle)}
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
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<void>;
  readonly onBringToChat: (code: string, title: string) => void;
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
      gt`Acknowledged ${{ code: card.code }}`,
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
      gt`Sent rework request to child thread (${{ code: card.code }})`,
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
          onClick={() => props.onBringToChat(card.code, card.taskTitle)}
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
          <input
            type="text"
            aria-label={gt`Rework reason`}
            data-guagua-reject-input={card.code}
            placeholder={gt`Describe changes for the child thread…`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && reason.trim().length > 0) {
                event.preventDefault();
                void submitReject();
              }
            }}
            className="w-full rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none"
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
              {busy ? gt`Sending…` : gt`Confirm rework`}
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
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<void>;
  readonly onBringToChat: (code: string, title: string) => void;
}) {
  const gt = useGT();
  const { card } = props;
  const [busyChoice, setBusyChoice] = useState<string | null>(null);
  const [showFull, setShowFull] = useState(false);

  const handleChoice = async (choice: string) => {
    if (busyChoice !== null || !props.canAnswer) return;
    setBusyChoice(choice);
    await props.onSubmit(
      { runId: card.runId, name: card.questionName, choice },
      gt`Submitted ${{ choice }} for ${{ code: card.code }}`,
    );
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
            onClick={() => void handleChoice(choice.value)}
          >
            {busyChoice === choice.value ? gt`Submitting…` : choice.value}
          </Button>
        ))}

        <Button
          type="button"
          size="micro"
          variant="outline"
          onClick={() => props.onBringToChat(card.code, card.title)}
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
    </article>
  );
}

function OrphanChildRow(props: {
  readonly item: GuaguaOrphanChildItem;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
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
      <Button
        type="button"
        size="micro"
        variant="ghost-muted"
        onClick={() => props.onOpenThread(item.threadId, item.environmentId)}
      >
        <T>Open thread</T>
        <ArrowUpRightIcon />
      </Button>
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
  readonly onSubmit: (input: GuaguaAnswerInput, successToast: string) => Promise<void>;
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
      gt`Dismissed ${{ code: card.code }}`,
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

/**
 * Direct-connected right-hand workflow activity rail for Guagua (呱呱).
 * Subscribes to native workflow questions/runs via `workflowsLive` and answers directly through
 * `workflows.answer` (0 model turns, never writes confirmation chatter into the front-desk chat).
 */
export function BackgroundRelayRail(props: {
  readonly environmentId: EnvironmentId;
  readonly model: GuaguaRelayViewModel;
  readonly timestampFormat: TimestampFormat;
  readonly mode: "inline" | "popover";
  readonly collapsed: boolean;
  readonly canAnswer: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onClosePopover?: () => void;
  readonly onAnswerQuestion: (input: GuaguaAnswerInput) => Promise<boolean>;
  readonly onBringToChat: (code: string, title: string) => void;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
}) {
  const { mode, onClosePopover } = props;
  const gt = useGT();
  const [tab, setTab] = useState<GuaguaRelayTab>("needs");
  const [alertsExpanded, setAlertsExpanded] = useState(false);
  const [leavingKeys, setLeavingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const leaveTimersRef = useRef<Map<string, number>>(new Map());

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

  const submitAnswer = async (input: GuaguaAnswerInput, successToast: string) => {
    const key = `${input.runId}:${input.name}`;
    const ok = await props.onAnswerQuestion(input);
    if (!ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not submit decision`,
      });
      return;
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
  };

  const isCollapsed = props.mode === "inline" && props.collapsed;

  const renderNeedsItem = (item: GuaguaNeedsItem) => {
    if (item.kind === "orphan-child") {
      return <OrphanChildRow key={item.key} item={item} onOpenThread={props.onOpenThread} />;
    }
    const leaving = leavingKeys.has(item.key);
    if (item.kind === "feishu") {
      return (
        <FeishuDecisionCard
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
            data-has-action={props.model.counts.needs > 0 ? "true" : "false"}
            className={cn(
              "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-3xs font-semibold tabular-nums",
              props.model.counts.needs > 0
                ? "bg-warning/18 text-warning"
                : "bg-muted text-muted-foreground",
            )}
          >
            {props.model.counts.needs}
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
                  { id: "needs", label: gt`Needs decision`, count: props.model.counts.needs },
                  { id: "working", label: gt`In progress`, count: props.model.counts.working },
                  { id: "brief", label: gt`Summary`, count: props.model.counts.brief },
                ] as const
              ).map((entry) => {
                const active = tab === entry.id;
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
                    <span className="truncate">{entry.label}</span>
                    <span className="text-3xs opacity-75 tabular-nums">{entry.count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-2">
            {tab === "needs" ? (
              props.model.needs.length === 0 ? (
                <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                  <T>
                    All pending decisions are clear. New items appear here quietly without
                    interrupting chat.
                  </T>
                </div>
              ) : (
                props.model.needs.map(renderNeedsItem)
              )
            ) : tab === "working" ? (
              props.model.working.length === 0 ? (
                <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                  <T>No background tasks running right now.</T>
                </div>
              ) : (
                props.model.working.map((item) => (
                  <WorkingCard
                    key={item.key}
                    item={item}
                    timestampFormat={props.timestampFormat}
                    onOpenThread={props.onOpenThread}
                  />
                ))
              )
            ) : props.model.briefs.length === 0 && props.model.alerts.length === 0 ? (
              <div className="px-3 py-6 text-center text-2xs leading-relaxed text-muted-foreground">
                <T>No morning briefs or alerts right now.</T>
              </div>
            ) : (
              <>
                {props.model.briefs.map((item) => (
                  <SummaryCard
                    key={item.key}
                    card={item}
                    timestampFormat={props.timestampFormat}
                    canAnswer={props.canAnswer}
                    leaving={leavingKeys.has(item.key)}
                    onSubmit={submitAnswer}
                  />
                ))}

                {props.model.alerts.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      data-guagua-alerts-toggle="true"
                      aria-expanded={alertsExpanded}
                      onClick={() => setAlertsExpanded((open) => !open)}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed border-border/80 bg-muted/45 px-2.5 py-1.5 text-left text-2xs text-muted-foreground transition-colors hover:bg-muted/75 hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangleIcon aria-hidden="true" className="size-3 text-warning" />
                        <span>{gt`Health alerts (${{ count: props.model.alerts.length }})`}</span>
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
                      ? props.model.alerts.map((alert) => (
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
