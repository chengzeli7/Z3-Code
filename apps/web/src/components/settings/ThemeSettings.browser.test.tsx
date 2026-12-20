import { afterEach, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import { getThemeSnapshot, refreshTheme, useTheme } from "../../hooks/useTheme";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  getThemeDefinition,
  invalidateCustomThemes,
} from "../../themePalette";
import { readAppliedThemeCss } from "../../themeCss";
import { ThemeLibrary } from "./ThemeSettings";

vi.mock("../../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));

function Library() {
  const theme = useTheme();
  return (
    <ThemeLibrary
      {...theme}
      initialAppearance={theme.resolvedTheme}
      customThemes={useCustomThemes()}
      isImportOpen={false}
      onImportOpenChange={() => {}}
    />
  );
}

afterEach(() => {
  localStorage.clear();
  invalidateCustomThemes();
  refreshTheme();
});

it("starts with Aurora Sky artwork and persists selections from the theme library", async () => {
  localStorage.clear();
  invalidateCustomThemes();
  refreshTheme();
  await using screen = await render(<Library />);
  expect(getThemeSnapshot()).toMatchObject({ theme: "z3-aurora-sky", appearanceMode: "system" });
  expect(localStorage.getItem("t3code:theme")).toBeNull();
  expect(readAppliedThemeCss()).toContain("data:image/png");
  expect(readAppliedThemeCss()).toContain("data:image/svg+xml");
  for (const [label, id] of [
    ["Ocean", "ocean"],
    ["Ember", "ember"],
    ["Z3 Code", "system"],
    ["Aurora Sky", "z3-aurora-sky"],
  ] as const) {
    const button = screen.getByRole("button", { name: "Use " + label + " theme", exact: true });
    await expect.element(button).toBeVisible();
    await button.click();
    expect(localStorage.getItem("t3code:theme")).toBe(id);
    expect(document.documentElement.dataset.themeId).toBe(id === "system" ? undefined : id);
    expect(readAppliedThemeCss().length > 0).toBe(id === "z3-aurora-sky");
  }
});

it("keeps an editable Aurora Sky import and its saved halves independent of the preset", async () => {
  const legacy = { ...getThemeDefinition("z3-aurora-sky"), id: "aurora-sky" };
  localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify([legacy]));
  localStorage.setItem("t3code:theme", "dark");
  localStorage.setItem("t3code:theme-appearance-mode", "system");
  localStorage.setItem(
    "t3code:theme-halves:v1",
    JSON.stringify({ light: legacy.id, dark: legacy.id }),
  );
  invalidateCustomThemes();
  refreshTheme();
  await using screen = await render(<Library />);
  await expect.element(screen.getByRole("button", { name: "Edit Aurora Sky" })).toBeVisible();
  expect(document.documentElement.dataset.themeId).toBe(legacy.id);
  expect(readAppliedThemeCss()).toContain("data:image/png");
});
