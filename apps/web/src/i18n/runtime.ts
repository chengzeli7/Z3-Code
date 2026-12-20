import { getTranslationsSnapshot, getMessages, setLocale } from "gt-react";

import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
} from "../hooks/useSettings";
import { ensureI18nInitialized, initializeI18n } from "./initializeI18n";
import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "./locales";
import { setActiveLocale, setActiveMessages } from "./messages";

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

export interface I18nRuntimeHmrRegistry {
  activeRuntime?: I18nRuntimeController | undefined;
}

const I18N_RUNTIME_HMR_SYMBOL = Symbol.for("t3code:i18n:runtimeRegistry");

function getI18nRuntimeHmrRegistry(): I18nRuntimeHmrRegistry {
  const host = globalThis as Record<PropertyKey, unknown>;
  let registry = host[I18N_RUNTIME_HMR_SYMBOL] as I18nRuntimeHmrRegistry | undefined;
  if (!registry) {
    registry = {};
    host[I18N_RUNTIME_HMR_SYMBOL] = registry;
  }
  return registry;
}

/**
 * Restores live runtime state across Vite HMR.
 * Vite only invokes `import.meta.hot.dispose` on the accepting boundary module, not transitive
 * dependencies like `runtime.ts` when an ancestor component accepts the update; falling back to
 * the previous live runtime instance preserves the active locale and avoids leaking listeners.
 */
export function resolveI18nRuntimeHotState(
  hotData: unknown,
  registry?: I18nRuntimeHmrRegistry,
): I18nRuntimeHotState | undefined {
  const fromHotData = (hotData as I18nRuntimeHotData | undefined)?.i18nRuntime;
  const previousRuntime = registry?.activeRuntime;
  if (registry) {
    registry.activeRuntime = undefined;
  }
  if (fromHotData) {
    previousRuntime?.dispose();
    return fromHotData;
  }
  return previousRuntime?.dispose();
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
    const wasStarted = started;
    started = true;
    if (wasStarted) {
      deps.ensureI18nInitialized();
    } else {
      deps.initializeI18n();
    }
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

const hmrRegistry = import.meta.hot ? getI18nRuntimeHmrRegistry() : undefined;

const defaultRuntime = createI18nRuntime(
  {
    initializeI18n,
    ensureI18nInitialized,
    getClientSettings,
    isClientSettingsHydrated,
    subscribeClientSettings,
    getTranslationsSnapshot: async (locale) => {
      await setLocale(locale);
      setActiveMessages(await getMessages());
      return getTranslationsSnapshot(locale);
    },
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
  import.meta.hot ? resolveI18nRuntimeHotState(import.meta.hot.data, hmrRegistry) : undefined,
);

if (hmrRegistry) {
  hmrRegistry.activeRuntime = defaultRuntime;
}

import.meta.hot?.dispose((data: I18nRuntimeHotData) => {
  data.i18nRuntime = defaultRuntime.dispose();
  if (hmrRegistry?.activeRuntime === defaultRuntime) {
    hmrRegistry.activeRuntime = undefined;
  }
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
