import {
  GUAGUA_CUSTOM_NAME_MAX_LENGTH,
  normalizeGuaguaCustomName,
  USER_AVATAR_IMAGE_MAX_LENGTH,
} from "@t3tools/contracts/settings";
import {
  isGuaguaManagerThread,
  type GuaguaManagerIdentity,
  type GuaguaProjectLike,
  type GuaguaThreadLike,
} from "@t3tools/shared/guaguaManagerThread";
import { msg, useMessages } from "gt-react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import claude56Avatar01 from "./assets/guagua-avatars/claude56_01.webp";
import claude56Avatar02 from "./assets/guagua-avatars/claude56_02.webp";
import claude56Avatar03 from "./assets/guagua-avatars/claude56_03.webp";
import claude56Avatar04 from "./assets/guagua-avatars/claude56_04.webp";
import claude56Avatar05 from "./assets/guagua-avatars/claude56_05.webp";
import { resolveStaticAvatarImageSrc } from "./components/chat/chatAvatar.logic";
import { m, type MessageResolver } from "./i18n/messages";
import { resolveStorage } from "./lib/storage";

export const GUAGUA_AVATAR_STORAGE_KEY = "t3code:guagua-avatar:v1";
export { GUAGUA_CUSTOM_NAME_MAX_LENGTH, normalizeGuaguaCustomName };
export const DEFAULT_GUAGUA_DISPLAY_NAME_MSG = msg("Guagua");

const VALID_GUAGUA_AVATAR_DATA_URL_PATTERN =
  /^data:(image\/(?:webp|jpeg|png|gif));base64,([A-Za-z0-9+/=]+)$/;

export const GUAGUA_AVATAR_PRESETS = [
  { id: "claude56_03", label: msg("Claude56 · Windswept flames (default)"), src: claude56Avatar03 },
  { id: "claude56_01", label: msg("Claude56 · Halo"), src: claude56Avatar01 },
  { id: "claude56_02", label: msg("Claude56 · Listening"), src: claude56Avatar02 },
  { id: "claude56_04", label: msg("Claude56 · Bubble gum"), src: claude56Avatar04 },
  { id: "claude56_05", label: msg("Claude56 · Hush"), src: claude56Avatar05 },
] as const;

export type GuaguaAvatarPresetMeta = (typeof GUAGUA_AVATAR_PRESETS)[number];
export type GuaguaAvatarPreset = GuaguaAvatarPresetMeta["id"];
export const DEFAULT_GUAGUA_AVATAR_PRESET = GUAGUA_AVATAR_PRESETS[0].id;

export function isGuaguaAvatarPreset(value: unknown): value is GuaguaAvatarPreset {
  return GUAGUA_AVATAR_PRESETS.some((entry) => entry.id === value);
}

export function guaguaAvatarPresetMeta(preset: unknown): GuaguaAvatarPresetMeta {
  return GUAGUA_AVATAR_PRESETS.find((entry) => entry.id === preset) ?? GUAGUA_AVATAR_PRESETS[0];
}

export function normalizeGuaguaAvatarDataUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > USER_AVATAR_IMAGE_MAX_LENGTH) return null;
  if (!VALID_GUAGUA_AVATAR_DATA_URL_PATTERN.test(trimmed)) return null;
  return trimmed;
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
  readonly customNameSyncedWithServer?: boolean;
}

interface GuaguaAvatarStoreState extends GuaguaAvatarPersistedState {
  readonly customNameSyncedWithServer: boolean;
  readonly setPreset: (preset: GuaguaAvatarPreset) => void;
  readonly setCustomImage: (dataUrl: string | null) => void;
  readonly setCustomName: (name: string | null) => void;
  readonly syncCustomNameFromServer: (name: string | null) => void;
}

export const useGuaguaAvatarStore = create<GuaguaAvatarStoreState>()(
  persist(
    (set) => ({
      preset: DEFAULT_GUAGUA_AVATAR_PRESET,
      customImage: null,
      customName: null,
      customNameSyncedWithServer: false,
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
      syncCustomNameFromServer: (name) => {
        set({
          customName: normalizeGuaguaCustomName(name),
          customNameSyncedWithServer: true,
        });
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
        customNameSyncedWithServer: state.customNameSyncedWithServer,
      }),
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<GuaguaAvatarPersistedState> | undefined;
        return {
          ...currentState,
          preset: guaguaAvatarPresetMeta(persisted?.preset).id,
          customImage: normalizeGuaguaAvatarDataUrl(persisted?.customImage ?? null),
          customName: normalizeGuaguaCustomName(persisted?.customName ?? null),
          customNameSyncedWithServer: persisted?.customNameSyncedWithServer === true,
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
