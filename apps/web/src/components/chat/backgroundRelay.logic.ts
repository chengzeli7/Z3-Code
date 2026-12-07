import {
  isBackgroundInboundMessage,
  resolveUserMessagePresentation,
} from "@t3tools/client-runtime/user-message";
import type { MessageId, OrchestrationV2LinkedSender, RunId, ThreadId } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import type { TimelineEntry } from "../../session-logic";

/** Window after the user's latest human message that still counts as active hot chat. */
const HOT_CHAT_WINDOW_MS = 15 * 60 * 1000;

export interface BackgroundRelayNotification {
  readonly messageId: MessageId;
  readonly runId: RunId | null;
  readonly createdAt: string;
  readonly attribution: "agent" | "t3code";
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  readonly summary: string;
  readonly replyPreview: string | null;
  readonly replyStreaming: boolean;
}

export interface BackgroundRelayState {
  readonly threadKey: string | null;
  readonly hydrated: boolean;
  readonly seenEntryIds: ReadonlySet<string>;
  readonly unreadIds: ReadonlyArray<MessageId>;
  readonly holdScroll: boolean;
}

export interface BackgroundRelayReconcileInput {
  readonly threadKey: string | null;
  readonly hydrated: boolean;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly isFollowingEnd: boolean;
  readonly composerHasContent: boolean;
  readonly composerFocused: boolean;
}

export function createInitialBackgroundRelayState(
  threadKey: string | null,
  hydrated: boolean,
  timelineEntries: ReadonlyArray<TimelineEntry>,
): BackgroundRelayState {
  return {
    threadKey,
    hydrated,
    seenEntryIds: hydrated ? collectEntryIds(timelineEntries) : new Set(),
    unreadIds: [],
    holdScroll: false,
  };
}

function collectEntryIds(timelineEntries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  return new Set(timelineEntries.map((entry) => entry.id));
}

function parseTimestampMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function isHumanUserTimelineEntry(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "user" &&
    resolveUserMessagePresentation(entry.message).attribution === null
  );
}

function shouldHoldScrollForBackgroundArrival(input: {
  readonly hasHumanMessages: boolean;
  readonly lastPrecedingTurnWasHuman: boolean;
  readonly composerHasContent: boolean;
  readonly composerFocused: boolean;
  readonly isFollowingEnd: boolean;
  readonly latestHumanMessageAtMs: number | null;
  readonly arrivalAtMs: number | null;
}): boolean {
  if (!input.isFollowingEnd) return true;
  if (input.composerHasContent) return true;
  if (input.composerFocused && input.hasHumanMessages) return true;
  if (!input.hasHumanMessages) return false;
  if (input.lastPrecedingTurnWasHuman) return true;
  if (
    input.latestHumanMessageAtMs !== null &&
    input.arrivalAtMs !== null &&
    input.arrivalAtMs - input.latestHumanMessageAtMs <= HOT_CHAT_WINDOW_MS
  ) {
    return true;
  }
  return false;
}

/**
 * Reconciles live-arriving background inbound messages against the visit baseline.
 * Historical messages on thread load and prepended history pages never trigger unread items.
 */
export function reconcileBackgroundRelayState(
  previous: BackgroundRelayState,
  input: BackgroundRelayReconcileInput,
): BackgroundRelayState {
  if (previous.threadKey !== input.threadKey) {
    return createInitialBackgroundRelayState(
      input.threadKey,
      input.hydrated,
      input.timelineEntries,
    );
  }
  if (!input.hydrated) {
    return previous;
  }
  if (!previous.hydrated) {
    return createInitialBackgroundRelayState(input.threadKey, true, input.timelineEntries);
  }

  let hasUnseenEntry = false;
  for (const entry of input.timelineEntries) {
    if (!previous.seenEntryIds.has(entry.id)) {
      hasUnseenEntry = true;
      break;
    }
  }
  if (!hasUnseenEntry) {
    return previous;
  }

  let lastSeenIndex = -1;
  for (let index = input.timelineEntries.length - 1; index >= 0; index -= 1) {
    if (previous.seenEntryIds.has(input.timelineEntries[index]!.id)) {
      lastSeenIndex = index;
      break;
    }
  }

  const nextSeenEntryIds = new Set(previous.seenEntryIds);
  const newBackgroundArrivals: Array<{
    readonly index: number;
    readonly messageId: MessageId;
    readonly createdAt: string;
  }> = [];

  for (let index = 0; index < input.timelineEntries.length; index += 1) {
    const entry = input.timelineEntries[index]!;
    if (nextSeenEntryIds.has(entry.id)) continue;
    nextSeenEntryIds.add(entry.id);
    if (
      index > lastSeenIndex &&
      entry.kind === "message" &&
      isBackgroundInboundMessage(entry.message)
    ) {
      newBackgroundArrivals.push({
        index,
        messageId: entry.message.id,
        createdAt: entry.message.createdAt,
      });
    }
  }

  if (newBackgroundArrivals.length === 0) {
    return { ...previous, seenEntryIds: nextSeenEntryIds };
  }

  const firstArrivalIndex = newBackgroundArrivals[0]!.index;
  let hasHumanMessages = false;
  let latestHumanMessageAtMs: number | null = null;
  let lastPrecedingTurnWasHuman = false;
  for (let index = 0; index < firstArrivalIndex; index += 1) {
    const entry = input.timelineEntries[index]!;
    if (entry.kind !== "message" || entry.message.role !== "user") continue;
    if (isHumanUserTimelineEntry(entry)) {
      hasHumanMessages = true;
      lastPrecedingTurnWasHuman = true;
      const ts = parseTimestampMs(entry.message.createdAt);
      if (ts !== null && (latestHumanMessageAtMs === null || ts > latestHumanMessageAtMs)) {
        latestHumanMessageAtMs = ts;
      }
    } else if (isBackgroundInboundMessage(entry.message)) {
      lastPrecedingTurnWasHuman = false;
    }
  }

  const arrivalAtMs = parseTimestampMs(newBackgroundArrivals.at(-1)?.createdAt);
  const shouldHold = shouldHoldScrollForBackgroundArrival({
    hasHumanMessages,
    lastPrecedingTurnWasHuman,
    composerHasContent: input.composerHasContent,
    composerFocused: input.composerFocused,
    isFollowingEnd: input.isFollowingEnd,
    latestHumanMessageAtMs,
    arrivalAtMs,
  });

  if (!shouldHold && previous.unreadIds.length === 0) {
    return { ...previous, seenEntryIds: nextSeenEntryIds };
  }

  const unreadSet = new Set(previous.unreadIds);
  const nextUnreadIds = [...previous.unreadIds];
  for (const arrival of newBackgroundArrivals) {
    if (!unreadSet.has(arrival.messageId)) {
      unreadSet.add(arrival.messageId);
      nextUnreadIds.push(arrival.messageId);
    }
  }

  return {
    ...previous,
    seenEntryIds: nextSeenEntryIds,
    unreadIds: nextUnreadIds,
    holdScroll: previous.holdScroll || shouldHold,
  };
}

export function dismissBackgroundRelay(state: BackgroundRelayState): BackgroundRelayState {
  if (state.unreadIds.length === 0 && !state.holdScroll) return state;
  return { ...state, unreadIds: [], holdScroll: false };
}

export function markBackgroundRelayRead(
  state: BackgroundRelayState,
  messageId: MessageId,
): BackgroundRelayState {
  const nextUnreadIds = state.unreadIds.filter((id) => id !== messageId);
  if (nextUnreadIds.length === state.unreadIds.length && !state.holdScroll) return state;
  return {
    ...state,
    unreadIds: nextUnreadIds,
    holdScroll: false,
  };
}

export function releaseBackgroundScrollHold(state: BackgroundRelayState): BackgroundRelayState {
  if (!state.holdScroll) return state;
  return { ...state, holdScroll: false };
}

function summarizeMessageText(text: string): string {
  const plain = composerFileLinksToPlainText(
    replaceComposerContextReferences(text, (reference) => reference.label),
  );
  const firstLine =
    plain
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
  return firstLine.normalize("NFC");
}

export function deriveBackgroundRelayItems(
  unreadIds: ReadonlyArray<MessageId>,
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<BackgroundRelayNotification> {
  if (unreadIds.length === 0) return [];
  const unreadSet = new Set(unreadIds);
  const messageById = new Map<MessageId, Extract<TimelineEntry, { kind: "message" }>["message"]>();
  const latestReplyByRunId = new Map<
    RunId,
    { readonly text: string; readonly streaming: boolean }
  >();

  for (const entry of timelineEntries) {
    if (entry.kind !== "message") continue;
    if (entry.message.role === "user" && unreadSet.has(entry.message.id)) {
      messageById.set(entry.message.id, entry.message);
    } else if (entry.message.role === "assistant" && entry.message.runId !== null) {
      latestReplyByRunId.set(entry.message.runId, {
        text: entry.message.text,
        streaming: entry.message.streaming,
      });
    }
  }

  const items: BackgroundRelayNotification[] = [];
  for (const messageId of unreadIds) {
    const message = messageById.get(messageId);
    if (!message) continue;
    const presentation = resolveUserMessagePresentation(message);
    const attribution = presentation.attribution === "t3code" ? "t3code" : "agent";
    const reply = message.runId !== null ? latestReplyByRunId.get(message.runId) : undefined;
    const replySummary = reply ? summarizeMessageText(reply.text) : "";
    items.push({
      messageId: message.id,
      runId: message.runId,
      createdAt: message.createdAt,
      attribution,
      ...(message.senderThreadId !== undefined ? { senderThreadId: message.senderThreadId } : {}),
      ...(message.linkedSender !== undefined ? { linkedSender: message.linkedSender } : {}),
      summary: summarizeMessageText(presentation.text),
      replyPreview: replySummary.length > 0 ? replySummary : null,
      replyStreaming: reply?.streaming === true,
    });
  }
  return items;
}
