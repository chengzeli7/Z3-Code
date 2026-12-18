import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";

import { DEFAULT_LOCALE } from "./locales";
import { readRestoredActiveLocale } from "./messages";
import {
  createI18nRuntime,
  resolveI18nRuntimeHotState,
  type I18nRuntimeDeps,
  type I18nRuntimeHmrRegistry,
  type I18nRuntimeHotState,
} from "./runtime";

function createTestHarness(initial?: {
  language?: ClientSettings["language"];
  hydrated?: boolean;
  browserLanguages?: ReadonlyArray<string>;
  systemLanguages?: ReadonlyArray<string>;
}) {
  let settings: ClientSettings = {
    ...DEFAULT_CLIENT_SETTINGS,
    language: initial?.language ?? "zh",
  };
  let hydrated = initial?.hydrated ?? true;
  let browserLanguages: ReadonlyArray<string> = initial?.browserLanguages ?? ["en-US"];
  let systemLanguages: ReadonlyArray<string> | undefined = initial?.systemLanguages;
  let activeLocale = DEFAULT_LOCALE;
  const settingsListeners = new Set<() => void>();
  const languageChangeListeners = new Set<() => void>();
  const initializeI18n = vi.fn();
  const ensureI18nInitialized = vi.fn();
  const setActiveLocale = vi.fn((locale: string) => {
    activeLocale = locale;
  });
  const pendingLoads = new Map<string, Array<() => void>>();
  let deferLoads = false;
  const getTranslationsSnapshot = vi.fn((locale: string) => {
    if (!deferLoads) {
      return Promise.resolve({ [locale]: {} });
    }
    return new Promise<Record<string, Record<string, unknown>>>((resolve) => {
      const queue = pendingLoads.get(locale) ?? [];
      queue.push(() => resolve({ [locale]: {} }));
      pendingLoads.set(locale, queue);
    });
  });

  const deps: I18nRuntimeDeps = {
    initializeI18n,
    ensureI18nInitialized,
    getClientSettings: () => settings,
    isClientSettingsHydrated: () => hydrated,
    subscribeClientSettings: (listener) => {
      settingsListeners.add(listener);
      return () => {
        settingsListeners.delete(listener);
      };
    },
    getTranslationsSnapshot,
    setActiveLocale,
    getBrowserLanguages: () => browserLanguages,
    getSystemLanguages: () => systemLanguages,
    addLanguageChangeListener: (listener) => {
      languageChangeListeners.add(listener);
      return () => {
        languageChangeListeners.delete(listener);
      };
    },
  };

  return {
    deps,
    initializeI18n,
    ensureI18nInitialized,
    setActiveLocale,
    getTranslationsSnapshot,
    get activeLocale() {
      return activeLocale;
    },
    set activeLocale(locale: string) {
      activeLocale = locale;
    },
    get settingsListenerCount() {
      return settingsListeners.size;
    },
    get languageChangeListenerCount() {
      return languageChangeListeners.size;
    },
    setDeferLoads(next: boolean) {
      deferLoads = next;
    },
    flushLoad(locale: string) {
      const queue = pendingLoads.get(locale);
      pendingLoads.delete(locale);
      for (const resolve of queue ?? []) resolve();
    },
    setLanguage(language: ClientSettings["language"]) {
      settings = { ...settings, language };
      hydrated = true;
      for (const listener of settingsListeners) listener();
    },
    setHydrated(next: boolean) {
      hydrated = next;
    },
    emitLanguageChange(nextBrowserLanguages: ReadonlyArray<string>) {
      browserLanguages = nextBrowserLanguages;
      for (const listener of languageChangeListeners) listener();
    },
  };
}

describe("i18n runtime HMR preservation", () => {
  it("preserves zh locale across repeated hot reloads without leaking listeners", async () => {
    const harness = createTestHarness({ language: "zh" });
    const runtime1 = createI18nRuntime(harness.deps);
    const subscriber = vi.fn();
    const unsubscribe = runtime1.subscribeI18n(subscriber);

    runtime1.startI18n();
    await runtime1.whenLocaleReady();

    expect(runtime1.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: "zh" });
    expect(runtime1.getFormattingLocale()).toBe("zh");
    expect(harness.activeLocale).toBe("zh");
    expect(harness.settingsListenerCount).toBe(1);
    expect(harness.languageChangeListenerCount).toBe(1);
    expect(harness.initializeI18n).toHaveBeenCalledTimes(1);

    // Simulate Vite HMR: messages.ts also resets before runtime reloads.
    const hotState1: I18nRuntimeHotState = runtime1.dispose();
    expect(harness.settingsListenerCount).toBe(0);
    expect(harness.languageChangeListenerCount).toBe(0);

    harness.activeLocale = DEFAULT_LOCALE;
    const runtime2 = createI18nRuntime(harness.deps, hotState1);

    // Immediately synchronized back to zh without flashing en or re-running startI18n.
    expect(runtime2.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: "zh" });
    expect(harness.activeLocale).toBe("zh");
    expect(harness.settingsListenerCount).toBe(1);
    expect(harness.languageChangeListenerCount).toBe(1);
    expect(harness.initializeI18n).toHaveBeenCalledTimes(1);
    expect(harness.ensureI18nInitialized).toHaveBeenCalledTimes(1);

    // A second consecutive HMR cycle still leaves exactly one set of listeners.
    const hotState2 = runtime2.dispose();
    const runtime3 = createI18nRuntime(harness.deps, hotState2);
    expect(runtime3.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: "zh" });
    expect(harness.settingsListenerCount).toBe(1);
    expect(harness.languageChangeListenerCount).toBe(1);

    // Switching languages after HMR takes effect immediately.
    subscriber.mockClear();
    harness.setLanguage("en");
    await runtime3.whenLocaleReady();
    expect(runtime3.getI18nSnapshot()).toEqual({ locale: "en", formattingLocale: undefined });
    expect(harness.activeLocale).toBe("en");
    expect(subscriber).toHaveBeenCalledTimes(1);

    harness.setLanguage("zh");
    await runtime3.whenLocaleReady();
    expect(runtime3.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: "zh" });
    expect(harness.activeLocale).toBe("zh");
    expect(subscriber).toHaveBeenCalledTimes(2);

    unsubscribe();
    runtime3.dispose();
    expect(harness.settingsListenerCount).toBe(0);
    expect(harness.languageChangeListenerCount).toBe(0);
  });

  it("ignores stale in-flight locale activations from a disposed module", async () => {
    const harness = createTestHarness({ language: "zh" });
    const runtime1 = createI18nRuntime(harness.deps);
    runtime1.startI18n();
    await runtime1.whenLocaleReady();

    harness.setDeferLoads(true);
    harness.setLanguage("en");
    const staleReady = runtime1.whenLocaleReady();

    // Dispose before the old load resolves; restore as zh.
    const hotState = runtime1.dispose();
    harness.setDeferLoads(false);
    harness.setLanguage("zh");
    const runtime2 = createI18nRuntime(harness.deps, {
      ...hotState,
      snapshot: { locale: "zh", formattingLocale: "zh" },
      requestedLocale: { catalogLocale: "zh", formattingLocale: "zh" },
    });

    harness.flushLoad("en");
    await staleReady;
    await runtime2.whenLocaleReady();

    expect(runtime2.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: "zh" });
    expect(harness.activeLocale).toBe("zh");
    runtime2.dispose();
  });

  it("does not overwrite the restored locale with unhydrated defaults during HMR", async () => {
    const harness = createTestHarness({ language: "zh", hydrated: true });
    const runtime1 = createI18nRuntime(harness.deps);
    runtime1.startI18n();
    await runtime1.whenLocaleReady();

    const hotState = runtime1.dispose();
    // Simulate settings temporarily unhydrated with default language = "system" over en-US browser.
    harness.setLanguage("system");
    harness.setHydrated(false);

    const runtime2 = createI18nRuntime(harness.deps, hotState);
    await runtime2.whenLocaleReady();
    expect(runtime2.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: "zh" });

    // Once hydration publishes the real language, languagechange / settings sync still works.
    harness.setLanguage("system");
    harness.emitLanguageChange(["zh-CN"]);
    await runtime2.whenLocaleReady();
    expect(runtime2.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: undefined });
    runtime2.dispose();
  });

  it("preserves zh locale across transitive HMR when Vite does not invoke dispose()", async () => {
    const harness = createTestHarness({ language: "zh" });
    const registry: I18nRuntimeHmrRegistry = {};

    const runtime1 = createI18nRuntime(harness.deps);
    registry.activeRuntime = runtime1;
    const subscriber = vi.fn();
    const unsubscribe = runtime1.subscribeI18n(subscriber);

    runtime1.startI18n();
    await runtime1.whenLocaleReady();
    expect(runtime1.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: "zh" });
    expect(harness.settingsListenerCount).toBe(1);
    expect(harness.languageChangeListenerCount).toBe(1);

    // Simulate transitive Vite HMR under an ancestor React boundary: runtime.ts re-evaluates
    // with empty hot.data and without its own dispose() callback having been called.
    const restoredHotState = resolveI18nRuntimeHotState({}, registry);
    expect(restoredHotState?.started).toBe(true);
    expect(harness.settingsListenerCount).toBe(0);
    expect(harness.languageChangeListenerCount).toBe(0);
    expect(registry.activeRuntime).toBeUndefined();

    const runtime2 = createI18nRuntime(harness.deps, restoredHotState);
    registry.activeRuntime = runtime2;

    expect(runtime2.getI18nSnapshot()).toEqual({ locale: "zh", formattingLocale: "zh" });
    expect(harness.activeLocale).toBe("zh");
    expect(harness.settingsListenerCount).toBe(1);
    expect(harness.languageChangeListenerCount).toBe(1);
    expect(harness.initializeI18n).toHaveBeenCalledTimes(1);
    expect(harness.ensureI18nInitialized).toHaveBeenCalledTimes(1);

    // Calling startI18n again on an already-started runtime does not wipe GT's cache.
    runtime2.startI18n();
    expect(harness.initializeI18n).toHaveBeenCalledTimes(1);
    expect(harness.ensureI18nInitialized).toHaveBeenCalledTimes(2);

    unsubscribe();
    runtime2.dispose();
    expect(harness.settingsListenerCount).toBe(0);
    expect(harness.languageChangeListenerCount).toBe(0);
  });

  it("restores activeLocale from messages HMR data or global fallback and defaults to DEFAULT_LOCALE", () => {
    expect(readRestoredActiveLocale({ activeLocale: "zh" })).toBe("zh");
    expect(readRestoredActiveLocale({}, "zh")).toBe("zh");
    expect(readRestoredActiveLocale({ activeLocale: "" }, "zh")).toBe("zh");
    expect(readRestoredActiveLocale({ activeLocale: "" }, "")).toBe(DEFAULT_LOCALE);
    expect(readRestoredActiveLocale(undefined)).toBe(DEFAULT_LOCALE);
  });
});
