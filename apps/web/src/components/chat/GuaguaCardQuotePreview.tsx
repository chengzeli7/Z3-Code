import type { ComposerContextRecord } from "@t3tools/contracts";
import type { ComposerContextReferenceOccurrence } from "@t3tools/shared/composerContextReferences";
import { isObject } from "effect/Predicate";
import { msg, T } from "gt-react";
import { InfoIcon, ListTodoIcon, MessageSquareIcon, ReplyIcon } from "lucide-react";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import {
  formatGuaguaCardBannerSummary,
  GUAGUA_CARD_CONTEXT_KIND,
  type GuaguaBringToChatInput,
} from "./guaguaCardQuote";

export function GuaguaCardQuoteDetails(props: { readonly card: GuaguaBringToChatInput }) {
  const { card } = props;
  const distinctSummary =
    card.summary && card.summary.trim() !== card.title.trim() ? card.summary.trim() : null;
  const distinctBody =
    card.body &&
    card.body.trim() !== card.title.trim() &&
    card.body.trim() !== (distinctSummary ?? "")
      ? card.body.trim()
      : null;

  return (
    <div
      data-guagua-quote-preview={card.code}
      className="flex min-w-0 flex-col gap-2 text-start text-xs text-foreground"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="shrink-0 rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-3xs font-semibold leading-tight text-foreground">
          {card.code}
        </span>
        {card.shadowMode ? (
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-3xs font-medium leading-tight text-muted-foreground">
            <T>Trial</T>
          </span>
        ) : null}
        {card.targetLabel ? (
          <span className="min-w-0 truncate text-3xs text-muted-foreground">
            {card.targetLabel}
          </span>
        ) : null}
      </div>

      <p className="font-medium leading-snug text-foreground wrap-anywhere">{card.title}</p>

      {card.quote ? (
        <blockquote className="border-l-2 border-border pl-2 text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap wrap-anywhere">
          {card.quote}
        </blockquote>
      ) : null}

      {distinctSummary ? (
        <p className="text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap wrap-anywhere">
          {distinctSummary}
        </p>
      ) : null}

      {card.statusSummary ? (
        <p className="text-2xs leading-snug text-muted-foreground wrap-anywhere">
          {card.statusSummary}
        </p>
      ) : null}

      {card.needsDecision ? (
        <p className="rounded-md bg-warning/10 px-2 py-1 text-2xs leading-snug text-warning whitespace-pre-wrap wrap-anywhere">
          {card.needsDecision}
        </p>
      ) : null}

      {distinctBody ? (
        <div className="rounded-lg border border-border/60 bg-card/70 px-2 py-1.5 text-2xs leading-relaxed text-muted-foreground whitespace-pre-wrap wrap-anywhere">
          {distinctBody}
        </div>
      ) : null}

      {card.choices && card.choices.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {card.choices.map((choice) => (
            <span
              key={choice}
              className="rounded border border-border/70 bg-muted/60 px-1.5 py-0.5 text-3xs text-muted-foreground"
            >
              {choice}
            </span>
          ))}
        </div>
      ) : null}

      <p className="border-t border-border/50 pt-1.5 font-mono text-3xs text-muted-foreground/80 break-all">
        {card.runId}:{card.questionName}
      </p>
    </div>
  );
}

export function guaguaCardQuoteBannerItem(
  card: GuaguaBringToChatInput,
  onDismiss: () => void,
  resolve: MessageResolver,
): ComposerBannerStackItem {
  if (card.todo) {
    return {
      id: "guagua-card-quote",
      variant: "default",
      icon: <ListTodoIcon />,
      title: resolve(msg`To do`),
      separator: true,
      description: card.title,
      dismissLabel: resolve(msg`Remove quoted card`),
      onDismiss,
    };
  }
  return {
    id: "guagua-card-quote",
    variant: "default",
    icon: <ReplyIcon />,
    title: resolve(msg`Quoted card ${{ code: card.code }}`),
    separator: true,
    description: formatGuaguaCardBannerSummary(card),
    details: <GuaguaCardQuoteDetails card={card} />,
    detailsLabel: resolve(msg`Preview quoted card ${{ code: card.code }}`),
    dismissLabel: resolve(msg`Remove quoted card`),
    onDismiss,
  };
}

const quoteStyles = {
  pr: {
    Icon: PullRequestGlyph.pullRequest,
    tone: "text-(--context-chip-pull-request,var(--info-foreground))",
  },
  feishu: {
    Icon: MessageSquareIcon,
    tone: "text-(--context-chip-thread,var(--success-foreground))",
  },
  todo: { Icon: ListTodoIcon, tone: "text-warning-foreground" },
  other: { Icon: InfoIcon, tone: "text-muted-foreground" },
};

export function UserMessageGuaguaCardBlock({
  reference,
  record,
}: {
  readonly reference: ComposerContextReferenceOccurrence;
  readonly record: ComposerContextRecord | undefined;
}) {
  // Older messages may carry just the link or a partial payload.
  const payload =
    record?.kind === GUAGUA_CARD_CONTEXT_KIND && "payload" in record && isObject(record.payload)
      ? record.payload
      : undefined;
  const managerTodo = reference.contextId.startsWith("guagua-card_manager-todo_");
  const label = reference.label.replace(/^卡片\s+/u, "");
  const separator = label.indexOf("·");
  const labelCode =
    separator > 0
      ? label.slice(0, separator).trim()
      : /^[a-z]\d+$/iu.test(label)
        ? label
        : undefined;
  const idCode = /(?:^|[_-])([PFT]\d+)(?:[_-]|$)/iu.exec(reference.contextId)?.[1];
  const code = managerTodo
    ? undefined
    : (typeof payload?.code === "string" && payload.code.trim()) || labelCode || idCode;
  const title =
    (typeof payload?.title === "string" && payload.title.trim()) ||
    (managerTodo
      ? label
      : separator > 0
        ? label.slice(separator + 1).trim()
        : labelCode
          ? ""
          : label);
  const atoll =
    payload?.runId === "atoll" ||
    (!payload?.runId && reference.contextId.startsWith("guagua-card_atoll_"));
  const { Icon, tone } =
    payload?.cardKind === "pr" || /^P\d+$/iu.test(code ?? "")
      ? quoteStyles.pr
      : payload?.cardKind === "feishu" || /^F\d+$/iu.test(code ?? "")
        ? quoteStyles.feishu
        : managerTodo || atoll || /^T\d+$/iu.test(code ?? "")
          ? quoteStyles.todo
          : quoteStyles.other;

  return (
    <span
      data-thread-find-ignore
      data-markdown-copy={reference.source}
      data-guagua-message-quote={code ?? ""}
      className="flex w-fit max-w-full min-w-0 cursor-default items-center gap-1.5 rounded-lg bg-message-foreground/[0.06] px-2 py-1 text-xs leading-4 inset-ring inset-ring-message-foreground/8 dark:bg-background/40"
    >
      <Icon aria-hidden className={cn("size-3.5 shrink-0", tone)} />
      {code && (
        <span className={cn("max-w-[12ch] shrink-0 truncate font-medium tabular-nums", tone)}>
          {code}
        </span>
      )}
      {code && title && (
        <span aria-hidden className="text-message-foreground/50">
          ·
        </span>
      )}
      {title && (
        <span className="min-w-0 truncate text-message-foreground/80" dir="auto">
          {title}
        </span>
      )}
    </span>
  );
}
