import {
  isBackgroundInboundMessage,
  resolveUserMessagePresentation,
} from "@t3tools/client-runtime/user-message";
import type { MessageId, OrchestrationV2LinkedSender, RunId, ThreadId } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import type { TimelineEntry } from "../../session-logic";

export type BackgroundRelayFilter = "all" | "action" | "relay";

export type BackgroundRelayTagKind = "feishu" | "action" | "subthread" | "radar";

export interface FeishuDraftSuggestion {
  readonly targetLabel: string | null;
  readonly steady: string;
  readonly short: string | null;
}

export type PendingActionKind = "resolve-conflict" | "merge" | "release" | "approve";

export interface PendingDecisionAction {
  readonly kind: PendingActionKind;
}

export interface BackgroundRelayFeedItem {
  readonly id: MessageId;
  readonly runId: RunId | null;
  readonly createdAt: string;
  readonly queued: boolean;
  readonly attribution: "agent" | "t3code";
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  readonly inferredTitle: string | null;
  readonly tagKind: BackgroundRelayTagKind;
  readonly category: "action" | "relay";
  readonly summary: string;
  readonly fullText: string;
  readonly replySummary: string | null;
  readonly replyFullText: string | null;
  readonly replyStreaming: boolean;
  readonly feishuDraft: FeishuDraftSuggestion | null;
  readonly pendingAction: PendingDecisionAction | null;
  readonly isNew: boolean;
}

export interface BackgroundRelayVisitState {
  readonly threadKey: string | null;
  readonly hydrated: boolean;
  readonly seenEntryIds: ReadonlySet<string>;
  readonly newArrivalIds: ReadonlySet<MessageId>;
}

export function createInitialBackgroundRelayVisitState(
  threadKey: string | null,
  hydrated: boolean,
  timelineEntries: ReadonlyArray<TimelineEntry>,
): BackgroundRelayVisitState {
  return {
    threadKey,
    hydrated,
    seenEntryIds: hydrated ? new Set(timelineEntries.map((entry) => entry.id)) : new Set(),
    newArrivalIds: new Set(),
  };
}

/**
 * Tracks newly arriving background inbound messages during this live thread visit.
 * Initial hydration and prepended history pages never count as new live arrivals.
 */
export function reconcileBackgroundRelayVisitState(
  previous: BackgroundRelayVisitState,
  input: {
    readonly threadKey: string | null;
    readonly hydrated: boolean;
    readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  },
): BackgroundRelayVisitState {
  if (previous.threadKey !== input.threadKey) {
    return createInitialBackgroundRelayVisitState(
      input.threadKey,
      input.hydrated,
      input.timelineEntries,
    );
  }
  if (!input.hydrated) return previous;
  if (!previous.hydrated) {
    return createInitialBackgroundRelayVisitState(input.threadKey, true, input.timelineEntries);
  }

  let hasUnseen = false;
  for (const entry of input.timelineEntries) {
    if (!previous.seenEntryIds.has(entry.id)) {
      hasUnseen = true;
      break;
    }
  }
  if (!hasUnseen) return previous;

  let lastSeenIndex = -1;
  for (let index = input.timelineEntries.length - 1; index >= 0; index -= 1) {
    if (previous.seenEntryIds.has(input.timelineEntries[index]!.id)) {
      lastSeenIndex = index;
      break;
    }
  }

  const nextSeenEntryIds = new Set(previous.seenEntryIds);
  let nextNewArrivalIds: Set<MessageId> | null = null;
  for (let index = 0; index < input.timelineEntries.length; index += 1) {
    const entry = input.timelineEntries[index]!;
    if (nextSeenEntryIds.has(entry.id)) continue;
    nextSeenEntryIds.add(entry.id);
    if (
      index > lastSeenIndex &&
      entry.kind === "message" &&
      isBackgroundInboundMessage(entry.message)
    ) {
      nextNewArrivalIds ??= new Set(previous.newArrivalIds);
      nextNewArrivalIds.add(entry.message.id);
    }
  }

  return {
    ...previous,
    seenEntryIds: nextSeenEntryIds,
    newArrivalIds: nextNewArrivalIds ?? previous.newArrivalIds,
  };
}

export function clearBackgroundRelayNewArrivals(
  state: BackgroundRelayVisitState,
): BackgroundRelayVisitState {
  if (state.newArrivalIds.size === 0) return state;
  return { ...state, newArrivalIds: new Set() };
}

function normalizePlainText(text: string): string {
  return composerFileLinksToPlainText(
    replaceComposerContextReferences(text, (reference) => reference.label),
  )
    .normalize("NFC")
    .trim();
}

function cleanLine(line: string): string {
  return line
    .replace(/^[-*•>\s]+/, "")
    .replace(/^#+\s*/, "")
    .replace(/\*\*/g, "")
    .trim();
}

function extractSummary(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map(cleanLine)
    .filter((line) => line.length > 0 && !line.startsWith("[T3 Code:"));
  if (lines.length === 0) return "";
  const first = lines[0]!;
  if (first.length >= 28 || lines.length === 1) return first;
  return `${first}: ${lines[1]!}`;
}

function extractLabeledDraft(text: string, labelPattern: RegExp): string | null {
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const stripped = raw
      .replace(/^[-*•>\s]+/, "")
      .replace(/^#+\s*/, "")
      .replace(/\*\*/g, "")
      .trim();
    const match = labelPattern.exec(stripped);
    if (!match) continue;
    const remainder = stripped
      .slice(match[0].length)
      .replace(/^[\s:：\-—]+/, "")
      .replace(/^[「“"]|[」”"]$/g, "")
      .trim();
    if (remainder.length > 0) {
      return remainder;
    }
    for (let nextIndex = index + 1; nextIndex < Math.min(lines.length, index + 4); nextIndex += 1) {
      const candidate = lines[nextIndex]!.replace(/^>\s?/, "").trim();
      if (candidate.length === 0) continue;
      if (/^(?:稳妥版|简短版|备用版|回复目标|飞书|待拍板|说明)/.test(cleanLine(candidate))) {
        break;
      }
      return candidate.replace(/^[「“"]|[」”"]$/g, "").trim();
    }
  }
  return null;
}

const STEADY_LABEL = /^(?:【\s*稳妥版\s*】|稳妥版(?:\s*[（(][^）)]*[）)])?)\s*[:：]?/;
const SHORT_LABEL = /^(?:【\s*简短版\s*】|简短版(?:\s*[（(][^）)]*[）)])?)\s*[:：]?/;
const FEISHU_TARGET_PATTERN =
  /(?:回复目标|飞书私聊|飞书群聊|私聊对象|目标群|发送对象)\s*[:：]\s*([^\r\n]+)/;

export function parseFeishuDraftSuggestion(text: string): FeishuDraftSuggestion | null {
  const steady = extractLabeledDraft(text, STEADY_LABEL);
  const short = extractLabeledDraft(text, SHORT_LABEL);
  if (steady === null && short === null) return null;
  const targetMatch = FEISHU_TARGET_PATTERN.exec(text);
  const targetLabel = targetMatch?.[1]?.replace(/\*\*/g, "").trim() || null;
  return {
    targetLabel,
    steady: steady ?? short!,
    short: steady !== null ? short : null,
  };
}

const PENDING_DECISION_PATTERN =
  /待拍板|是否授权|确认后执行|授权解冲突|等待人工|等你拍板|请拍板|请确认是否|是否合并|需你确认|需要你确认|待确认/;

function detectPendingAction(text: string): PendingDecisionAction | null {
  if (!PENDING_DECISION_PATTERN.test(text)) return null;
  if (/解冲突|冲突/.test(text)) return { kind: "resolve-conflict" };
  if (/合并|合入|\bmerge\b/i.test(text)) return { kind: "merge" };
  if (/发布|部署|上线/.test(text)) return { kind: "release" };
  return { kind: "approve" };
}

function inferSourceTitle(text: string): string | null {
  const firstLine = text
    .split(/\r?\n/)
    .map(cleanLine)
    .find((line) => line.length > 0 && !line.startsWith("[T3 Code:"));
  if (!firstLine) return null;
  const prMatch = /(PR\s*#\d+(?:\s*[·•-]\s*[^\s，。,；;]{2,20})?)/i.exec(firstLine);
  if (prMatch?.[1]) return prMatch[1].trim();
  const feishuMatch = /([^\s，。:：]{2,12}(?:私聊|群聊|飞书))/.exec(firstLine);
  if (feishuMatch?.[1]) return feishuMatch[1].trim();
  return null;
}

const RADAR_HINT_PATTERN = /雷达|巡检|探针|简报|日报|飞书|radar/i;

export interface QueuedBackgroundRelaySource {
  readonly messageId: MessageId;
  readonly runId: RunId;
  readonly createdAt: string;
  readonly text: string;
  readonly attribution: "agent" | "t3code";
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
}

/**
 * Derives newest-first background relay feed items from the thread's full timeline entries
 * plus any currently queued background runs.
 */
export function deriveBackgroundRelayFeed(input: {
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly queuedBackground?: ReadonlyArray<QueuedBackgroundRelaySource>;
  readonly newArrivalIds: ReadonlySet<MessageId>;
}): ReadonlyArray<BackgroundRelayFeedItem> {
  const replyByRunId = new Map<RunId, { readonly text: string; readonly streaming: boolean }>();
  const unrunReplyByTriggerId = new Map<
    MessageId,
    { readonly text: string; readonly streaming: boolean }
  >();

  let currentUnrunBackgroundTriggerId: MessageId | null = null;
  for (const entry of input.timelineEntries) {
    if (entry.kind !== "message") continue;
    if (entry.message.role === "user") {
      if (isBackgroundInboundMessage(entry.message) && entry.message.runId === null) {
        currentUnrunBackgroundTriggerId = entry.message.id;
      } else {
        currentUnrunBackgroundTriggerId = null;
      }
      continue;
    }
    if (entry.message.role === "assistant") {
      if (entry.message.runId !== null) {
        replyByRunId.set(entry.message.runId, {
          text: entry.message.text,
          streaming: entry.message.streaming,
        });
      } else if (currentUnrunBackgroundTriggerId !== null) {
        unrunReplyByTriggerId.set(currentUnrunBackgroundTriggerId, {
          text: entry.message.text,
          streaming: entry.message.streaming,
        });
      }
    }
  }

  const seenIds = new Set<MessageId>();
  const chronological: BackgroundRelayFeedItem[] = [];

  for (const entry of input.timelineEntries) {
    if (entry.kind !== "message" || entry.message.role !== "user") continue;
    if (!isBackgroundInboundMessage(entry.message)) continue;
    if (seenIds.has(entry.message.id)) continue;
    seenIds.add(entry.message.id);

    const presentation = resolveUserMessagePresentation(entry.message);
    const attribution = presentation.attribution === "t3code" ? "t3code" : "agent";
    const fullText = normalizePlainText(presentation.text);
    const reply =
      entry.message.runId !== null
        ? replyByRunId.get(entry.message.runId)
        : unrunReplyByTriggerId.get(entry.message.id);
    const replyFullText = reply ? normalizePlainText(reply.text) : null;
    const replySummary =
      replyFullText && replyFullText.length > 0 ? extractSummary(replyFullText) : null;
    const combinedForDetection = [fullText, replyFullText ?? ""].filter(Boolean).join("\n");
    const feishuDraft = parseFeishuDraftSuggestion(combinedForDetection);
    const pendingAction = feishuDraft === null ? detectPendingAction(combinedForDetection) : null;
    const hasThreadSender =
      entry.message.senderThreadId !== undefined || entry.message.linkedSender !== undefined;

    const tagKind: BackgroundRelayTagKind =
      feishuDraft !== null
        ? "feishu"
        : pendingAction !== null
          ? "action"
          : !hasThreadSender || RADAR_HINT_PATTERN.test(fullText)
            ? "radar"
            : "subthread";
    const category: "action" | "relay" =
      tagKind === "feishu" || tagKind === "action" ? "action" : "relay";

    chronological.push({
      id: entry.message.id,
      runId: entry.message.runId,
      createdAt: entry.message.createdAt,
      queued: false,
      attribution,
      ...(entry.message.senderThreadId !== undefined
        ? { senderThreadId: entry.message.senderThreadId }
        : {}),
      ...(entry.message.linkedSender !== undefined
        ? { linkedSender: entry.message.linkedSender }
        : {}),
      inferredTitle: feishuDraft?.targetLabel ?? inferSourceTitle(fullText),
      tagKind,
      category,
      summary: extractSummary(fullText),
      fullText,
      replySummary,
      replyFullText: replyFullText && replyFullText.length > 0 ? replyFullText : null,
      replyStreaming: reply?.streaming === true,
      feishuDraft,
      pendingAction,
      isNew: input.newArrivalIds.has(entry.message.id),
    });
  }

  for (const queued of input.queuedBackground ?? []) {
    if (seenIds.has(queued.messageId)) continue;
    seenIds.add(queued.messageId);
    const fullText = normalizePlainText(queued.text);
    const feishuDraft = parseFeishuDraftSuggestion(fullText);
    const pendingAction = feishuDraft === null ? detectPendingAction(fullText) : null;
    const hasThreadSender =
      queued.senderThreadId !== undefined || queued.linkedSender !== undefined;
    const tagKind: BackgroundRelayTagKind =
      feishuDraft !== null
        ? "feishu"
        : pendingAction !== null
          ? "action"
          : !hasThreadSender || RADAR_HINT_PATTERN.test(fullText)
            ? "radar"
            : "subthread";
    const category: "action" | "relay" =
      tagKind === "feishu" || tagKind === "action" ? "action" : "relay";

    chronological.push({
      id: queued.messageId,
      runId: queued.runId,
      createdAt: queued.createdAt,
      queued: true,
      attribution: queued.attribution,
      ...(queued.senderThreadId !== undefined ? { senderThreadId: queued.senderThreadId } : {}),
      ...(queued.linkedSender !== undefined ? { linkedSender: queued.linkedSender } : {}),
      inferredTitle: feishuDraft?.targetLabel ?? inferSourceTitle(fullText),
      tagKind,
      category,
      summary: extractSummary(fullText),
      fullText,
      replySummary: null,
      replyFullText: null,
      replyStreaming: false,
      feishuDraft,
      pendingAction,
      isNew: true,
    });
  }

  return chronological.reverse();
}

export function buildFeishuDirectSendInstruction(input: {
  readonly sourceLabel: string;
  readonly draftText: string;
  readonly targetLabel?: string | null;
}): string {
  const target = input.targetLabel?.trim() || input.sourceLabel;
  return `确认按以下微调后的文案以我的身份发送飞书回复（对象：${target}）：\n\n${input.draftText.trim()}`;
}

export function buildPendingDecisionInstruction(input: {
  readonly actionLabel: string;
  readonly sourceLabel: string;
  readonly summary: string;
}): string {
  return `已确认拍板「${input.actionLabel}」（来源：${input.sourceLabel}）：${input.summary}。请按此前预检方案直接推进执行。`;
}
