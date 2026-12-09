// Hermes has no Intl.Locale, Intl.DisplayNames or Intl.PluralRules; without them gt-i18n can't
// pick plural branches and shared work-log summaries render as raw ICU ("{count, plural, ...}").
// Use forced installers for APIs absent in Nitro's Hermes build. The conditional installers
// run locale matching against the full supported-locale list before installing the same APIs.
import "@formatjs/intl-getcanonicallocales/polyfill";
import "@formatjs/intl-locale/polyfill";
import "@formatjs/intl-displaynames/polyfill-force";
import "@formatjs/intl-displaynames/locale-data/en";
import "@formatjs/intl-pluralrules/polyfill-force";
import "@formatjs/intl-pluralrules/locale-data/en";
import "@formatjs/intl-pluralrules/locale-data/zh";

import { markStartupPhase } from "./startupTrace.ts";

markStartupPhase("Intl polyfills installed");
