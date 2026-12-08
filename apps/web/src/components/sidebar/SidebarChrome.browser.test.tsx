import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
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

    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeFooter />
      </SidebarProvider>,
    );

    const scheduledBtn = screen
      .getByRole("button", { name: "Scheduled tasks" })
      .element() as HTMLButtonElement;
    const attentionBtn = screen
      .getByRole("button", { name: "Needs your attention" })
      .element() as HTMLButtonElement;

    expect(scheduledBtn.dataset.active).toBe("true");
    expect(scheduledBtn.getAttribute("aria-current")).toBe("page");
    expect(scheduledBtn.className).toContain("focus-visible:ring-0");
    expect(scheduledBtn.className).not.toMatch(/focus-visible:ring-[12]/);
    expect(attentionBtn.dataset.active).toBe("false");

    await userEvent.click(attentionBtn);
    expect(chromeState.navigate).toHaveBeenCalledWith({ to: "/attention" });
    expect(document.activeElement).not.toBe(attentionBtn);
  });

  it("never renders the Issues icon in the sidebar footer even when issues are supported", async () => {
    chromeState.pathname = "/";
    window.localStorage.removeItem("t3code:hidden-navigation-entries:v1");

    await using screen = await render(
      <SidebarProvider>
        <SidebarChromeFooter />
      </SidebarProvider>,
    );

    expect(screen.getByRole("button", { name: "Pull requests" }).element()).toBeTruthy();
    expect(screen.container.querySelector('button[aria-label="Issues"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="sidebar-update-pill"]')).toBeNull();
    expect(
      screen.container.querySelector('[data-testid="sidebar-provider-update-pill"]'),
    ).toBeNull();
    expect(
      screen.container.querySelector('[data-testid="sidebar-update-arch-warning"]'),
    ).toBeNull();
  });
});
