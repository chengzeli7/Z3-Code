import { getTranslationsSnapshot } from "gt-react";

import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
} from "../hooks/useSettings";
import { ensureI18nInitialized, initializeI18n } from "./initializeI18n";
import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "./locales";
import { setActiveLocale } from "./messages";

export interface I18nSnapshot {
  readonly locale: string;
  readonly formattingLocale: string | undefined;
}

export interface I18nRuntimeHotState {
  readonly started: boolean;
  readonly snapshot: I18nSnapshot;
  readonly requestedLocale: ReturnType<typeof resolveWebLocaleSelection>;
  readonly listeners?: Set<() => void>;
}

interface I18nRuntimeHotData {
  i18nRuntime?: I18nRuntimeHotState;
}

export interface I18nRuntimeDeps {
  readonly initializeI18n: () => void;
  readonly ensureI18nInitialized: () => void;
  readonly getClientSettings: typeof getClientSettings;
  readonly isClientSettingsHydrated: typeof isClientSettingsHydrated;
  readonly subscribeClientSettings: typeof subscribeClientSettings;
  readonly getTranslationsSnapshot: typeof getTranslationsSnapshot;
  readonly setActiveLocale: typeof setActiveLocale;
  readonly getBrowserLanguages: () => ReadonlyArray<string>;
  readonly getSystemLanguages: () => ReadonlyArray<string> | undefined;
  readonly addLanguageChangeListener: (listener: () => void) => () => void;
}

export interface I18nRuntimeController {
  readonly startI18n: () => void;
  readonly whenLocaleReady: () => Promise<void>;
  readonly subscribeI18n: (listener: () => void) => () => void;
  readonly getI18nSnapshot: () => I18nSnapshot;
  readonly getFormattingLocale: () => string | undefined;
  readonly dispose: () => I18nRuntimeHotState;
}

export function createI18nRuntime(
  deps: I18nRuntimeDeps,
  hotState?: I18nRuntimeHotState,
): I18nRuntimeController {
  const listeners = hotState?.listeners ?? new Set<() => void>();
  let snapshot: I18nSnapshot = hotState?.snapshot ?? {
    locale: DEFAULT_LOCALE,
    formattingLocale: undefined,
  };
  let requestedLocale: ReturnType<typeof resolveWebLocaleSelection> = hotState?.requestedLocale ?? {
    catalogLocale: DEFAULT_LOCALE,
    formattingLocale: undefined,
  };
  let started = hotState?.started ?? false;
  let stopClientSettings: (() => void) | null = null;
  let stopLanguageChange: (() => void) | null = null;
  let disposed = false;

  function activateLocale(locale: string): void {
    if (disposed) return;
    if (requestedLocale.catalogLocale !== locale) return;
    const { formattingLocale } = requestedLocale;
    if (snapshot.locale === locale && snapshot.formattingLocale === formattingLocale) return;
    snapshot = { locale, formattingLocale };
    deps.setActiveLocale(locale);
    for (const listener of listeners) listener();
  }

  function whenLocaleReady(): Promise<void> {
    const locale = requestedLocale.catalogLocale;
    const activate = () => activateLocale(locale);
    return deps.getTranslationsSnapshot(locale).then(activate, activate);
  }

  function applyLanguageSetting(): void {
    if (disposed) return;
    // Not desktopBridge.getSystemLocale(): that is the regional/time locale, not the UI language.
    requestedLocale = resolveWebLocaleSelection(
      deps.getClientSettings().language,
      deps.getBrowserLanguages(),
      deps.getSystemLanguages(),
    );
    void whenLocaleReady();
  }

  function detachListeners(): void {
    stopClientSettings?.();
    stopClientSettings = null;
    stopLanguageChange?.();
    stopLanguageChange = null;
  }

  function attachListeners(): void {
    detachListeners();
    stopClientSettings = deps.subscribeClientSettings(applyLanguageSetting);
    stopLanguageChange = deps.addLanguageChangeListener(applyLanguageSetting);
  }

  function startI18n(): void {
    disposed = false;
    started = true;
    deps.initializeI18n();
    attachListeners();
    applyLanguageSetting();
  }

  function subscribeI18n(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getI18nSnapshot(): I18nSnapshot {
    return snapshot;
  }

  function getFormattingLocale(): string | undefined {
    return snapshot.formattingLocale;
  }

  function dispose(): I18nRuntimeHotState {
    disposed = true;
    detachListeners();
    return {
      started,
      snapshot,
      requestedLocale,
      listeners,
    };
  }

  if (hotState) {
    deps.setActiveLocale(snapshot.locale);
    if (hotState.started) {
      deps.ensureI18nInitialized();
      attachListeners();
      if (deps.isClientSettingsHydrated()) {
        applyLanguageSetting();
      } else {
        void whenLocaleReady();
      }
    }
  }

  return {
    startI18n,
    whenLocaleReady,
    subscribeI18n,
    getI18nSnapshot,
    getFormattingLocale,
    dispose,
  };
}

const defaultRuntime = createI18nRuntime(
  {
    initializeI18n,
    ensureI18nInitialized,
    getClientSettings,
    isClientSettingsHydrated,
    subscribeClientSettings,
    getTranslationsSnapshot,
    setActiveLocale,
    getBrowserLanguages: () => navigator.languages,
    getSystemLanguages: () => window.desktopBridge?.getPreferredSystemLanguages(),
    addLanguageChangeListener: (listener) => {
      window.addEventListener("languagechange", listener);
      return () => {
        window.removeEventListener("languagechange", listener);
      };
    },
  },
  (import.meta.hot?.data as I18nRuntimeHotData | undefined)?.i18nRuntime,
);

import.meta.hot?.dispose((data: I18nRuntimeHotData) => {
  data.i18nRuntime = defaultRuntime.dispose();
});

export function startI18n(): void {
  defaultRuntime.startI18n();
}

/**
 * Resolves once the requested locale's catalog is in GT's cache; immediate for English. GT's
 * provider then renders that locale without a fallback first, so the splash screen is replaced
 * by the app and the language, dates and call-time formatting switch together. A catalog that
 * fails to load still activates: GT renders English and warns.
 */
export function whenLocaleReady(): Promise<void> {
  return defaultRuntime.whenLocaleReady();
}

export function subscribeI18n(listener: () => void): () => void {
  return defaultRuntime.subscribeI18n(listener);
}

export function getI18nSnapshot(): I18nSnapshot {
  return defaultRuntime.getI18nSnapshot();
}

export function getFormattingLocale(): string | undefined {
  return defaultRuntime.getFormattingLocale();
}
