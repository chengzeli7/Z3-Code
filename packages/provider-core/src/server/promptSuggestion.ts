import { isDelegatedAppThread } from "@t3tools/contracts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { causeErrorTag } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";

import type { ProviderAdapterTurnInput } from "./ProviderAdapter.ts";

export const USER_REPLY_RULE =
  "Write only the human user's next short instruction or reply to the AI assistant. Never speak as the assistant or report delivery (文档整理好了, 已为你完成, 这是链接, 请查阅). Never output internal tool commands or machine status fields. Never invent URLs, Markdown links, or placeholder links.";

export function isInternalPromptMessage(text: string): boolean {
  return /^\s*\[(?:台账提醒\]|系统自动触发|T3 Code: the agent in T3 thread)/i.test(text);
}

export function isInternalPromptSuggestion(text: string): boolean {
  const candidate = text
    .trim()
    .replace(/^`+|`+$/g, "")
    .trim();
  return (
    isInternalPromptMessage(candidate) ||
    /^(?:\$\s*)?(?:python(?:3(?:\.\d+)?)?\s+)?(?:\S*\/)?(?:ze-todo|mem\.py|handoff_registry(?:\.py)?)(?:\s|$)/i.test(
      candidate,
    ) ||
    /^(?:T\d+\s+)?status\s*[:=：]\s*[a-z][\w-]*[.。]?$/i.test(candidate)
  );
}

function suggestionUrls(text: string): string[] {
  return (text.match(/https?:\/\/[^\s<>"'`，。！？；、（）【】]*/gi) ?? []).map((url) =>
    url.replace(/[)\]},;!]+$/u, ""),
  );
}

export function isUnsafePromptSuggestion(text: string, context: string): boolean {
  if (
    isInternalPromptSuggestion(text) ||
    /(?:文档|方案|报告)(?:已经|已)?(?:整理|写|准备)好了|已(?:经)?为[你您]|请查阅|已完成并|这是(?:文档|方案)?链接|\b(?:here(?:'s| is) the link|I(?:'ve| have) completed)\b/iu.test(
      text,
    ) ||
    /\]\(\s*(?:\.{3}|…)/u.test(text)
  )
    return true;

  const urls = suggestionUrls(text);
  if (urls.length === 0) return false;
  const known = new Set(suggestionUrls(context));
  return urls.some((url) => /\.{3}|…|:\/\/$/u.test(url) || !known.has(url));
}

/** Instruction for providers that predict the next prompt by sampling a throwaway turn. */
export const PROMPT_SUGGESTION_INSTRUCTION =
  USER_REPLY_RULE +
  " Predict the human user's next message in their own words, under 20 words. Never mimic automatic notifications. If there's no clear follow-up, reply with nothing. Output only the message. Do not use tools.";

const ATTACHMENT_PLACEHOLDER_OPENING = ATTACHMENT_ONLY_BOOTSTRAP_PROMPT.slice(
  0,
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT.indexOf("."),
).toLowerCase();

// Suggestions insert only text. A model can echo the placeholder from any earlier upload,
// sometimes cut short, so match its opening rather than the whole string.
export function repeatsAttachmentPrompt(
  turn: Pick<ProviderAdapterTurnInput, "message" | "inlineContextLength">,
  suggestion: string,
): boolean {
  const unprefixed = suggestion.replace(/^Ultrathink:\s*/i, "").toLowerCase();
  if (unprefixed.startsWith(ATTACHMENT_PLACEHOLDER_OPENING)) return true;
  return (
    turn.message.attachments.length > 0 &&
    turn.message.text.slice(turn.inlineContextLength).trim().toLowerCase() ===
      suggestion.toLowerCase()
  );
}

/** The trimmed suggestion to offer after `turn`, or null when it is not worth offering. */
export function offerablePromptSuggestion(
  turn: Pick<ProviderAdapterTurnInput, "message" | "inlineContextLength"> & {
    readonly appThread: Parameters<typeof isDelegatedAppThread>[0];
  },
  suggestion: string,
): string | null {
  const text = suggestion.trim();
  // Delegated threads have no one typing. Delegated completion wakes and PR watch updates
  // arrive as user input, so a prediction can imitate one even after a human turn.
  // Models asked to "reply with nothing" sometimes send a lone dash or ellipsis instead.
  if (
    !/[\p{L}\p{N}]/u.test(text) ||
    isDelegatedAppThread(turn.appThread) ||
    turn.message.createdBy !== "user" ||
    turn.message.scheduledTaskId !== undefined ||
    turn.message.senderThreadId !== undefined ||
    isInternalPromptMessage(turn.message.text.slice(turn.inlineContextLength)) ||
    text.startsWith("Delegated task") ||
    /^Update on pull request #\d+(?: \(|[,:])/i.test(text) ||
    isUnsafePromptSuggestion(text, turn.message.text) ||
    repeatsAttachmentPrompt(turn, text)
  ) {
    return null;
  }
  return text;
}

/**
 * Runs at most one prediction per thread in `scope`. A newer turn's prediction interrupts the
 * one it supersedes, so a slow older result never replaces the newer suggestion.
 */
export const makeLatestPromptSampler = (scope: Scope.Scope, failureLog: string) => {
  const running = new Map<string, Fiber.Fiber<void>>();
  return Effect.fnUntraced(function* <E>(threadId: string, sample: Effect.Effect<void, E>) {
    const previous = running.get(threadId);
    if (previous !== undefined) yield* Fiber.interrupt(previous).pipe(Effect.forkDetach);
    const fiber: Fiber.Fiber<void> = yield* sample.pipe(
      // Provider errors can carry response text, so only the tag is logged.
      Effect.catchCause((cause) => Effect.logDebug(failureLog, { error: causeErrorTag(cause) })),
      Effect.ensuring(
        Effect.sync(() => {
          if (running.get(threadId) === fiber) running.delete(threadId);
        }),
      ),
      // Adapters start predictions while settling a turn, often inside uninterruptible regions.
      Effect.interruptible,
      Effect.forkIn(scope),
    );
    running.set(threadId, fiber);
  });
};
