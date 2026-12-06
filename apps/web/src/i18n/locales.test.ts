import { describe, expect, it } from "vite-plus/test";

import { resolveWebLocaleSelection } from "./locales";

describe("resolveWebLocaleSelection", () => {
  it.each([
    ["system", ["zh-TW", "en-GB"], "en", undefined],
    ["system", ["zh-CN", "en-US"], "zh", undefined],
    ["zh", ["en-US"], "zh", "zh"],
    ["de", ["en-US"], "en", undefined],
  ] as const)("%s with browser languages %j", (language, browserLocales, catalog, formatting) => {
    expect(resolveWebLocaleSelection(language, browserLocales)).toEqual({
      catalogLocale: catalog,
      formattingLocale: formatting,
    });
  });

  it("system follows the desktop OS languages over the pinned browser list", () => {
    const pinned = ["en-US", "zh-CN", "zh"];
    expect(resolveWebLocaleSelection("system", pinned, ["zh-CN", "zh"])).toEqual({
      catalogLocale: "zh",
      formattingLocale: undefined,
    });
    expect(resolveWebLocaleSelection("system", pinned, [])).toEqual({
      catalogLocale: "en",
      formattingLocale: undefined,
    });
    expect(resolveWebLocaleSelection("zh", pinned, ["en-US"])).toEqual({
      catalogLocale: "zh",
      formattingLocale: "zh",
    });
  });
});
