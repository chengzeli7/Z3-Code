import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isLongThreadHandoffAutoOfferSuppressedForProject,
  type LongThreadHandoffProject,
} from "@t3tools/client-runtime/state/long-thread-handoff";
import {
  isBackgroundInboundMessage,
  resolveUserMessagePresentation,
} from "@t3tools/client-runtime/user-message";
import type {
  EnvironmentId,
  MessageId,
  OrchestrationV2LinkedSender,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import type { BackgroundRelayHandledEntry } from "../../backgroundRelayStore";
import type { TimelineEntry } from "../../session-logic";

export type BackgroundRelayTab = "action" | "feishu" | "subthread";
export type BackgroundRelayFilter = "all" | BackgroundRelayTab;
export type BackgroundRelayTagKind = "feishu" | "action" | "subthread" | "radar";

/**
 * Restricts background relay hiding and the right-gutter activity rail strictly to the primary
 * manager thread inside the Ze Dot project so normal coding projects never hide agent dispatches.
 */
export function isBackgroundRelayEnabledForThread(input: {
  readonly embedded: boolean;
  readonly isServerThread: boolean;
  readonly isSubagentConversation: boolean;
  readonly project: LongThreadHandoffProject | null | undefined;
  readonly thread:
    | {
        readonly title?: string | null | undefined;
        readonly pinnedAt?: string | null | undefined;
      }
    | null
    | undefined;
}): boolean {
  if (input.embedded || !input.isServerThread || input.isSubagentConversation) return false;
  if (!isLongThreadHandoffAutoOfferSuppressedForProject(input.project)) return false;
  if (input.thread == null) return false;
  if (input.thread.pinnedAt != null) return true;
  return input.thread.title?.includes("总管") === true;
}

export type BackgroundRelayArchiveReason =
  | "system-handoff"
  | "human-replied"
  | "sender-settled"
  | "feishu-sent"
  | "action-sent"
  | "dismissed"
  | "cleared-read";

export interface FeishuDraftSuggestion {
  readonly targetLabel: string | null;
  readonly steady: string;
  readonly short: string | null;
}

export type PendingActionKind = "resolve-conflict" | "merge" | "release" | "approve";

export interface PendingDecisionAction {
  readonly kind: PendingActionKind;
}

export interface BackgroundRelayStackedUpdate {
  readonly id: MessageId;
  readonly createdAt: string;
  readonly summary: string;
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
  readonly tab: BackgroundRelayTab;
  readonly summary: string;
  readonly fullText: string;
  readonly replySummary: string | null;
  readonly replyFullText: string | null;
  readonly replyStreaming: boolean;
  readonly feishuDraft: FeishuDraftSuggestion | null;
  readonly pendingAction: PendingDecisionAction | null;
  readonly stackedHistory: ReadonlyArray<BackgroundRelayStackedUpdate>;
  readonly isNew: boolean;
}

export interface BackgroundRelayArchivedItem {
  readonly id: MessageId;
  readonly createdAt: string;
  readonly attribution: "agent" | "t3code";
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  readonly inferredTitle: string | null;
  readonly tagKind: BackgroundRelayTagKind;
  readonly tab: BackgroundRelayTab;
  readonly summary: string;
  readonly reason: BackgroundRelayArchiveReason;
  readonly restorable: boolean;
}

export interface BackgroundRelayFeedCounts {
  readonly all: number;
  readonly action: number;
  readonly feishu: number;
  readonly subthread: number;
}

export interface BackgroundRelayFeedResult {
  readonly activeItems: ReadonlyArray<BackgroundRelayFeedItem>;
  readonly archivedItems: ReadonlyArray<BackgroundRelayArchivedItem>;
  readonly counts: BackgroundRelayFeedCounts;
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

function getMeaningfulLines(text: string): ReadonlyArray<string> {
  return text
    .split(/\r?\n/)
    .map(cleanLine)
    .filter((line) => line.length > 0 && !line.startsWith("[T3 Code:"));
}

function extractSummary(text: string): string {
  const lines = getMeaningfulLines(text);
  if (lines.length === 0) return "";
  const first = lines[0]!;
  if (first.length >= 28 || lines.length === 1) return first;
  return `${first}: ${lines[1]!}`;
}

const DRAFT_HINT_PREFIX_PATTERN =
  /^(?:草稿|参考草稿|建议回复|回复文案)(?:\s*[（(][^）)]*[）)])?\s*[:：]\s*/;

function stripOuterMatchedQuotes(value: string): string {
  let current = value.trim();
  while (current.length >= 2) {
    const first = current[0];
    const last = current[current.length - 1];
    const isMatchedPair =
      (first === "「" && last === "」") ||
      (first === "“" && last === "”") ||
      (first === '"' && last === '"');
    if (!isMatchedPair) break;
    current = current.slice(1, -1).trim();
  }
  return current;
}

function sanitizeDraftText(raw: string): string {
  const withoutLead = stripOuterMatchedQuotes(raw.replace(/^[\s:：\-—]+/, "").trim());
  const withoutPrefix = withoutLead.replace(DRAFT_HINT_PREFIX_PATTERN, "").trim();
  return stripOuterMatchedQuotes(withoutPrefix);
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
    const remainder = sanitizeDraftText(stripped.slice(match[0].length));
    if (remainder.length > 0) {
      return remainder;
    }
    for (let nextIndex = index + 1; nextIndex < Math.min(lines.length, index + 4); nextIndex += 1) {
      const candidate = lines[nextIndex]!.replace(/^>\s?/, "").trim();
      if (candidate.length === 0) continue;
      if (/^(?:稳妥版|简短版|备用版|回复目标|飞书|待拍板|说明)/.test(cleanLine(candidate))) {
        break;
      }
      const cleanedCandidate = sanitizeDraftText(candidate);
      if (cleanedCandidate.length > 0) {
        return cleanedCandidate;
      }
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

const SYSTEM_HANDOFF_PATTERN =
  /\[系统内部\s*[·•\-—]|白天无感原地换脑交接|\[上一班总管主线|你已接棒上一班主线|换班交接消息|无感原地换脑|原地换脑交接/;

export function isSystemInternalHandoffText(text: string): boolean {
  return SYSTEM_HANDOFF_PATTERN.test(text);
}

const PR_NUMBER_PATTERN = /\bPR\s*#(\d+)\b/i;
const RADAR_SYNC_HEADER_PATTERN =
  /^(?:【\s*)?(?:飞书)?雷达(?:同步|提醒|消息|监控|巡检)(?:\s*】)?(?:\s*[:：·•\-—]|\s|$)/;
const FEISHU_CHANNEL_ID_PATTERN = /applink\.feishu\.cn|\bopenChatId\b|\bopen_chat_id\b/i;
const EXPLICIT_FEISHU_INBOUND_PATTERN =
  /发来飞书私聊|新同事私聊|收到[^\n]{0,12}飞书(?:私聊|群聊|消息)|飞书\s*@\s*(?:我|你)|(?:飞书私聊|飞书群聊)(?:提醒|通知|消息|来信|\s*[:：])|【\s*飞书(?:私聊|群聊|消息|提醒)?\s*】|(?:回复目标|私聊对象|目标群)\s*[:：]/;
const RADAR_FEISHU_HEADER_PATTERN = /飞书私聊|飞书群聊|飞书雷达/;
const PR_REVIEW_NOTIFICATION_PATTERN =
  /复审|审查|评审|审核|\breview\b|Android Master|\bCI\b|构建|单测|检查|合并|合入|冲突|评论|\bcomment\b/i;

function isPrReviewNotification(text: string): boolean {
  return PR_NUMBER_PATTERN.test(text) && PR_REVIEW_NOTIFICATION_PATTERN.test(text);
}

function isFeishuChannelRadarAlert(input: {
  readonly fullText: string;
  readonly headLines: ReadonlyArray<string>;
  readonly hasThreadSender: boolean;
  readonly isRadarSync: boolean;
}): boolean {
  // PR review / CI notifications arriving via a Feishu group belong with PR/subthread updates.
  if (isPrReviewNotification(input.fullText)) return false;
  if (FEISHU_CHANNEL_ID_PATTERN.test(input.fullText)) return true;
  const headText = input.headLines.join("\n");
  if (EXPLICIT_FEISHU_INBOUND_PATTERN.test(headText)) return true;
  if ((!input.hasThreadSender || input.isRadarSync) && RADAR_FEISHU_HEADER_PATTERN.test(headText)) {
    return true;
  }
  return false;
}

const PENDING_DECISION_PATTERN =
  /待拍板|拍板合并|拍板决定|请[^\n，。]{0,4}拍板|等你拍板|等待[^\n，。]{0,4}人工确认|人工确认合并|是否授权|确认后执行|授权解冲突|请确认是否|是否合并|是否合入|决定是否合入|需你确认|需要你确认|待确认/;
const EXPLICIT_MERGE_DECISION_PATTERN =
  /拍板合并|人工确认合并|确认合并|是否合并|是否合入|决定是否合入|批准合并|批准合入/;
const EXPLICIT_CONFLICT_DECISION_PATTERN =
  /授权解冲突|待拍板[^\n，。]{0,8}冲突|是否授权[^\n，。]{0,6}解冲突|冲突[^\n，。]{0,16}(?:待拍板|是否授权|请[^\n，。]{0,4}拍板)/;

function detectPendingAction(text: string): PendingDecisionAction | null {
  if (!PENDING_DECISION_PATTERN.test(text)) return null;
  if (EXPLICIT_MERGE_DECISION_PATTERN.test(text)) return { kind: "merge" };
  if (EXPLICIT_CONFLICT_DECISION_PATTERN.test(text)) return { kind: "resolve-conflict" };
  if (/合并|合入|\bmerge\b/i.test(text)) return { kind: "merge" };
  if (/解冲突|冲突/.test(text)) return { kind: "resolve-conflict" };
  if (/发布|部署|上线/.test(text)) return { kind: "release" };
  return { kind: "approve" };
}

const FEISHU_SENDER_DM_PATTERN =
  /^([^\s，。:：（）()「」『』]{2,12}?)(?:刚刚(?:[（(][^）)]*[）)])?|刚才|给你)?\s*(?:在\s*)?(?:发来|发起|发了)?\s*飞书(?:私聊|群聊)/;
const FEISHU_SHORT_TARGET_PATTERN =
  /^([^\s，。:：（）()「」『』]{2,12}?)(?:私聊|群聊)(?:追问|询问|消息|提醒|发来|问|\s|[·•:：]|$)/;
const FEISHU_QUOTED_GROUP_PATTERN = /飞书[「『]([^」』]{2,24})[」』]/;
const FEISHU_LABELED_TARGET_PATTERN =
  /(?:飞书私聊|飞书群聊|新同事私聊)(?:提醒|通知|消息)?\s*[:：]\s*([^\s，。:：@]{2,16})/;

function extractFeishuTarget(
  headLines: ReadonlyArray<string>,
  feishuDraft: FeishuDraftSuggestion | null,
): string | null {
  const explicitTarget = feishuDraft?.targetLabel?.trim();
  if (explicitTarget) return explicitTarget;
  for (const line of headLines) {
    const normalized = line.replace(RADAR_SYNC_HEADER_PATTERN, "").trim();
    if (!normalized) continue;
    const dmMatch = FEISHU_SENDER_DM_PATTERN.exec(normalized);
    if (dmMatch?.[1]) return dmMatch[1].trim();
    const shortTargetMatch = FEISHU_SHORT_TARGET_PATTERN.exec(normalized);
    if (shortTargetMatch?.[1]) return shortTargetMatch[1].trim();
    const quotedGroupMatch = FEISHU_QUOTED_GROUP_PATTERN.exec(normalized);
    if (quotedGroupMatch?.[1]) return quotedGroupMatch[1].trim();
    const labeledTargetMatch = FEISHU_LABELED_TARGET_PATTERN.exec(normalized);
    if (labeledTargetMatch?.[1]) return labeledTargetMatch[1].trim();
  }
  return null;
}

function inferSourceTitle(
  headLines: ReadonlyArray<string>,
  isFeishuMessage: boolean,
  feishuTarget: string | null,
): string | null {
  if (isFeishuMessage && feishuTarget !== null) return feishuTarget;
  const firstLine = headLines[0];
  if (!firstLine) return null;
  const prMatch = /(PR\s*#\d+(?:\s*[·•-]\s*[^\s，。,；;]{2,20})?)/i.exec(firstLine);
  if (prMatch?.[1]) return prMatch[1].trim();
  if (isFeishuMessage) {
    const feishuMatch = /([^\s，。:：]{2,14}(?:私聊|群聊|飞书))/.exec(firstLine);
    if (feishuMatch?.[1]) return feishuMatch[1].trim();
  }
  if (isSystemInternalHandoffText(firstLine)) {
    return firstLine.replace(/^\[|\]$/g, "").slice(0, 32);
  }
  return null;
}

function computeSourceGroupKey(input: {
  readonly tab: BackgroundRelayTab;
  readonly isRadarSync: boolean;
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  readonly inferredTitle: string | null;
  readonly fullText: string;
  readonly feishuTarget: string | null;
}): string | null {
  if (input.tab === "feishu") {
    const target = input.feishuTarget?.trim() || input.inferredTitle?.trim();
    return target ? `feishu:${target.toLowerCase()}` : null;
  }
  if (input.isRadarSync) {
    const prMatch =
      PR_NUMBER_PATTERN.exec(input.inferredTitle ?? "") ?? PR_NUMBER_PATTERN.exec(input.fullText);
    return prMatch?.[1] ? `pr:${prMatch[1]}` : null;
  }
  if (input.linkedSender !== undefined) {
    return `linked:${input.linkedSender.environmentId}:${input.linkedSender.threadId}`;
  }
  if (input.senderThreadId !== undefined) {
    return `thread:${input.senderThreadId}`;
  }
  const prMatch =
    PR_NUMBER_PATTERN.exec(input.inferredTitle ?? "") ?? PR_NUMBER_PATTERN.exec(input.fullText);
  if (prMatch?.[1]) {
    return `pr:${prMatch[1]}`;
  }
  return null;
}

interface ParsedRelayFields {
  readonly fullText: string;
  readonly summary: string;
  readonly replyTextKey: string | null;
  readonly replyStreaming: boolean;
  readonly replyFullText: string | null;
  readonly replySummary: string | null;
  readonly isSystemHandoff: boolean;
  readonly feishuDraft: FeishuDraftSuggestion | null;
  readonly pendingAction: PendingDecisionAction | null;
  readonly tagKind: BackgroundRelayTagKind;
  readonly tab: BackgroundRelayTab;
  readonly inferredTitle: string | null;
  readonly sourceGroupKey: string | null;
}

/**
 * WeakMap cache keyed by immutable timeline message objects so streaming chunks on the main
 * conversation never re-run regex parsing across unchanged historical background relay items.
 */
const parsedMessageCache = new WeakMap<object, ParsedRelayFields>();

function parseRelayFields(input: {
  readonly cacheKey: object | null;
  readonly rawText: string;
  readonly replyText: string | null;
  readonly replyStreaming: boolean;
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
}): ParsedRelayFields {
  if (input.cacheKey !== null) {
    const cached = parsedMessageCache.get(input.cacheKey);
    if (
      cached !== undefined &&
      cached.replyTextKey === input.replyText &&
      cached.replyStreaming === input.replyStreaming
    ) {
      return cached;
    }
  }

  const fullText = normalizePlainText(input.rawText);
  const headLines = getMeaningfulLines(fullText).slice(0, 2);
  const replyFullTextRaw = input.replyText !== null ? normalizePlainText(input.replyText) : null;
  const replyFullText =
    replyFullTextRaw !== null && replyFullTextRaw.length > 0 ? replyFullTextRaw : null;
  const replySummary = replyFullText !== null ? extractSummary(replyFullText) : null;
  const isSystemHandoff = isSystemInternalHandoffText(fullText);
  const hasThreadSender = input.senderThreadId !== undefined || input.linkedSender !== undefined;
  const isRadarSync = headLines.some((line) => RADAR_SYNC_HEADER_PATTERN.test(line));

  let feishuDraft: FeishuDraftSuggestion | null = null;
  let pendingAction: PendingDecisionAction | null = null;
  let isFeishuMessage = false;

  if (!isSystemHandoff) {
    const combinedForDetection = [fullText, replyFullText ?? ""].filter(Boolean).join("\n");
    feishuDraft = parseFeishuDraftSuggestion(combinedForDetection);
    isFeishuMessage =
      feishuDraft !== null ||
      isFeishuChannelRadarAlert({ fullText, headLines, hasThreadSender, isRadarSync });
    pendingAction = isFeishuMessage ? null : detectPendingAction(combinedForDetection);
  }

  const feishuTarget = isFeishuMessage ? extractFeishuTarget(headLines, feishuDraft) : null;
  const tab: BackgroundRelayTab = isFeishuMessage
    ? "feishu"
    : pendingAction !== null
      ? "action"
      : "subthread";
  const tagKind: BackgroundRelayTagKind = isFeishuMessage
    ? "feishu"
    : pendingAction !== null
      ? "action"
      : !hasThreadSender || isRadarSync
        ? "radar"
        : "subthread";
  const inferredTitle = inferSourceTitle(headLines, isFeishuMessage, feishuTarget);
  const sourceGroupKey = isSystemHandoff
    ? null
    : computeSourceGroupKey({
        tab,
        isRadarSync,
        senderThreadId: input.senderThreadId,
        linkedSender: input.linkedSender,
        inferredTitle,
        fullText,
        feishuTarget,
      });

  const parsed: ParsedRelayFields = {
    fullText,
    summary: extractSummary(fullText),
    replyTextKey: input.replyText,
    replyStreaming: input.replyStreaming,
    replyFullText,
    replySummary,
    isSystemHandoff,
    feishuDraft,
    pendingAction,
    tagKind,
    tab,
    inferredTitle,
    sourceGroupKey,
  };

  if (input.cacheKey !== null) {
    parsedMessageCache.set(input.cacheKey, parsed);
  }
  return parsed;
}

export interface QueuedBackgroundRelaySource {
  readonly messageId: MessageId;
  readonly runId: RunId;
  readonly createdAt: string;
  readonly text: string;
  readonly attribution: "agent" | "t3code";
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
}

interface IntermediateRelayItem {
  readonly id: MessageId;
  readonly runId: RunId | null;
  readonly createdAt: string;
  readonly queued: boolean;
  readonly attribution: "agent" | "t3code";
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  readonly timelineIndex: number;
  readonly parsed: ParsedRelayFields;
  readonly isNew: boolean;
}

function senderKeyOf(
  environmentId: EnvironmentId | undefined,
  item: {
    readonly senderThreadId?: ThreadId | undefined;
    readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  },
): string | null {
  if (item.linkedSender !== undefined) {
    return scopedThreadKey(
      scopeThreadRef(item.linkedSender.environmentId, item.linkedSender.threadId),
    );
  }
  if (environmentId !== undefined && item.senderThreadId !== undefined) {
    return scopedThreadKey(scopeThreadRef(environmentId, item.senderThreadId));
  }
  return null;
}

/**
 * Derives active (grouped & deduplicated) and archived background relay items from the thread's
 * timeline entries, queued background runs, persisted manual handle records, and settled sender states.
 */
export function deriveBackgroundRelayFeed(input: {
  readonly environmentId?: EnvironmentId;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly queuedBackground?: ReadonlyArray<QueuedBackgroundRelaySource>;
  readonly newArrivalIds: ReadonlySet<MessageId>;
  readonly handledEntries?: ReadonlyArray<BackgroundRelayHandledEntry>;
  readonly settledSenderKeys?: ReadonlySet<string>;
}): BackgroundRelayFeedResult {
  const handledById = new Map<MessageId, BackgroundRelayArchiveReason>();
  for (const entry of input.handledEntries ?? []) {
    handledById.set(entry.id, entry.reason);
  }

  // Pair each background trigger only with assistant replies that arrive before a later human
  // steer takes over the same run.
  const replyByTriggerId = new Map<
    MessageId,
    { readonly text: string; readonly streaming: boolean }
  >();
  const activeBgTriggerByRunId = new Map<RunId, MessageId>();
  let activeUnrunBgTriggerId: MessageId | null = null;
  let lastHumanMessageIndex = -1;

  for (let index = 0; index < input.timelineEntries.length; index += 1) {
    const entry = input.timelineEntries[index]!;
    if (entry.kind !== "message") continue;
    if (entry.message.role === "user") {
      if (isBackgroundInboundMessage(entry.message)) {
        if (entry.message.runId !== null) {
          activeBgTriggerByRunId.set(entry.message.runId, entry.message.id);
          activeUnrunBgTriggerId = null;
        } else {
          activeUnrunBgTriggerId = entry.message.id;
        }
      } else {
        lastHumanMessageIndex = index;
        activeUnrunBgTriggerId = null;
        if (entry.message.runId !== null) {
          activeBgTriggerByRunId.delete(entry.message.runId);
        }
      }
      continue;
    }
    if (entry.message.role === "assistant") {
      const triggerId =
        entry.message.runId !== null
          ? activeBgTriggerByRunId.get(entry.message.runId)
          : activeUnrunBgTriggerId;
      if (triggerId !== undefined && triggerId !== null) {
        replyByTriggerId.set(triggerId, {
          text: entry.message.text,
          streaming: entry.message.streaming,
        });
      }
    }
  }

  const seenIds = new Set<MessageId>();
  const chronological: IntermediateRelayItem[] = [];

  for (let index = 0; index < input.timelineEntries.length; index += 1) {
    const entry = input.timelineEntries[index]!;
    if (entry.kind !== "message" || entry.message.role !== "user") continue;
    if (!isBackgroundInboundMessage(entry.message)) continue;
    if (seenIds.has(entry.message.id)) continue;
    seenIds.add(entry.message.id);

    const presentation = resolveUserMessagePresentation(entry.message);
    const attribution = presentation.attribution === "t3code" ? "t3code" : "agent";
    const reply = replyByTriggerId.get(entry.message.id);

    const parsed = parseRelayFields({
      cacheKey: entry.message,
      rawText: presentation.text,
      replyText: reply ? reply.text : null,
      replyStreaming: reply?.streaming === true,
      senderThreadId: entry.message.senderThreadId,
      linkedSender: entry.message.linkedSender,
    });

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
      timelineIndex: index,
      parsed,
      isNew: input.newArrivalIds.has(entry.message.id),
    });
  }

  const queuedBaseIndex = input.timelineEntries.length;
  for (let offset = 0; offset < (input.queuedBackground ?? []).length; offset += 1) {
    const queued = input.queuedBackground![offset]!;
    if (seenIds.has(queued.messageId)) continue;
    seenIds.add(queued.messageId);
    const parsed = parseRelayFields({
      cacheKey: queued,
      rawText: queued.text,
      replyText: null,
      replyStreaming: false,
      senderThreadId: queued.senderThreadId,
      linkedSender: queued.linkedSender,
    });
    chronological.push({
      id: queued.messageId,
      runId: queued.runId,
      createdAt: queued.createdAt,
      queued: true,
      attribution: queued.attribution,
      ...(queued.senderThreadId !== undefined ? { senderThreadId: queued.senderThreadId } : {}),
      ...(queued.linkedSender !== undefined ? { linkedSender: queued.linkedSender } : {}),
      timelineIndex: queuedBaseIndex + offset,
      parsed,
      isNew: true,
    });
  }

  // Stage 1: Filter system internal handoff messages directly into auto-archive.
  const archivedItems: BackgroundRelayArchivedItem[] = [];
  const candidatesNewestFirst: IntermediateRelayItem[] = [];
  for (let index = chronological.length - 1; index >= 0; index -= 1) {
    const item = chronological[index]!;
    if (item.parsed.isSystemHandoff) {
      archivedItems.push({
        id: item.id,
        createdAt: item.createdAt,
        attribution: item.attribution,
        ...(item.senderThreadId !== undefined ? { senderThreadId: item.senderThreadId } : {}),
        ...(item.linkedSender !== undefined ? { linkedSender: item.linkedSender } : {}),
        inferredTitle: item.parsed.inferredTitle,
        tagKind: item.parsed.tagKind,
        tab: item.parsed.tab,
        summary: item.parsed.summary,
        reason: "system-handoff",
        restorable: false,
      });
      continue;
    }
    candidatesNewestFirst.push(item);
  }

  // Stage 2: Collapse older same-source progress updates under the newest item for each source.
  const groupedHeadByKey = new Map<
    string,
    {
      readonly head: IntermediateRelayItem;
      readonly stackedHistory: BackgroundRelayStackedUpdate[];
    }
  >();
  const collapsedHeads: Array<{
    readonly head: IntermediateRelayItem;
    readonly stackedHistory: BackgroundRelayStackedUpdate[];
  }> = [];

  for (const item of candidatesNewestFirst) {
    const groupKey = item.parsed.sourceGroupKey;
    if (groupKey !== null) {
      const existing = groupedHeadByKey.get(groupKey);
      if (existing !== undefined) {
        existing.stackedHistory.push({
          id: item.id,
          createdAt: item.createdAt,
          summary: item.parsed.summary,
        });
        continue;
      }
      const bucket = { head: item, stackedHistory: [] as BackgroundRelayStackedUpdate[] };
      groupedHeadByKey.set(groupKey, bucket);
      collapsedHeads.push(bucket);
      continue;
    }
    collapsedHeads.push({ head: item, stackedHistory: [] });
  }

  // Stage 3: Retire manually handled items and auto-retire superseded/settled pending decisions.
  const activeItems: BackgroundRelayFeedItem[] = [];
  let actionCount = 0;
  let feishuCount = 0;
  let subthreadCount = 0;

  for (const { head, stackedHistory } of collapsedHeads) {
    const manualReason = handledById.get(head.id);
    if (manualReason !== undefined) {
      archivedItems.push({
        id: head.id,
        createdAt: head.createdAt,
        attribution: head.attribution,
        ...(head.senderThreadId !== undefined ? { senderThreadId: head.senderThreadId } : {}),
        ...(head.linkedSender !== undefined ? { linkedSender: head.linkedSender } : {}),
        inferredTitle: head.parsed.inferredTitle,
        tagKind: head.parsed.tagKind,
        tab: head.parsed.tab,
        summary: head.parsed.summary,
        reason: manualReason,
        restorable: manualReason === "dismissed" || manualReason === "cleared-read",
      });
      continue;
    }

    if (head.parsed.tab === "action") {
      const senderKey = senderKeyOf(input.environmentId, head);
      const autoReason: BackgroundRelayArchiveReason | null =
        !head.queued && head.timelineIndex < lastHumanMessageIndex
          ? "human-replied"
          : senderKey !== null && input.settledSenderKeys?.has(senderKey) === true
            ? "sender-settled"
            : null;
      if (autoReason !== null) {
        archivedItems.push({
          id: head.id,
          createdAt: head.createdAt,
          attribution: head.attribution,
          ...(head.senderThreadId !== undefined ? { senderThreadId: head.senderThreadId } : {}),
          ...(head.linkedSender !== undefined ? { linkedSender: head.linkedSender } : {}),
          inferredTitle: head.parsed.inferredTitle,
          tagKind: head.parsed.tagKind,
          tab: head.parsed.tab,
          summary: head.parsed.summary,
          reason: autoReason,
          restorable: false,
        });
        continue;
      }
    }

    if (head.parsed.tab === "action") actionCount += 1;
    else if (head.parsed.tab === "feishu") feishuCount += 1;
    else subthreadCount += 1;

    activeItems.push({
      id: head.id,
      runId: head.runId,
      createdAt: head.createdAt,
      queued: head.queued,
      attribution: head.attribution,
      ...(head.senderThreadId !== undefined ? { senderThreadId: head.senderThreadId } : {}),
      ...(head.linkedSender !== undefined ? { linkedSender: head.linkedSender } : {}),
      inferredTitle: head.parsed.inferredTitle,
      tagKind: head.parsed.tagKind,
      tab: head.parsed.tab,
      summary: head.parsed.summary,
      fullText: head.parsed.fullText,
      replySummary: head.parsed.replySummary,
      replyFullText: head.parsed.replyFullText,
      replyStreaming: head.parsed.replyStreaming,
      feishuDraft: head.parsed.feishuDraft,
      pendingAction: head.parsed.pendingAction,
      stackedHistory,
      isNew: head.isNew,
    });
  }

  return {
    activeItems,
    archivedItems,
    counts: {
      all: activeItems.length,
      action: actionCount,
      feishu: feishuCount,
      subthread: subthreadCount,
    },
  };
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
