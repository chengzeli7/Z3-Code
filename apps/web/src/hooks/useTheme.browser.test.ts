import { describe, expect, it, vi } from "vite-plus/test";

class FakeMediaQueryList extends EventTarget {
  constructor(public matches: boolean) {
    super();
  }
  media = "(prefers-color-scheme: dark)";
  flip(matches: boolean) {
    this.matches = matches;
    this.dispatchEvent(new Event("change"));
  }
}

const realMatchMedia = window.matchMedia;

async function loadThemeModuleWithSystemDark(systemDark: boolean) {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
  const mq = new FakeMediaQueryList(systemDark);
  window.matchMedia = ((query: string) =>
    query === mq.media ? mq : realMatchMedia.call(window, query)) as typeof window.matchMedia;
  vi.resetModules();
  const theme = await import("./useTheme");
  return {
    mq,
    theme,
    [Symbol.dispose]: () => {
      window.matchMedia = realMatchMedia;
    },
  };
}

describe("system appearance before the first subscriber", () => {
  it.each([
    { from: true, to: false, appearance: "light" },
    { from: false, to: true, appearance: "dark" },
  ] as const)(
    "a change before the first subscription is applied once it subscribes ($appearance)",
    async ({ from, to, appearance }) => {
      using system = await loadThemeModuleWithSystemDark(from);
      const { mq, theme } = system;
      expect(theme.getThemeSnapshot().theme).toBe("z3-aurora-sky");
      expect(document.documentElement.dataset.themeId).toBe("z3-aurora-sky");
      expect(document.documentElement.classList.contains("dark")).toBe(from);

      mq.flip(to);
      const unsubscribe = theme.subscribeRenderedAppearance(() => {});

      expect(document.documentElement.classList.contains("dark")).toBe(to);
      expect(theme.getRenderedAppearance()).toBe(appearance);
      const chat = document.createElement("div");
      chat.dataset.chatColumn = "";
      document.body.append(chat);
      try {
        expect(getComputedStyle(chat).backgroundColor).toBe(
          to ? "rgb(10, 10, 10)" : "rgb(252, 252, 252)",
        );
        expect(getComputedStyle(chat, "::before").backgroundImage).toContain("data:image/png");
      } finally {
        chat.remove();
        unsubscribe();
      }
    },
  );
});

it.each(["system", "light", "dark", "ocean", "ember", "my-theme"])(
  "restores an explicit %s choice when reading persisted preferences",
  async (choice) => {
    localStorage.clear();
    localStorage.setItem("t3code:theme", choice);
    localStorage.setItem(
      "t3code:themes:v1",
      JSON.stringify([
        { id: "my-theme", label: "My Theme", appearance: "dark", colors: { canvas: "#010203" } },
      ]),
    );
    const theme = await import("./useTheme");
    const { invalidateCustomThemes } = await import("../themePalette");
    invalidateCustomThemes();
    expect(theme.readThemePreference()).toBe(choice);
    theme.refreshTheme();
    expect(theme.getThemeSnapshot().theme).toBe(choice);
    expect(localStorage.getItem("t3code:theme")).toBe(choice);
    localStorage.clear();
  },
);
