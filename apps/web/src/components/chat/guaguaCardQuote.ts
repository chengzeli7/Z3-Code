import {
  ComposerContextId,
  ManagerTodo,
  type ComposerContextRecord,
  type UnknownContextRecord,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  sanitizeComposerContextLabel,
} from "@t3tools/shared/composerContextReferences";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import * as Schema from "effect/Schema";
import { splitTodoTitle } from "./guaguaActivity.logic";
import type { GuaguaExecutionReceipt, GuaguaTrackedSubmission } from "../../backgroundRelayStore";
import {
  resolveGuaguaExecutionOutcome,
  type GuaguaCardKind,
  type GuaguaExecutionReceiptKind,
} from "./guaguaRelayAdapter";

export const GUAGUA_CARD_CONTEXT_KIND = "guagua-card";

const MAX_BODY_CHARS = 12_000;
const MAX_FIELD_CHARS = 2_000;
const MAX_CHOICES = 12;

const QuotedTodo = Schema.Struct({ ...ManagerTodo.fields, project: Schema.NullOr(Schema.String) });

const isQuotedTodo = Schema.is(QuotedTodo);

export interface GuaguaBringToChatInput {
  readonly todo?: typeof QuotedTodo.Type;
  readonly code: string;
  readonly cardKind?: GuaguaCardKind | undefined;
  readonly title: string;
  readonly runId: string;
  readonly questionName: string;
  readonly targetLabel?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly quote?: string | null | undefined;
  readonly body?: string | null | undefined;
  readonly statusSummary?: string | null | undefined;
  readonly needsDecision?: string | null | undefined;
  readonly choices?: ReadonlyArray<string> | undefined;
  readonly shadowMode?: boolean | undefined;
  /** Non-destructive dismiss/defer/ack choice used to close the card after front-desk send succeeds. */
  readonly dismissChoiceValue?: string | null | undefined;
}

function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function buildManagerTodoQuote(item: ManagerTodo): GuaguaBringToChatInput {
  const { project, heading, detail } = splitTodoTitle(item.title);
  const summary = heading.replace(/[：:]$/, "") || heading;
  return {
    runId: "manager-todo",
    questionName: item.ledger?.question
      ? fnv1aHex(JSON.stringify([item.id, item.ledger.question.id, item.revision]))
      : fnv1aHex(item.id ?? JSON.stringify(item)),
    code: item.id ?? "todo",
    title: [project, summary].filter(Boolean).join(" · "),
    todo: { ...item, project, title: heading + detail },
  };
}

function sanitizeContextIdSegment(value: string, maxLength: number): string {
  return value
    .replace(/[^a-z0-9_-]+/giu, "-")
    .replace(/-+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, maxLength);
}

function trimBounded(value: string | null | undefined, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length <= maxLength ? trimmed : `${trimmed.slice(0, maxLength - 1)}…`;
}

export function formatGuaguaCardBannerSummary(card: Pick<GuaguaBringToChatInput, "title">): string {
  return card.title.replace(/\s+/gu, " ").trim();
}

export function buildGuaguaCardContextId(
  card: Pick<GuaguaBringToChatInput, "runId" | "questionName">,
): ComposerContextId {
  const raw = `${card.runId}:${card.questionName}`;
  const runPart = sanitizeContextIdSegment(card.runId, 48) || "run";
  const questionPart = sanitizeContextIdSegment(card.questionName, 36) || "question";
  const hash = fnv1aHex(raw);
  return ComposerContextId.make(`${GUAGUA_CARD_CONTEXT_KIND}_${runPart}_${questionPart}_${hash}`);
}

export function buildGuaguaCardContextRecord(card: GuaguaBringToChatInput): UnknownContextRecord {
  const contextId = buildGuaguaCardContextId(card);
  const compactTitle = formatGuaguaCardBannerSummary(card);
  const label = sanitizeComposerContextLabel(
    card.todo
      ? compactTitle
      : compactTitle.length > 0
        ? `卡片 ${card.code} · ${compactTitle}`
        : `卡片 ${card.code}`,
    GUAGUA_CARD_CONTEXT_KIND,
  );
  const targetLabel = trimBounded(card.targetLabel, MAX_FIELD_CHARS);
  const summary = trimBounded(card.summary, MAX_FIELD_CHARS);
  const quote = trimBounded(card.quote, MAX_FIELD_CHARS);
  const body = trimBounded(card.body, MAX_BODY_CHARS);
  const statusSummary = trimBounded(card.statusSummary, MAX_FIELD_CHARS);
  const needsDecision = trimBounded(card.needsDecision, MAX_FIELD_CHARS);
  const choices = (card.choices ?? [])
    .map((choice) => trimBounded(choice, 200))
    .filter((choice): choice is string => choice !== undefined)
    .slice(0, MAX_CHOICES);

  return {
    version: 1,
    kind: GUAGUA_CARD_CONTEXT_KIND,
    contextId,
    label,
    payload: {
      ...(card.cardKind === "feishu" ? { referenceOnly: true, authorization: "none" } : {}),
      code: card.code,
      ...(card.todo ? { todo: card.todo } : {}),
      ...(card.cardKind !== undefined ? { cardKind: card.cardKind } : {}),
      title: compactTitle || card.title,
      runId: card.runId,
      questionName: card.questionName,
      ...(targetLabel !== undefined ? { targetLabel } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(quote !== undefined ? { quote } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(statusSummary !== undefined ? { statusSummary } : {}),
      ...(needsDecision !== undefined ? { needsDecision } : {}),
      ...(choices.length > 0 ? { choices } : {}),
      ...(card.shadowMode !== undefined ? { shadowMode: card.shadowMode } : {}),
    },
  };
}

export function withGuaguaCardReference(
  prompt: string,
  record: UnknownContextRecord | null,
): string {
  if (!record || collectInlineContextIds(prompt).includes(record.contextId)) {
    return prompt;
  }
  const reference = formatComposerContextReference({
    kind: record.kind,
    contextId: record.contextId,
    label: record.label,
  });
  return prompt.length > 0 ? `${reference} ${prompt}` : reference;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function parseGuaguaCardContextRecord(
  record: ComposerContextRecord | undefined,
): GuaguaBringToChatInput | null {
  if (!record || record.kind !== GUAGUA_CARD_CONTEXT_KIND || !("payload" in record)) {
    return null;
  }
  const payload = record.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const data = payload as Record<string, unknown>;
  const code = asOptionalString(data.code);
  const title = asOptionalString(data.title);
  const runId = asOptionalString(data.runId);
  const questionName = asOptionalString(data.questionName);
  if (!code || !title || !runId || !questionName) {
    return null;
  }
  const rawChoices = Array.isArray(data.choices)
    ? data.choices.filter(
        (choice): choice is string => typeof choice === "string" && choice.length > 0,
      )
    : undefined;
  return {
    code,
    ...(isQuotedTodo(data.todo) ? { todo: data.todo } : {}),
    ...(typeof data.cardKind === "string" ? { cardKind: data.cardKind as GuaguaCardKind } : {}),
    title,
    runId,
    questionName,
    ...(asOptionalString(data.targetLabel)
      ? { targetLabel: asOptionalString(data.targetLabel) }
      : {}),
    ...(asOptionalString(data.summary) ? { summary: asOptionalString(data.summary) } : {}),
    ...(asOptionalString(data.quote) ? { quote: asOptionalString(data.quote) } : {}),
    ...(asOptionalString(data.body) ? { body: asOptionalString(data.body) } : {}),
    ...(asOptionalString(data.statusSummary)
      ? { statusSummary: asOptionalString(data.statusSummary) }
      : {}),
    ...(asOptionalString(data.needsDecision)
      ? { needsDecision: asOptionalString(data.needsDecision) }
      : {}),
    ...(rawChoices && rawChoices.length > 0 ? { choices: rawChoices } : {}),
    ...(typeof data.shadowMode === "boolean" ? { shadowMode: data.shadowMode } : {}),
  };
}

export function resolveGuaguaAutoDismissChoice(
  card: Pick<GuaguaBringToChatInput, "dismissChoiceValue" | "cardKind">,
): string | null {
  if (card.cardKind === "feishu") return null;
  const choice = card.dismissChoiceValue?.trim();
  return choice && choice.length > 0 ? choice : null;
}

export type GuaguaAutoDismissOutcome = "dismissed" | "skipped" | "failed";

/**
 * Keeps Feishu references open and closes other eligible cards after a front-desk message
 * carrying its quote has been sent successfully. Triggers the rail exit animation before
 * awaiting `workflows.answer` so a fast `workflowsLive` snapshot cannot cut off the transition,
 * and rolls back cleanly if answering fails.
 */
export async function dismissQuotedGuaguaCardAfterSend(input: {
  readonly environmentId: string;
  readonly card: GuaguaBringToChatInput;
  readonly answerQuestion: (answer: {
    readonly runId: string;
    readonly name: string;
    readonly choice: string;
  }) => Promise<boolean>;
  readonly requestCardExit: (environmentId: string, key: string) => void;
  readonly cancelCardExit: (environmentId: string, key: string) => void;
  readonly clearDraftsForQuestion: (prefix: string) => void;
  readonly completeSubmissions: (
    environmentId: string,
    completed: ReadonlyArray<{ readonly key: string; readonly receipt: GuaguaExecutionReceipt }>,
  ) => void;
  readonly formatReceiptSummary: (receiptKind: GuaguaExecutionReceiptKind, title: string) => string;
  readonly draftQuestionPrefix: string;
  readonly setDiscussion?: (key: string, active: boolean) => void;
  readonly now?: () => string;
}): Promise<GuaguaAutoDismissOutcome> {
  if (input.card.cardKind === "feishu") {
    input.setDiscussion?.(input.draftQuestionPrefix, true);
    return "skipped";
  }
  const choice = resolveGuaguaAutoDismissChoice(input.card);
  if (choice === null) return "skipped";

  const key = `${input.card.runId}:${input.card.questionName}`;
  input.requestCardExit(input.environmentId, key);

  let ok = false;
  try {
    ok = await input.answerQuestion({
      runId: input.card.runId,
      name: input.card.questionName,
      choice,
    });
  } catch {
    ok = false;
  }

  if (!ok) {
    input.cancelCardExit(input.environmentId, key);
    return "failed";
  }

  input.clearDraftsForQuestion(input.draftQuestionPrefix);
  const submittedAt = (input.now ?? (() => new Date().toISOString()))();
  const title = formatGuaguaCardBannerSummary(input.card) || input.card.title;
  const submission: GuaguaTrackedSubmission = {
    key,
    runId: input.card.runId,
    questionName: input.card.questionName,
    code: input.card.code,
    cardKind: input.card.cardKind ?? "other",
    title,
    choice,
    shadowMode: input.card.shadowMode === true,
    instantDismiss: true,
    submittedAt,
  };
  const resolved = resolveGuaguaExecutionOutcome({
    submission,
    run: undefined,
    hasActiveAlerts: false,
  });
  const receipt: GuaguaExecutionReceipt = {
    id: `${key}:${submittedAt}`,
    runId: input.card.runId,
    code: input.card.code,
    title,
    outcome: resolved.outcome,
    summary: input.formatReceiptSummary(resolved.receiptKind, title),
    completedAt: submittedAt,
  };
  input.completeSubmissions(input.environmentId, [{ key, receipt }]);
  return "dismissed";
}
