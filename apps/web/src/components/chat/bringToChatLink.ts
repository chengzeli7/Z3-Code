import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";

import type { GuaguaBringToChatInput } from "./guaguaCardQuote";

/**
 * Query parameters an app deep link (for example `t3code-dev://threads/<env>/<thread>?bring=...`)
 * uses to hand an external item to the composer, exactly like the background rail's
 * "Bring to chat" action. The link only stages a quote card; it never sends anything.
 */
export const BRING_TO_CHAT_LINK_PARAMS = [
  "bring",
  "bringId",
  "bringCode",
  "bringTitle",
  "bringLabel",
  "bringStatus",
  "bringSummary",
] as const;

const BRING_KINDS = {
  "atoll-todo": "other",
  "atoll-alert": "alert",
} as const satisfies Record<string, NonNullable<GuaguaBringToChatInput["cardKind"]>>;

type BringKind = keyof typeof BRING_KINDS;

const BRING_RUN_ID = "atoll";
const MAX_ID_CHARS = 120;
const MAX_CODE_CHARS = 24;
const MAX_TITLE_CHARS = 200;
const MAX_FIELD_CHARS = 2_000;
const THREAD_APP_PATH = /^\/([^/]+)\/([^/]+)\/?$/;

export interface BringToChatLink {
  /** The app path with every bring parameter removed, ready for navigation. */
  readonly appPath: string;
  /** The thread key (`${environmentId}:${threadId}`) whose composer receives the card. */
  readonly threadKey: string | null;
  readonly card: GuaguaBringToChatInput | null;
}

function isBringKind(value: string): value is BringKind {
  return Object.hasOwn(BRING_KINDS, value);
}

function decodeSegment(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

/** Strips hidden characters, collapses whitespace, and bounds a link-supplied field. */
function readField(params: URLSearchParams, key: string, maxLength: number): string | undefined {
  const raw = params.get(key);
  if (raw === null) return undefined;
  const text = sanitizeLinkedPrompt(raw).text.replace(/\s+/gu, " ").trim();
  if (text.length === 0) return undefined;
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}

/**
 * Splits bring parameters off an app path produced by `promptLinkAppPath`. Paths without a
 * `bring` parameter come back unchanged; malformed bring parameters are dropped without a card.
 */
export function readBringToChatLink(appPath: string): BringToChatLink {
  let url: URL;
  try {
    url = new URL(appPath, "https://app.invalid");
  } catch {
    return { appPath, threadKey: null, card: null };
  }
  const params = url.searchParams;
  if (!params.has("bring")) return { appPath, threadKey: null, card: null };

  const rest = new URLSearchParams(params);
  for (const key of BRING_TO_CHAT_LINK_PARAMS) rest.delete(key);
  const search = rest.toString();
  const strippedPath = `${url.pathname}${search ? `?${search}` : ""}${url.hash}`;

  const thread = THREAD_APP_PATH.exec(url.pathname);
  const environmentId = thread?.[1] ? decodeSegment(thread[1]) : null;
  const threadId = thread?.[2] ? decodeSegment(thread[2]) : null;
  const kind = params.get("bring")?.trim() ?? "";
  const id = readField(params, "bringId", MAX_ID_CHARS);
  const title = readField(params, "bringTitle", MAX_TITLE_CHARS);
  if (environmentId === null || threadId === null || !isBringKind(kind) || !id || !title) {
    return { appPath: strippedPath, threadKey: null, card: null };
  }

  const code = readField(params, "bringCode", MAX_CODE_CHARS) ?? id.slice(0, MAX_CODE_CHARS);
  const targetLabel = readField(params, "bringLabel", MAX_FIELD_CHARS);
  const statusSummary = readField(params, "bringStatus", MAX_FIELD_CHARS);
  const summary = readField(params, "bringSummary", MAX_FIELD_CHARS);
  const card: GuaguaBringToChatInput = {
    code,
    cardKind: BRING_KINDS[kind],
    title,
    runId: BRING_RUN_ID,
    questionName: `${kind}:${id}`,
    ...(targetLabel !== undefined ? { targetLabel } : {}),
    ...(statusSummary !== undefined ? { statusSummary } : {}),
    ...(summary !== undefined ? { summary } : {}),
  };
  return {
    appPath: strippedPath,
    threadKey: scopedThreadKey(
      scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId)),
    ),
    card,
  };
}
