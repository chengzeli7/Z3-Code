import { initializeGT } from "gt-react";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

interface InitializeI18nHotData {
  initialized?: boolean;
}

// English is the source text, so it never loads a chunk.
async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const module: { default: unknown } = await import(`./translations/${locale}.json`);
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
}

/** Initializes GT once per page lifetime so HMR in dependents preserves the loaded catalog cache. */
export function ensureI18nInitialized(): void {
  if (!initialized) {
    initializeI18n();
  }
}

if (import.meta.hot) {
  const hotData = import.meta.hot.data as InitializeI18nHotData;
  if (hotData.initialized) {
    initializeI18n();
  }
  import.meta.hot.dispose((data: InitializeI18nHotData) => {
    data.initialized = initialized;
  });
}
