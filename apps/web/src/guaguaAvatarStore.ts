import { USER_AVATAR_IMAGE_MAX_LENGTH } from "@t3tools/contracts/settings";
import {
  isGuaguaManagerThread,
  type GuaguaManagerIdentity,
  type GuaguaProjectLike,
  type GuaguaThreadLike,
} from "@t3tools/shared/guaguaManagerThread";
import { msg, useMessages } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import altmanAvatarUrl from "./assets/guagua-avatars/altman.webp";
import arcticFoxAvatarUrl from "./assets/guagua-avatars/arctic-fox.gif";
import dachshundAvatarUrl from "./assets/guagua-avatars/dachshund.gif";
import jensenAvatarUrl from "./assets/guagua-avatars/jensen.webp";
import muskAvatarUrl from "./assets/guagua-avatars/musk.webp";
import ragdollAvatarUrl from "./assets/guagua-avatars/ragdoll.gif";
import samoyedAvatarUrl from "./assets/guagua-avatars/samoyed.gif";
import tiboAvatarUrl from "./assets/guagua-avatars/tibo.webp";
import trumpAvatarUrl from "./assets/guagua-avatars/trump.webp";
import { resolveStaticAvatarImageSrc } from "./components/chat/chatAvatar.logic";
import { m, type MessageResolver } from "./i18n/messages";
import { resolveStorage } from "./lib/storage";

export const GUAGUA_AVATAR_STORAGE_KEY = "t3code:guagua-avatar:v1";
export const GUAGUA_CUSTOM_NAME_MAX_LENGTH = 24;
export const DEFAULT_GUAGUA_DISPLAY_NAME_MSG = msg("Guagua");

const VALID_GUAGUA_AVATAR_DATA_URL_PATTERN =
  /^data:(image\/(?:webp|jpeg|png|gif));base64,([A-Za-z0-9+/=]+)$/;

export type GuaguaAvatarPreset =
  | "dachshund"
  | "arctic-fox"
  | "samoyed"
  | "ragdoll"
  | "musk"
  | "altman"
  | "jensen"
  | "trump"
  | "tibo";

export const DEFAULT_GUAGUA_AVATAR_PRESET: GuaguaAvatarPreset = "dachshund";

export interface GuaguaAvatarPresetMeta {
  readonly id: GuaguaAvatarPreset;
  readonly label: string;
  readonly src: string;
}

export const GUAGUA_AVATAR_PRESETS: ReadonlyArray<GuaguaAvatarPresetMeta> = [
  { id: "dachshund", label: msg("Black & Tan Dachshund"), src: dachshundAvatarUrl },
  { id: "arctic-fox", label: msg("Snow Arctic Fox"), src: arcticFoxAvatarUrl },
  { id: "samoyed", label: msg("White Samoyed"), src: samoyedAvatarUrl },
  { id: "ragdoll", label: msg("Ice Blue Ragdoll"), src: ragdollAvatarUrl },
  { id: "musk", label: msg("Elon Musk"), src: muskAvatarUrl },
  { id: "altman", label: msg("Sam Altman"), src: altmanAvatarUrl },
  { id: "jensen", label: msg("Jensen Huang"), src: jensenAvatarUrl },
  { id: "trump", label: msg("Donald Trump"), src: trumpAvatarUrl },
  { id: "tibo", label: msg("OpenAI tibo"), src: tiboAvatarUrl },
];

export function isGuaguaAvatarPreset(value: unknown): value is GuaguaAvatarPreset {
  return (
    value === "dachshund" ||
    value === "arctic-fox" ||
    value === "samoyed" ||
    value === "ragdoll" ||
    value === "musk" ||
    value === "altman" ||
    value === "jensen" ||
    value === "trump" ||
    value === "tibo"
  );
}

export function guaguaAvatarPresetMeta(preset: GuaguaAvatarPreset): GuaguaAvatarPresetMeta {
  return GUAGUA_AVATAR_PRESETS.find((entry) => entry.id === preset) ?? GUAGUA_AVATAR_PRESETS[0]!;
}

export function normalizeGuaguaAvatarDataUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > USER_AVATAR_IMAGE_MAX_LENGTH) return null;
  if (!VALID_GUAGUA_AVATAR_DATA_URL_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function normalizeGuaguaCustomName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const chars: Array<string> = [];
  for (const ch of value) {
    const code = ch.codePointAt(0);
    if (code === undefined) continue;
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029) {
      if (chars.at(-1) !== " ") {
        chars.push(" ");
      }
      continue;
    }
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    chars.push(ch);
  }
  const trimmed = chars.join("").trim();
  if (trimmed.length === 0) return null;
  const truncated = Array.from(trimmed).slice(0, GUAGUA_CUSTOM_NAME_MAX_LENGTH).join("").trim();
  return truncated.length > 0 ? truncated : null;
}

export function resolveGuaguaDisplayName(
  customName: string | null | undefined,
  resolve: MessageResolver = m,
): string {
  return normalizeGuaguaCustomName(customName) ?? resolve(DEFAULT_GUAGUA_DISPLAY_NAME_MSG);
}

export function getGuaguaDisplayName(resolve: MessageResolver = m): string {
  return resolveGuaguaDisplayName(useGuaguaAvatarStore.getState().customName, resolve);
}

export function resolveGuaguaThreadDisplayTitle(input: {
  readonly project: GuaguaProjectLike | null | undefined;
  readonly thread:
    | (GuaguaThreadLike & { readonly title?: string | null | undefined })
    | null
    | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
  readonly customName?: string | null | undefined;
  readonly resolve?: MessageResolver;
}): string {
  const fallbackTitle = input.thread?.title ?? "";
  if (
    isGuaguaManagerThread({
      project: input.project,
      thread: input.thread,
      managerIdentity: input.managerIdentity,
    })
  ) {
    return resolveGuaguaDisplayName(
      input.customName !== undefined
        ? input.customName
        : useGuaguaAvatarStore.getState().customName,
      input.resolve ?? m,
    );
  }
  return fallbackTitle;
}

let cachedGuaguaAvatarDataUrl: string | null = null;
let cachedGuaguaAvatarObjectUrl: string | null = null;

function revokeCachedGuaguaObjectUrl(): void {
  if (
    cachedGuaguaAvatarObjectUrl !== null &&
    typeof URL !== "undefined" &&
    typeof URL.revokeObjectURL === "function"
  ) {
    URL.revokeObjectURL(cachedGuaguaAvatarObjectUrl);
  }
  cachedGuaguaAvatarObjectUrl = null;
  cachedGuaguaAvatarDataUrl = null;
}

function guaguaDataUrlToObjectUrl(dataUrl: string): string | null {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  const match = VALID_GUAGUA_AVATAR_DATA_URL_PATTERN.exec(dataUrl);
  if (!match?.[1] || !match[2]) return null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return URL.createObjectURL(new Blob([bytes], { type: match[1] }));
  } catch {
    return null;
  }
}

/**
 * Resolves the active Guagua avatar image URL. Custom data URLs are mapped to one dedicated
 * Blob ObjectURL so all timeline rows share one decoded texture without interfering with the
 * user's own avatar cache.
 */
export function resolveGuaguaAvatarSrc(state: {
  readonly preset: GuaguaAvatarPreset;
  readonly customImage: string | null;
}): string {
  if (
    state.customImage !== null &&
    cachedGuaguaAvatarDataUrl === state.customImage &&
    cachedGuaguaAvatarObjectUrl !== null
  ) {
    return cachedGuaguaAvatarObjectUrl;
  }
  const custom = normalizeGuaguaAvatarDataUrl(state.customImage);
  if (custom === null) {
    revokeCachedGuaguaObjectUrl();
    return resolveStaticAvatarImageSrc(guaguaAvatarPresetMeta(state.preset).src);
  }
  if (cachedGuaguaAvatarDataUrl === custom && cachedGuaguaAvatarObjectUrl !== null) {
    return cachedGuaguaAvatarObjectUrl;
  }
  const nextObjectUrl = guaguaDataUrlToObjectUrl(custom);
  if (nextObjectUrl === null) return custom;
  revokeCachedGuaguaObjectUrl();
  cachedGuaguaAvatarDataUrl = custom;
  cachedGuaguaAvatarObjectUrl = nextObjectUrl;
  return nextObjectUrl;
}

interface GuaguaAvatarPersistedState {
  readonly preset: GuaguaAvatarPreset;
  readonly customImage: string | null;
  readonly customName: string | null;
}

interface GuaguaAvatarStoreState extends GuaguaAvatarPersistedState {
  readonly setPreset: (preset: GuaguaAvatarPreset) => void;
  readonly setCustomImage: (dataUrl: string | null) => void;
  readonly setCustomName: (name: string | null) => void;
}

export const useGuaguaAvatarStore = create<GuaguaAvatarStoreState>()(
  persist(
    (set) => ({
      preset: DEFAULT_GUAGUA_AVATAR_PRESET,
      customImage: null,
      customName: null,
      setPreset: (preset) => {
        if (!isGuaguaAvatarPreset(preset)) return;
        set({ preset, customImage: null });
      },
      setCustomImage: (dataUrl) => {
        if (dataUrl === null) {
          set({ customImage: null });
          return;
        }
        const validated = normalizeGuaguaAvatarDataUrl(dataUrl);
        if (validated === null) return;
        set({ customImage: validated });
      },
      setCustomName: (name) => {
        set({ customName: normalizeGuaguaCustomName(name) });
      },
    }),
    {
      name: GUAGUA_AVATAR_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state): GuaguaAvatarPersistedState => ({
        preset: state.preset,
        customImage: state.customImage,
        customName: state.customName,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<GuaguaAvatarPersistedState> | undefined;
        return {
          ...currentState,
          preset: isGuaguaAvatarPreset(persisted?.preset)
            ? persisted.preset
            : DEFAULT_GUAGUA_AVATAR_PRESET,
          customImage: normalizeGuaguaAvatarDataUrl(persisted?.customImage ?? null),
          customName: normalizeGuaguaCustomName(persisted?.customName ?? null),
        };
      },
    },
  ),
);

export function useGuaguaAvatarSrc(): string {
  return useGuaguaAvatarStore((state) => resolveGuaguaAvatarSrc(state));
}

export function useGuaguaDisplayName(): string {
  const resolve = useMessages();
  const customName = useGuaguaAvatarStore((state) => state.customName);
  return resolveGuaguaDisplayName(customName, resolve);
}

export function useGuaguaDefaultDisplayName(): string {
  const resolve = useMessages();
  return resolve(DEFAULT_GUAGUA_DISPLAY_NAME_MSG);
}

/**
 * Conditionally subscribes to the global Guagua custom display name so non-Guagua rows
 * skip re-renders when the name changes.
 */
export function useGuaguaDisplayNameIf(enabled: boolean): string | null {
  const resolve = useMessages();
  const customName = useGuaguaAvatarStore((state) => (enabled ? state.customName : null));
  if (!enabled) return null;
  return resolveGuaguaDisplayName(customName, resolve);
}
