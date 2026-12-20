import { initializeGT } from "gt-react";

import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

interface InitializeI18nHotData {
  initialized?: boolean;
}

interface InitializeI18nHmrState {
  initialized: boolean;
}

const INITIALIZE_I18N_HMR_SYMBOL = Symbol.for("t3code:i18n:initializeState");

function getInitializeI18nHmrState(): InitializeI18nHmrState {
  const host = globalThis as Record<PropertyKey, unknown>;
  let state = host[INITIALIZE_I18N_HMR_SYMBOL] as InitializeI18nHmrState | undefined;
  if (!state) {
    state = { initialized: false };
    host[INITIALIZE_I18N_HMR_SYMBOL] = state;
  }
  return state;
}

// English is the source text, so it never loads a chunk.
async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const module: { default: unknown } = await loadOptionalChunk(
    () => import(`./translations/${locale}.json`),
  );
  return module.default;
}

let initialized = false;

/** Sets up GT's singletons. `<I18nProvider>` names the locale and GT loads its catalog. */
export function initializeI18n(): void {
  initializeGT({
    defaultLocale: DEFAULT_LOCALE,
    locales: [...SUPPORTED_LOCALES],
    loadTranslations,
  });
  initialized = true;
  if (import.meta.hot) {
    getInitializeI18nHmrState().initialized = true;
  }
}

/** Initializes GT once per page lifetime so HMR in dependents preserves the loaded catalog cache. */
export function ensureI18nInitialized(): void {
  if (!initialized) {
    initializeI18n();
  }
}

if (import.meta.hot) {
  const hotData = import.meta.hot.data as InitializeI18nHotData;
  // Vite only invokes `dispose` on the accepting boundary module, not transitive imports.
  // Check the global HMR state as well so translation chunk HMR always re-binds `loadTranslations`.
  if (hotData.initialized || getInitializeI18nHmrState().initialized) {
    initializeI18n();
  }
  import.meta.hot.dispose((data: InitializeI18nHotData) => {
    data.initialized = initialized;
  });
}

ensureI18nInitialized();
