import { USER_AVATAR_IMAGE_MAX_LENGTH } from "@t3tools/contracts/settings";
import { msg } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import borderCollieAvatarUrl from "./assets/guagua-avatars/border-collie.gif";
import corgiAvatarUrl from "./assets/guagua-avatars/corgi.gif";
import dachshundAvatarUrl from "./assets/guagua-avatars/dachshund.gif";
import ragdollAvatarUrl from "./assets/guagua-avatars/ragdoll.gif";
import samoyedAvatarUrl from "./assets/guagua-avatars/samoyed.gif";
import shibaAvatarUrl from "./assets/guagua-avatars/shiba.gif";
import { resolveStaticAvatarImageSrc } from "./components/chat/chatAvatar.logic";
import { resolveStorage } from "./lib/storage";

export const GUAGUA_AVATAR_STORAGE_KEY = "t3code:guagua-avatar:v1";

const VALID_GUAGUA_AVATAR_DATA_URL_PATTERN =
  /^data:(image\/(?:webp|jpeg|png|gif));base64,([A-Za-z0-9+/=]+)$/;

export type GuaguaAvatarPreset =
  | "dachshund"
  | "samoyed"
  | "border-collie"
  | "shiba"
  | "ragdoll"
  | "corgi";

export const DEFAULT_GUAGUA_AVATAR_PRESET: GuaguaAvatarPreset = "dachshund";

export interface GuaguaAvatarPresetMeta {
  readonly id: GuaguaAvatarPreset;
  readonly label: string;
  readonly src: string;
}

export const GUAGUA_AVATAR_PRESETS: ReadonlyArray<GuaguaAvatarPresetMeta> = [
  { id: "dachshund", label: msg("Black & Tan Dachshund"), src: dachshundAvatarUrl },
  { id: "samoyed", label: msg("White Samoyed"), src: samoyedAvatarUrl },
  { id: "border-collie", label: msg("Blue Merle Border Collie"), src: borderCollieAvatarUrl },
  { id: "shiba", label: msg("Smiling Shiba Inu"), src: shibaAvatarUrl },
  { id: "ragdoll", label: msg("Seal Bicolor Ragdoll"), src: ragdollAvatarUrl },
  { id: "corgi", label: msg("Pembroke Corgi"), src: corgiAvatarUrl },
];

export function isGuaguaAvatarPreset(value: unknown): value is GuaguaAvatarPreset {
  return (
    value === "dachshund" ||
    value === "samoyed" ||
    value === "border-collie" ||
    value === "shiba" ||
    value === "ragdoll" ||
    value === "corgi"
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
}

interface GuaguaAvatarStoreState extends GuaguaAvatarPersistedState {
  readonly setPreset: (preset: GuaguaAvatarPreset) => void;
  readonly setCustomImage: (dataUrl: string | null) => void;
}

export const useGuaguaAvatarStore = create<GuaguaAvatarStoreState>()(
  persist(
    (set) => ({
      preset: DEFAULT_GUAGUA_AVATAR_PRESET,
      customImage: null,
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
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<GuaguaAvatarPersistedState> | undefined;
        return {
          ...currentState,
          preset: isGuaguaAvatarPreset(persisted?.preset)
            ? persisted.preset
            : DEFAULT_GUAGUA_AVATAR_PRESET,
          customImage: normalizeGuaguaAvatarDataUrl(persisted?.customImage ?? null),
        };
      },
    },
  ),
);

export function useGuaguaAvatarSrc(): string {
  return useGuaguaAvatarStore((state) => resolveGuaguaAvatarSrc(state));
}
