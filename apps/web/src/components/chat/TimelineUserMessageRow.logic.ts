import { type ChatFileAttachment, type ChatImageAttachment } from "../../types";
import type { ComposerContextRecord, KnownComposerContextRecord } from "@t3tools/contracts";
import {
  type ComposerContextReferenceOccurrence,
  isInsideMarkdownCode,
} from "@t3tools/shared/composerContextReferences";
import { GUAGUA_CARD_CONTEXT_KIND } from "./guaguaCardQuote";
import { mSource, msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { asKnownContextRecord } from "~/lib/composerContextRecords";

export function userMessageFileLabel(
  file: Pick<ChatFileAttachment, "name" | "source">,
  resolve: MessageResolver = mSource,
) {
  return file.source?._tag === "pasted-text" ? resolve(msg("Pasted text")) : file.name;
}

const LONE_IMAGE_MAX_HEIGHT_PX = 192;
const PORTRAIT_IMAGE_MAX_HEIGHT_PX = 320;
/** The narrowest crop of a long screenshot: about a phone's own 9:16. */
const LONG_IMAGE_ASPECT = 9 / 16;
/** Phone screenshots run to about 9:21. Past this ratio the page scrolled, so the top stands in. */
const LONG_IMAGE_MIN_RATIO = 2.6;
/** Keeps a sliver of an image tappable; past it the whole image still shows, letterboxed. */
export const LONE_IMAGE_MIN_SIDE_PX = 24;

/**
 * A lone image's frame in a wide column: its own shape, at most 192px tall and never upscaled.
 * With `tallPortraits`, an upright image gets 320px, and one too long to read at that height
 * shows its top instead.
 */
export function loneImageFrameSize(
  natural: { width: number; height: number },
  tallPortraits = false,
) {
  if (tallPortraits && natural.height > natural.width) {
    const height = Math.min(natural.height, PORTRAIT_IMAGE_MAX_HEIGHT_PX);
    const cropped =
      natural.height > PORTRAIT_IMAGE_MAX_HEIGHT_PX &&
      natural.height / natural.width > LONG_IMAGE_MIN_RATIO;
    const width = cropped
      ? Math.min(natural.width, height * LONG_IMAGE_ASPECT)
      : (height * natural.width) / natural.height;
    return {
      width: Math.max(width, Math.min(LONE_IMAGE_MIN_SIDE_PX, natural.width)),
      height,
      cropped,
    };
  }
  const height = Math.min(natural.height, LONE_IMAGE_MAX_HEIGHT_PX);
  const width = Math.max(
    (height * natural.width) / natural.height,
    Math.min(LONE_IMAGE_MIN_SIDE_PX, natural.width),
  );
  return { width, height, cropped: false };
}

/** An annotation owns only the screenshot its record names; messages from before structured context matched by file name. */
export function resolvePreviewAnnotationImage(input: {
  record: Extract<KnownComposerContextRecord, { kind: "preview-annotation" }>;
  recordsById: ReadonlyMap<string, ComposerContextRecord>;
  userImages: ReadonlyArray<ChatImageAttachment>;
  legacy: boolean;
}): ChatImageAttachment | null {
  if (input.record.screenshotContextId) {
    const screenshotRecord = asKnownContextRecord(
      input.recordsById.get(input.record.screenshotContextId),
    );
    return screenshotRecord?.kind === "image"
      ? (input.userImages.find((image) => image.id === screenshotRecord.attachmentId) ?? null)
      : null;
  }
  if (!input.legacy) return null;
  return (
    input.userImages.find(
      (image) => image.name === `preview-annotation-${input.record.annotationId}.png`,
    ) ?? null
  );
}

// Move only display references. The message and its copy/edit sources stay intact.
export function splitGuaguaCardQuotes(
  source: string,
  references: readonly ComposerContextReferenceOccurrence[],
) {
  const cards: ComposerContextReferenceOccurrence[] = [];
  let text = "";
  let cursor = 0;
  for (const ref of references) {
    if (ref.kind !== GUAGUA_CARD_CONTEXT_KIND || isInsideMarkdownCode(source, ref.start)) continue;
    cards.push(ref);
    text += source.slice(cursor, ref.start);
    cursor = ref.end;
    // Drop the separator inserted by withGuaguaCardReference, preserving user indentation.
    if (source[cursor] === " " && (!text || text.endsWith(" "))) cursor++;
  }
  return { text: text + source.slice(cursor), cards };
}
