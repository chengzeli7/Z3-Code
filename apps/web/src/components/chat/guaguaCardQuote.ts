import {
  ComposerContextId,
  type ComposerContextRecord,
  type UnknownContextRecord,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  sanitizeComposerContextLabel,
} from "@t3tools/shared/composerContextReferences";
import { collectInlineContextIds } from "~/lib/composerContextReferences";
import type { GuaguaCardKind } from "./guaguaRelayAdapter";

export const GUAGUA_CARD_CONTEXT_KIND = "guagua-card";

const MAX_BODY_CHARS = 12_000;
const MAX_FIELD_CHARS = 2_000;
const MAX_CHOICES = 12;

export interface GuaguaBringToChatInput {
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
}

function fnv1aHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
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
    compactTitle.length > 0 ? `卡片 ${card.code} · ${compactTitle}` : `卡片 ${card.code}`,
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
      code: card.code,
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
