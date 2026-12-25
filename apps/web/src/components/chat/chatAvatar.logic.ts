import type { ProviderDriverKind } from "@t3tools/contracts";
import {
  USER_AVATAR_IMAGE_MAX_LENGTH,
  USER_AVATAR_INITIALS_MAX_LENGTH,
  type ChatAvatarShape,
  type ClientSettings,
  type UserAvatarPreset,
} from "@t3tools/contracts/settings";
import { msg } from "gt-react";

export type ChatAvatarBrand = "openai" | "claude" | "gemini";

export interface ChatAvatarDisplayConfig {
  readonly shape: ChatAvatarShape;
  readonly preset: UserAvatarPreset;
  readonly initials: string;
  readonly image: string | null;
}

interface ChatAvatarSettingsSelection extends ChatAvatarDisplayConfig {
  readonly enabled: boolean;
}

interface UserAvatarPresetMeta {
  readonly id: UserAvatarPreset;
  readonly label: string;
  readonly swatchClassName: string;
  readonly geometric?: true;
}

export const USER_AVATAR_PRESETS: ReadonlyArray<UserAvatarPresetMeta> = [
  { id: "indigo", label: msg("Indigo"), swatchClassName: "bg-[#3b5bdb]" },
  { id: "slate", label: msg("Slate"), swatchClassName: "bg-[#374151]" },
  { id: "emerald", label: msg("Emerald"), swatchClassName: "bg-[#0f766e]" },
  { id: "amber", label: msg("Amber"), swatchClassName: "bg-[#b45309]" },
  { id: "rose", label: msg("Rose"), swatchClassName: "bg-[#be123c]" },
  {
    id: "geometric",
    label: msg("Geometric"),
    swatchClassName: "bg-[#1e293b]",
    geometric: true,
  },
];

// 28px avatar + 12px gap = 40px overhang; left also clears the minimap rail (32-40px),
// and right keeps at least 12px breathing room from the viewport edge or floating details card.
export const TIMELINE_AVATAR_MIN_LEFT_GUTTER_PX = 80;
export const TIMELINE_AVATAR_MIN_RIGHT_GUTTER_PX = 52;
// The manager has no minimap rail, so its avatar only needs its own 46px overhang.
export const MANAGER_AVATAR_MIN_LEFT_GUTTER_PX = 52;
/** Shared by a manager reply and the wait before it, so the avatar holds still as one replaces the other. */
export const MANAGER_AVATAR_CLASS_NAME = "top-2 [&>span]:flex";

const AVATAR_IMAGE_SIZE_PX = 128;
const AVATAR_IMAGE_TARGET_BYTES = 15 * 1024;
const VALID_AVATAR_DATA_URL_PATTERN = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;

const CLAUDE_MODEL_PATTERN = /(?:^|[/:\s_-])(?:claude|opus|sonnet|haiku)(?:$|[\d/:\s_.-])/;
const OPENAI_MODEL_PATTERN = /(?:^|[/:\s_-])(?:gpt|codex|chatgpt|openai)(?:$|[\d/:\s_.-])/;
const OPENAI_REASONING_PATTERN = /(?:^|[/:\s_-])o[134](?:$|[-._\s/])/;
const GEMINI_MODEL_PATTERN = /(?:^|[/:\s_-])(?:gemini|antigravity)(?:$|[\d/:\s_.-])/;

export function selectChatAvatarSettings(settings: ClientSettings): ChatAvatarSettingsSelection {
  return {
    enabled: settings.chatAvatarsEnabled,
    shape: settings.chatAvatarShape,
    preset: settings.userAvatarPreset,
    initials: settings.userAvatarInitials,
    image: settings.userAvatarImage,
  };
}

export function resolveTimelineAvatarGutterVisible(
  leftGutter: number,
  rightGutter: number,
  minLeftGutter = TIMELINE_AVATAR_MIN_LEFT_GUTTER_PX,
): boolean {
  return (
    Number.isFinite(leftGutter) &&
    Number.isFinite(rightGutter) &&
    leftGutter >= minLeftGutter &&
    rightGutter >= TIMELINE_AVATAR_MIN_RIGHT_GUTTER_PX
  );
}

/**
 * Classifies an assistant turn by the underlying model brand first so Claude models
 * routed through Antigravity or OpenRouter display the Claude mark rather than the host's.
 */
export function resolveModelAvatarBrand(input: {
  readonly model?: string | null | undefined;
  readonly modelName?: string | null | undefined;
  readonly subProvider?: string | null | undefined;
  readonly driverKind?: ProviderDriverKind | null | undefined;
}): ChatAvatarBrand | null {
  const slug = (input.model ?? "").trim().toLowerCase();
  const name = (input.modelName ?? "").trim().toLowerCase();
  const sub = (input.subProvider ?? "").trim().toLowerCase();

  if (
    CLAUDE_MODEL_PATTERN.test(slug) ||
    CLAUDE_MODEL_PATTERN.test(name) ||
    slug.startsWith("anthropic/") ||
    sub.includes("anthropic") ||
    sub.includes("claude")
  ) {
    return "claude";
  }

  if (
    OPENAI_MODEL_PATTERN.test(slug) ||
    OPENAI_MODEL_PATTERN.test(name) ||
    OPENAI_REASONING_PATTERN.test(slug) ||
    OPENAI_REASONING_PATTERN.test(name) ||
    sub.includes("openai")
  ) {
    return "openai";
  }

  if (
    GEMINI_MODEL_PATTERN.test(slug) ||
    GEMINI_MODEL_PATTERN.test(name) ||
    sub.includes("google") ||
    sub.includes("gemini") ||
    sub.includes("antigravity")
  ) {
    return "gemini";
  }

  if (input.driverKind === "claudeAgent" || input.driverKind === "anthropic") {
    return "claude";
  }
  if (input.driverKind === "codex" || input.driverKind === "openai") {
    return "openai";
  }
  if (input.driverKind === "antigravity") {
    return "gemini";
  }

  return null;
}

export function normalizeAvatarInitialsInput(value: string): string {
  const graphemes = splitGraphemes(value);
  let result = "";
  for (const grapheme of graphemes.slice(0, 2)) {
    if (result.length + grapheme.length > USER_AVATAR_INITIALS_MAX_LENGTH) break;
    result += grapheme;
  }
  return result;
}

export function displayAvatarInitials(value: string): string {
  return normalizeAvatarInitialsInput(value.trim());
}

function splitGraphemes(value: string): string[] {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(segmenter.segment(value), (part) => part.segment);
  }
  return Array.from(value);
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex < 0) return 0;
  const base64 = dataUrl.slice(commaIndex + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

export function userAvatarPresetMeta(preset: UserAvatarPreset): UserAvatarPresetMeta {
  return USER_AVATAR_PRESETS.find((item) => item.id === preset) ?? USER_AVATAR_PRESETS[0]!;
}

function dataUrlToObjectUrl(dataUrl: string): string | null {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex < 0) return null;
  const header = dataUrl.slice(0, commaIndex);
  const mimeMatch = /^data:(image\/(?:webp|jpeg|png));base64$/.exec(header);
  if (!mimeMatch?.[1]) return null;
  try {
    const binary = atob(dataUrl.slice(commaIndex + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return URL.createObjectURL(new Blob([bytes], { type: mimeMatch[1] }));
  } catch {
    return null;
  }
}

let cachedUserAvatarDataUrl: string | null = null;
let cachedUserAvatarObjectUrl: string | null = null;
const staticAvatarObjectUrls = new Map<string, string>();

/**
 * Maps the current user avatar data URL to a single shared Blob ObjectURL so hundreds of
 * timeline rows share one decoded texture instead of duplicating base64 strings in the DOM.
 */
export function resolveUserAvatarImageSrc(dataUrl: string | null): string | null {
  if (dataUrl === null) {
    if (cachedUserAvatarObjectUrl !== null) {
      URL.revokeObjectURL(cachedUserAvatarObjectUrl);
      cachedUserAvatarObjectUrl = null;
      cachedUserAvatarDataUrl = null;
    }
    return null;
  }
  if (cachedUserAvatarDataUrl === dataUrl && cachedUserAvatarObjectUrl !== null) {
    return cachedUserAvatarObjectUrl;
  }
  const nextObjectUrl = dataUrlToObjectUrl(dataUrl);
  if (nextObjectUrl === null) {
    return dataUrl;
  }
  if (cachedUserAvatarObjectUrl !== null) {
    URL.revokeObjectURL(cachedUserAvatarObjectUrl);
  }
  cachedUserAvatarDataUrl = dataUrl;
  cachedUserAvatarObjectUrl = nextObjectUrl;
  return nextObjectUrl;
}

/** Caches static bundled raster data URLs (such as the Antigravity mark) as a single Blob URL. */
export function resolveStaticAvatarImageSrc(dataUrl: string): string {
  const existing = staticAvatarObjectUrls.get(dataUrl);
  if (existing !== undefined) return existing;
  const objectUrl = dataUrlToObjectUrl(dataUrl);
  if (objectUrl === null) return dataUrl;
  staticAvatarObjectUrls.set(dataUrl, objectUrl);
  return objectUrl;
}

export function __resetAvatarObjectUrlCacheForTests(): void {
  if (cachedUserAvatarObjectUrl !== null) {
    URL.revokeObjectURL(cachedUserAvatarObjectUrl);
    cachedUserAvatarObjectUrl = null;
    cachedUserAvatarDataUrl = null;
  }
  for (const url of staticAvatarObjectUrls.values()) {
    URL.revokeObjectURL(url);
  }
  staticAvatarObjectUrls.clear();
}

interface CompressedAvatarImage {
  readonly dataUrl: string;
  readonly sizeBytes: number;
  readonly format: "webp" | "jpeg" | "png";
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image"));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read file"));
    };
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.readAsDataURL(file);
  });
}

function encodeSquareCanvas(
  source: CanvasImageSource,
  width: number,
  height: number,
  mimeType: "image/webp" | "image/jpeg",
  quality: number,
  fillOpaqueBackground: boolean,
): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_IMAGE_SIZE_PX;
  canvas.height = AVATAR_IMAGE_SIZE_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (fillOpaqueBackground) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, AVATAR_IMAGE_SIZE_PX, AVATAR_IMAGE_SIZE_PX);
  }
  const minSide = Math.min(width, height);
  const sx = (width - minSide) / 2;
  const sy = (height - minSide) / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, sx, sy, minSide, minSide, 0, 0, AVATAR_IMAGE_SIZE_PX, AVATAR_IMAGE_SIZE_PX);
  return canvas.toDataURL(mimeType, quality);
}

/** Center-crops a local image to 128x128 and compresses it under 15 KB for client settings storage. */
export async function compressAvatarImageFile(file: File): Promise<CompressedAvatarImage> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Unsupported file type");
  }
  const sourceUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(sourceUrl);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (width <= 0 || height <= 0) {
    throw new Error("Invalid image dimensions");
  }

  let best: CompressedAvatarImage | null = null;
  const candidates: ReadonlyArray<readonly ["image/webp" | "image/jpeg", number, boolean]> = [
    ["image/webp", 0.82, false],
    ["image/webp", 0.7, false],
    ["image/webp", 0.56, false],
    ["image/webp", 0.42, false],
    ["image/jpeg", 0.78, true],
    ["image/jpeg", 0.64, true],
    ["image/jpeg", 0.5, true],
    ["image/jpeg", 0.38, true],
  ];

  for (const [mimeType, quality, fillOpaqueBackground] of candidates) {
    const dataUrl = encodeSquareCanvas(img, width, height, mimeType, quality, fillOpaqueBackground);
    if (!dataUrl || !VALID_AVATAR_DATA_URL_PATTERN.test(dataUrl)) continue;
    // Browsers without WebP canvas encoding silently return PNG; skip straight to JPEG fallback.
    if (mimeType === "image/webp" && !dataUrl.startsWith("data:image/webp;base64,")) continue;
    const sizeBytes = estimateDataUrlBytes(dataUrl);
    const format: CompressedAvatarImage["format"] = dataUrl.startsWith("data:image/webp;")
      ? "webp"
      : dataUrl.startsWith("data:image/jpeg;")
        ? "jpeg"
        : "png";
    const entry: CompressedAvatarImage = { dataUrl, sizeBytes, format };
    if (best === null || entry.sizeBytes < best.sizeBytes) {
      best = entry;
    }
    if (sizeBytes <= AVATAR_IMAGE_TARGET_BYTES && dataUrl.length <= USER_AVATAR_IMAGE_MAX_LENGTH) {
      return entry;
    }
  }

  if (best && best.dataUrl.length <= USER_AVATAR_IMAGE_MAX_LENGTH) {
    return best;
  }
  throw new Error("Image is too large after compression");
}
