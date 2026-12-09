import type { ComposerContextId, ComposerContextRecord } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { msg, T, useGT } from "gt-react";
import { InboxIcon, ReplyIcon } from "lucide-react";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import type { ChatMarkdownContextReference } from "../ChatMarkdown";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerBanner } from "./ComposerBanner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import {
  formatGuaguaCardBannerSummary,
  parseGuaguaCardContextRecord,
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

export function UserMessageGuaguaCardBlock(props: {
  readonly reference: ChatMarkdownContextReference;
  readonly record: ComposerContextRecord | undefined;
}) {
  const gt = useGT();
  const card = parseGuaguaCardContextRecord(props.record);
  const copyMarkdown = formatComposerContextReference({
    kind: props.reference.kind,
    contextId: props.reference.contextId as ComposerContextId,
    label: props.reference.label,
  });
  const leading = props.reference.leading ?? false;
  const trailing = props.reference.trailing ?? false;

  if (!card) {
    return (
      <span
        data-markdown-copy={copyMarkdown}
        className={cn(
          "block min-w-0 rounded-lg bg-black/10 px-2.5 py-1.5 text-start text-xs text-muted-foreground dark:bg-black/35",
          !leading && "mt-[0.65rem]",
          !trailing && "mb-[0.65rem]",
        )}
      >
        {props.reference.label}
      </span>
    );
  }

  return (
    <span
      data-markdown-copy={copyMarkdown}
      className={cn("block", !leading && "mt-[0.65rem]", !trailing && "mb-[0.65rem]")}
    >
      <Popover>
        <PopoverTrigger
          openOnHover
          render={
            <button
              type="button"
              data-guagua-message-quote={card.code}
              aria-label={gt`Preview quoted card ${{ code: card.code }}`}
              className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg bg-black/10 px-2.5 py-1.5 text-start text-xs text-muted-foreground transition-colors hover:bg-black/14 focus-visible:outline-2 focus-visible:outline-ring dark:bg-black/35 dark:hover:bg-black/50"
            />
          }
        >
          <InboxIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-mono text-3xs font-semibold text-foreground/85">
            {card.code}
          </span>
          <span className="min-w-0 flex-1 truncate text-foreground/85">
            {formatGuaguaCardBannerSummary(card)}
          </span>
        </PopoverTrigger>
        <PopoverPopup
          aria-label={gt`Quoted card details`}
          tooltipStyle
          side="top"
          className="max-w-[min(30rem,calc(100vw-2rem))] whitespace-normal wrap-anywhere"
        >
          <ComposerBanner.Scroll>
            <GuaguaCardQuoteDetails card={card} />
          </ComposerBanner.Scroll>
        </PopoverPopup>
      </Popover>
    </span>
  );
}
