import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";
export const LEGACY_THREAD_MUTE_STORAGE_KEY = "t3code:muted-threads:v1";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readLegacyThreadMutes() {
  try {
    const storage = hasWindow() ? window.localStorage : null;
    const raw = storage?.getItem(LEGACY_THREAD_MUTE_STORAGE_KEY);
    if (!storage || !raw) return null;
    const legacy = JSON.parse(raw) as { state?: { mutedThreadKeys?: unknown } } | null;
    const entries = legacy?.state?.mutedThreadKeys;
    if (!Array.isArray(entries)) return null;
    const keys = new Set<string>();
    for (const entry of entries) {
      if (typeof entry !== "string") continue;
      const key = entry.trim();
      if (parseScopedThreadKey(key) !== null) keys.add(key);
    }
    return {
      keys,
      clear: () => {
        try {
          if (storage.getItem(LEGACY_THREAD_MUTE_STORAGE_KEY) === raw) {
            storage.removeItem(LEGACY_THREAD_MUTE_STORAGE_KEY);
          }
        } catch {
          // This cache may become unavailable while the desktop write is in flight.
        }
      },
    };
  } catch {
    // An unavailable or malformed legacy cache must not prevent settings from loading.
    return null;
  }
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  return getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, ClientSettingsSchema);
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
