import { mSource, type M, type Msg } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

interface MessagesHotData {
  activeLocale?: string;
}

const ACTIVE_LOCALE_HMR_SYMBOL = Symbol.for("t3code:i18n:activeLocale");

export function readRestoredActiveLocale(data: unknown, fallbackLocale?: unknown): string {
  const candidate = (data as MessagesHotData | undefined)?.activeLocale;
  if (typeof candidate === "string" && candidate.length > 0) {
    return candidate;
  }
  return typeof fallbackLocale === "string" && fallbackLocale.length > 0
    ? fallbackLocale
    : DEFAULT_LOCALE;
}

let activeLocale = readRestoredActiveLocale(
  import.meta.hot?.data,
  import.meta.hot
    ? (globalThis as Record<PropertyKey, unknown>)[ACTIVE_LOCALE_HMR_SYMBOL]
    : undefined,
);

import.meta.hot?.dispose((data: MessagesHotData) => {
  data.activeLocale = activeLocale;
});

/** The runtime calls this once the locale's catalog is loaded, before React renders it. */
export function setActiveLocale(locale: string): void {
  activeLocale = locale;
  if (import.meta.hot) {
    (globalThis as Record<PropertyKey, unknown>)[ACTIVE_LOCALE_HMR_SYMBOL] = locale;
  }
}

/** The UI language for Intl formatting outside React; components use GT's `useLocale()`. */
export function getActiveLocale(): string {
  return activeLocale;
}

/**
 * Resolves a `msg()` message in the language on screen, at call time. For code outside React
 * (toasts, stores, announcements). Components use `useMessages()` so they re-render on a switch;
 * text set outside React is set again in a GT `onCurrentMessagesChange()` listener.
 * English when no I18nProvider is mounted, which is also all a unit test without one gets.
 */
let activeMessages: M = mSource;
export function setActiveMessages(messages: M): void {
  activeMessages = messages;
}
export const m = ((message, values) => activeMessages(message, values)) as M;
