import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { applyThemePalette } from "../../themePalette";
import { render } from "../../../test/render";
import { SidebarProvider, SidebarTrigger } from "../ui/sidebar";
import { SidebarChromeFooter, SidebarChromeHeader } from "./SidebarChrome";

const chromeState = vi.hoisted(() => ({
  stageLabel: "Dev",
  identificationMode: "pill" as "pill" | "artwork" | "none",
  pathname: "/",
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) => (
    <a href="/" {...props}>
      {children}
    </a>
  ),
  useLocation: (opts?: { select?: (location: { pathname: string }) => unknown }) =>
    opts?.select
      ? opts.select({ pathname: chromeState.pathname })
      : { pathname: chromeState.pathname },
  useNavigate: () => chromeState.navigate,
}));

vi.mock("../SidebarStageBackdrop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../SidebarStageBackdrop")>()),
  useEnvironmentStageLabel: () => chromeState.stageLabel,
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useEnvironmentIdentificationMode: () => chromeState.identificationMode,
}));

vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useIssuesSupported: () => true,
  usePullRequestsSupported: () => true,
}));

vi.mock("./SidebarThreadUndoNotice", () => ({ SidebarThreadUndoNotice: () => null }));
vi.mock("./SidebarHostPressureWarning", () => ({ SidebarHostPressureWarning: () => null }));
vi.mock("./SidebarProviderUpdatePill", () => ({
  SidebarProviderUpdatePill: () => <div data-testid="sidebar-provider-update-pill" />,
}));
vi.mock("./SidebarUpdatePill", () => ({
  SidebarUpdateArchitectureWarning: () => <div data-testid="sidebar-update-arch-warning" />,
  SidebarUpdatePill: () => <button type="button" data-testid="sidebar-update-pill" />,
}));

describe("SidebarChrome", () => {
  it.each(["en", "zh"])("keeps the light Aurora Sky header legible in %s", async (locale) => {
    await page.viewport(1280, 800);
    chromeState.stageLabel = "Nightly";
    chromeState.identificationMode = "pill";
    document.documentElement.classList.remove("dark");
    applyThemePalette("z3-aurora-sky", "light");
    await using screen = await render(
      <SidebarProvider>
        <div data-sidebar-control="">
          <SidebarTrigger />
        </div>
        <div data-slot="sidebar">
          <div data-slot="sidebar-inner">
            <SidebarChromeHeader isElectron />
          </div>
        </div>
      </SidebarProvider>,
      { locale },
    );
    const header = screen.container.querySelector('[data-slot="sidebar-inner"]')!;
    expect(getComputedStyle(header).backgroundImage).toContain("data:image/svg+xml");
    expect(
      getComputedStyle(header.querySelector('[data-environment-identification="pill"]')!).display,
    ).not.toBe("none");
    expect(getComputedStyle(header.querySelector("a")!).color).toBe("rgb(255, 255, 255)");
    const buttons = screen.container.querySelectorAll("button");
    expect(buttons).toHaveLength(4);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    for (const button of buttons) {
      expect(getComputedStyle(button).color).toBe("rgba(255, 255, 255, 0.9)");
    }
    await userEvent.click(buttons[0]!);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(getComputedStyle(buttons[0]!).color).not.toBe("rgba(255, 255, 255, 0.9)");
  });

  it("hides the Dev pill badge in the sidebar header while keeping Nightly pills", async () => {
    chromeState.stageLabel = "Dev";
    chromeState.identificationMode = "pill";

    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeHeader isElectron={false} />
      </SidebarProvider>,
    );
    expect(screen.container.querySelector('[data-environment-identification="pill"]')).toBeNull();

    chromeState.stageLabel = "Nightly";
    await screen.rerender(
      <SidebarProvider>
        <SidebarChromeHeader key="nightly" isElectron={false} />
      </SidebarProvider>,
    );
    const nightlyPill = screen.container.querySelector('[data-environment-identification="pill"]');
    expect(nightlyPill?.textContent).toBe("Nightly");
  });

  it("highlights active footer utility icons without a focus ring after pointer click", async () => {
    chromeState.pathname = "/scheduled-tasks";
    chromeState.navigate.mockReset();
    window.localStorage.removeItem("t3.linearIssues.preferences");

    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeFooter />
      </SidebarProvider>,
    );

    const scheduledBtn = screen
      .getByRole("button", { name: "Scheduled tasks" })
      .element() as HTMLButtonElement;
    const linearBtn = screen.getByRole("button", { name: "Linear" }).element() as HTMLButtonElement;

    expect(scheduledBtn.dataset.active).toBe("true");
    expect(scheduledBtn.getAttribute("aria-current")).toBe("page");
    expect(scheduledBtn.className).toContain("focus-visible:ring-0");
    expect(scheduledBtn.className).not.toMatch(/focus-visible:ring-[12]/);
    expect(linearBtn.dataset.active).toBe("false");

    await userEvent.click(linearBtn);
    expect(chromeState.navigate).toHaveBeenCalledWith({
      to: "/issues",
      search: { who: "assigned", status: "open" },
    });
    expect(document.activeElement).not.toBe(linearBtn);
  });

  it("renders Linear in the sidebar footer, marks it active on /issues, and hides inbox, old Issues, and update controls", async () => {
    chromeState.pathname = "/issues";
    window.localStorage.removeItem("t3code:hidden-navigation-entries:v1");

    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeFooter />
      </SidebarProvider>,
    );

    const linearBtn = screen.getByRole("button", { name: "Linear" }).element() as HTMLButtonElement;
    expect(linearBtn.dataset.active).toBe("true");
    expect(linearBtn.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "Pull requests" }).element()).toBeTruthy();
    expect(screen.container.querySelector('button[aria-label="Issues"]')).toBeNull();
    expect(screen.container.querySelector('button[aria-label="Needs your attention"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="sidebar-update-pill"]')).toBeNull();
    expect(
      screen.container.querySelector('[data-testid="sidebar-provider-update-pill"]'),
    ).toBeNull();
    expect(
      screen.container.querySelector('[data-testid="sidebar-update-arch-warning"]'),
    ).toBeNull();
  });
});
