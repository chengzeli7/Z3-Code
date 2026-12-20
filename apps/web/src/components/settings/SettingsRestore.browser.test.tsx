import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { getThemeSnapshot, refreshTheme } from "../../hooks/useTheme";
import { useSettingsRestore } from "./SettingsPanels";

vi.mock(import("./useScopedSettings"), async (original) => {
  const { DEFAULT_UNIFIED_SETTINGS } = await import("@t3tools/contracts/settings");
  return {
    ...(await original()),
    useScopedSettings: (() => DEFAULT_UNIFIED_SETTINGS) as never,
    useUpdateScopedSettings: () => vi.fn(),
  };
});

vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({ dialogs: { confirm: async () => true } })) as never,
}));

function RestoreButton() {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore();
  return (
    <button type="button" disabled={changedSettingLabels.length === 0} onClick={restoreDefaults}>
      Restore
    </button>
  );
}

it("restores Aurora Sky, clears both halves and resumes system appearance", async () => {
  localStorage.clear();
  localStorage.setItem("t3code:theme", "system");
  localStorage.setItem("t3code:theme-appearance-mode", "light");
  localStorage.setItem("t3code:theme-halves:v1", JSON.stringify({ light: "ocean", dark: "ember" }));
  refreshTheme();
  try {
    await using screen = await render(<RestoreButton />);
    const button = screen.getByRole("button", { name: "Restore" });
    await button.click();
    await expect.element(button).toBeDisabled();
    expect(getThemeSnapshot()).toMatchObject({
      theme: "z3-aurora-sky",
      appearanceMode: "system",
      themeHalves: null,
    });
    expect(localStorage.getItem("t3code:theme-halves:v1")).toBeNull();
  } finally {
    localStorage.clear();
    refreshTheme();
  }
});
