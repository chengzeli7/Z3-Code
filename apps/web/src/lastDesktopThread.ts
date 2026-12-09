import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { isElectron } from "./env";

const storageKey = "ze-code:last-desktop-thread";

export function readLastDesktopThread(): ScopedThreadRef | null {
  if (!isElectron) return null;
  try {
    const key = window.localStorage.getItem(storageKey);
    return key ? parseScopedThreadKey(key) : null;
  } catch {
    return null;
  }
}

export function rememberLastDesktopThread(ref: ScopedThreadRef) {
  if (!isElectron) return;
  try {
    window.localStorage.setItem(storageKey, scopedThreadKey(ref));
  } catch {
    // The thread remains usable when browser storage is unavailable.
  }
}

export function forgetLastDesktopThread(ref: ScopedThreadRef): boolean {
  const saved = readLastDesktopThread();
  if (!saved || scopedThreadKey(saved) !== scopedThreadKey(ref)) return false;
  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // Startup will still attempt restoration only once per router.
  }
  return true;
}
