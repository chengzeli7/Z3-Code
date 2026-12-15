import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { createRef } from "react";

import {
  DEFAULT_GUAGUA_AVATAR_PRESET,
  GUAGUA_AVATAR_STORAGE_KEY,
  useGuaguaAvatarStore,
} from "../../guaguaAvatarStore";
import { render } from "../../../test/render";
import { SidebarGuaguaEntry } from "../sidebar/SidebarGuaguaEntry";
import { AssistantTurnAvatar } from "./ChatAvatar";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { ChatHeader } from "./ChatHeader";
import { GuaguaDetailsPopover } from "./GuaguaDetailsPopover";
import { PanelLayoutControls } from "./PanelLayoutControls";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { PopoverCreateHandle } from "../ui/popover";

const ENV_ID = EnvironmentId.make("local");
const GUAGUA_THREAD_ID = ThreadId.make("mcp:launch:guagua-main");

function resetAvatarStore(): Disposable {
  const clear = () => {
    window.localStorage.removeItem(GUAGUA_AVATAR_STORAGE_KEY);
    useGuaguaAvatarStore.setState({
      preset: DEFAULT_GUAGUA_AVATAR_PRESET,
      customImage: null,
    });
  };
  clear();
  return { [Symbol.dispose]: clear };
}

describe("Guagua standalone console UI", () => {
  it("renders a minimalist standalone sidebar entry with avatar, title, and Cmd+0 hint only", async () => {
    using _reset = resetAvatarStore();
    const onSelect = vi.fn();
    await using screen = await render(
      <SidebarGuaguaEntry title="呱呱" isActive shortcutLabel="⌘0" onSelect={onSelect} />,
    );

    const entry = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-sidebar-entry="true"]',
    );
    expect(entry).not.toBeNull();
    expect(entry?.getAttribute("aria-current")).toBe("page");
    expect(entry?.querySelector('[data-guagua-avatar="true"]')).not.toBeNull();
    expect(entry?.textContent).toContain("呱呱");
    expect(entry?.querySelector('[data-guagua-shortcut-hint="true"]')).toBeNull();
    expect(entry?.querySelector('[data-guagua-unread-badge="true"]')).toBeNull();

    await screen.rerender(
      <SidebarGuaguaEntry
        title="呱呱"
        isActive={false}
        shortcutLabel="⌘0"
        unreadCount={3}
        onSelect={onSelect}
      />,
    );
    expect(screen.container.querySelector('[data-guagua-unread-badge="true"]')?.textContent).toBe(
      "3",
    );
    // No pending badge, no PR badge, no ops foldout.
    expect(entry?.querySelector('[data-guagua-sidebar-badge="true"]')).toBeNull();

    entry?.click();
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("renders a silent top-right inbox button with zero badges or dots", async () => {
    const onToggle = vi.fn();
    await using screen = await render(
      <PanelLayoutControls
        showBackgroundRelayControl
        backgroundRelayOpen={false}
        onToggleBackgroundRelay={onToggle}
        terminalAvailable
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        rightPanelAvailable
        rightPanelOpen={false}
        rightPanelShortcutLabel={null}
        onToggleTerminal={() => {}}
        onToggleThreadPanel={() => {}}
        onToggleRightPanel={() => {}}
      />,
    );

    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-details-toggle="true"]',
    );
    expect(toggle).not.toBeNull();
    // Only the SVG icon—no unread pill, dot, or number.
    expect(toggle?.textContent?.trim()).toBe("");
    toggle?.click();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("renders the two-tab silent Guagua details popover with ops log and avatar presets", async () => {
    using _reset = resetAvatarStore();
    const onOpenThread = vi.fn();
    const onClose = vi.fn();
    await using screen = await render(
      <GuaguaDetailsPopover
        primaryEnvironmentId={ENV_ID}
        primaryThreadId={GUAGUA_THREAD_ID}
        timestampFormat="24-hour"
        previewBrand="gemini"
        opsThreadsOverride={[
          {
            environmentId: ENV_ID,
            id: ThreadId.make("ops-noon"),
            title: "呱呱工作日午间换脑（13:00）",
            updatedAt: "2026-12-10T05:00:00.000Z",
          },
          {
            environmentId: EnvironmentId.make("air"),
            id: ThreadId.make("ops-air"),
            title: "远程 Air 巡检",
            updatedAt: "2026-12-10T05:30:00.000Z",
            environmentLabel: "Air",
          },
        ]}
        onOpenThread={onOpenThread}
        onClose={onClose}
      />,
    );

    const tabs = screen.container.querySelectorAll('[role="tab"]');
    expect(tabs.length).toBe(2);
    expect(screen.container.querySelector('[data-guagua-details-panel="ops"]')).not.toBeNull();

    // Clicking an ops thread navigates directly and closes the popover.
    const airBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-ops-thread="ops-air"]',
    );
    expect(airBtn?.textContent).toContain("远程 Air 巡检");
    expect(airBtn?.textContent).toContain("Air");
    airBtn?.click();
    expect(onOpenThread).toHaveBeenCalledWith(ThreadId.make("ops-air"), EnvironmentId.make("air"));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Switch to Avatar tab and pick the Samoyed preset.
    const avatarTab = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-details-tab="avatar"]',
    );
    avatarTab?.click();
    await expect.element(screen.getByRole("button", { name: "White Samoyed" })).toBeInTheDocument();

    expect(
      screen.container.querySelector(
        '[data-guagua-details-panel="avatar"] [data-guagua-model-badge="true"]',
      ),
    ).not.toBeNull();
    expect(screen.container.querySelectorAll("[data-guagua-avatar-preset]").length).toBe(7);
    expect(
      Array.from(screen.container.querySelectorAll<HTMLElement>("[data-guagua-avatar-preset]")).map(
        (el) => el.dataset.guaguaAvatarPreset,
      ),
    ).toEqual([
      "dachshund",
      "samoyed",
      "ragdoll",
      "shiba",
      "silver-cat",
      "arctic-fox",
      "border-collie",
    ]);
    expect(
      screen.container.querySelector('[data-guagua-avatar-upload-tile="true"]'),
    ).not.toBeNull();

    await screen.getByRole("button", { name: "White Samoyed" }).click();
    expect(useGuaguaAvatarStore.getState().preset).toBe("samoyed");
    expect(useGuaguaAvatarStore.getState().customImage).toBeNull();

    await screen.getByRole("button", { name: "Snow Arctic Fox" }).click();
    expect(useGuaguaAvatarStore.getState().preset).toBe("arctic-fox");
    expect(useGuaguaAvatarStore.getState().customImage).toBeNull();
  });

  it("hides the Z3 Dot project prefix and renders Guagua avatar in ChatHeader", async () => {
    const z3DotProject = {
      environmentId: ENV_ID,
      id: ProjectId.make("proj-z3-dot"),
      title: "Z3 Dot",
      workspaceRoot: "/Users/test/.z3-code-dot",
      scripts: [],
      isScratch: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never;

    await using screen = await render(
      <ChatHeader
        activeThreadEnvironmentId={ENV_ID}
        activeThreadId={GUAGUA_THREAD_ID}
        activeThreadTitle="呱呱"
        isServerThread
        isGuaguaManager
        activeProject={z3DotProject}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />,
    );

    expect(screen.container.textContent).not.toContain("Z3 Dot");
    expect(screen.container.textContent).toContain("呱呱");
    expect(screen.container.querySelector('[data-guagua-avatar="true"]')).not.toBeNull();
  });

  it("renders Guagua avatar with dynamic bottom-right mini model badge on assistant turns", async () => {
    const runs = [
      {
        id: RunId.make("run-gemini"),
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        modelSelection: {
          provider: "antigravity",
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        },
      },
      {
        id: RunId.make("run-codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: {
          provider: "codex",
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.2-sol",
        },
      },
      {
        id: RunId.make("run-claude"),
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        modelSelection: {
          provider: "antigravity",
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "claude-opus-5-5",
        },
      },
    ] as never;

    await using screen = await render(
      <div data-chat-avatars-fit="true">
        <AssistantTurnAvatar
          environmentId={ENV_ID}
          runId={RunId.make("run-gemini")}
          runs={runs}
          isGuaguaManager
        />
        <AssistantTurnAvatar
          environmentId={ENV_ID}
          runId={RunId.make("run-codex")}
          runs={runs}
          isGuaguaManager
        />
        <AssistantTurnAvatar
          environmentId={ENV_ID}
          runId={RunId.make("run-claude")}
          runs={runs}
          isGuaguaManager
        />
        <AssistantTurnAvatar
          environmentId={ENV_ID}
          runId={RunId.make("run-codex")}
          runs={runs}
          isGuaguaManager={false}
        />
      </div>,
    );

    const badges = Array.from(
      screen.container.querySelectorAll<HTMLElement>('[data-guagua-model-badge="true"]'),
    );
    expect(badges.map((el) => el.dataset.guaguaModelBrand)).toEqual(["gemini", "openai", "claude"]);
    // Normal thread assistant turn has no Guagua corner badge.
    expect(screen.container.querySelectorAll('[data-guagua-avatar="true"]').length).toBe(3);
  });

  it("places aboveCard (background activity) above the thread details card in the right rail", async () => {
    const anchorRef = createRef<Element>();
    const handle = PopoverCreateHandle();

    await using screen = await render(
      <ChatCanvasContext
        value={{
          container: { width: 1400, height: 900 },
          lane: { padding: 16, minChatWidth: 480 },
          layout: {
            chat: { left: 16, width: 800, insetStart: 0, insetEnd: 0 },
            htmlPreview: { left: 16, width: 800 },
            frame: null,
            overlapsChat: false,
            overlapsDetailsCard: false,
          },
          previewKey: null,
          preferredDetailsCard: { x: 1068, width: 320, right: 12, y: 16, height: 800 },
          detailsCardPlacement: { x: 1068, width: 320, right: 12, y: 16, height: 800 },
          detailsCardTopInset: 0,
          measureDetailsCard: () => {},
        }}
      >
        <ThreadDetailsCard
          threadRef={{ environmentId: ENV_ID, threadId: GUAGUA_THREAD_ID }}
          anchor={anchorRef}
          handle={handle}
          contentKey="guagua-test"
          aboveCard={<div data-testid="promoted-relay">Background activity</div>}
          aboveCardExpanded
        >
          {() => <div data-testid="lower-details">Partners & usage</div>}
        </ThreadDetailsCard>
      </ChatCanvasContext>,
    );

    const aside = screen.container.querySelector('[data-thread-details-panel="inline"]');
    const relay = aside?.querySelector('[data-testid="promoted-relay"]');
    const detailsCard = aside?.querySelector("[data-thread-details-card]");
    expect(relay).not.toBeNull();
    expect(detailsCard).not.toBeNull();
    // relay precedes detailsCard in DOM order.
    expect(
      Boolean(
        relay &&
        detailsCard &&
        relay.compareDocumentPosition(detailsCard) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });
});
