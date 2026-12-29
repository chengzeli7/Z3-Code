import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { createRef } from "react";
import "~/index.css";

import {
  DEFAULT_GUAGUA_AVATAR_PRESET,
  GUAGUA_AVATAR_STORAGE_KEY,
  useGuaguaAvatarStore,
} from "../../guaguaAvatarStore";
import { render } from "../../../test/render";
import { SidebarGuaguaEntry } from "../sidebar/SidebarGuaguaEntry";
import { AssistantTurnAvatar } from "./ChatAvatar";
import { BackgroundRelayRail } from "./BackgroundRelayRail";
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
      customName: null,
      customNameSyncedWithServer: false,
    });
  };
  clear();
  return { [Symbol.dispose]: clear };
}

describe("Guagua standalone console UI", () => {
  it("clears the single Marsk badge when a phone visits the latest completion", async () => {
    const thread = {
      id: GUAGUA_THREAD_ID,
      environmentId: ENV_ID,
      lastVisitedAt: "2026-12-01T11:00:00Z",
      latestRun: { status: "completed", completedAt: "2026-12-01T12:00:00Z" },
    } as EnvironmentThreadShell;
    await using screen = await render(
      <SidebarGuaguaEntry thread={thread} isActive={false} isWorking={false} onSelect={vi.fn()} />,
    );
    expect(screen.container.querySelector("[data-guagua-sidebar-entry]")).not.toBeNull();
    expect(screen.container.querySelector("[data-guagua-unread-badge]")?.textContent).toBe("1");
    await screen.rerender(
      <SidebarGuaguaEntry
        thread={{ ...thread, lastVisitedAt: "2026-12-01T12:00:00Z" }}
        isActive={false}
        isWorking={false}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.container.querySelector("[data-guagua-unread-badge]")).toBeNull();
  });

  it("renders a minimalist standalone sidebar entry that reflects custom display name", async () => {
    using _reset = resetAvatarStore();
    const onSelect = vi.fn();
    await using screen = await render(
      <SidebarGuaguaEntry isActive shortcutLabel="⌘0" onSelect={onSelect} />,
    );

    const entry = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-sidebar-entry="true"]',
    );
    expect(entry).not.toBeNull();
    expect(entry?.getAttribute("aria-current")).toBe("page");
    expect(entry?.querySelector('[data-guagua-avatar="true"]')).not.toBeNull();
    expect(entry?.querySelector("img")?.src).toContain("xiaomi-headphones-still.webp");
    expect(entry?.textContent).toContain("Guagua");
    expect(entry?.getAttribute("aria-label")).toBe("Guagua (⌘0)");
    expect(entry?.querySelector('[data-guagua-shortcut-hint="true"]')).toBeNull();
    expect(entry?.querySelector('[data-guagua-unread-badge="true"]')).toBeNull();

    useGuaguaAvatarStore.getState().setCustomName("老黄");
    await expect.element(screen.getByRole("button", { name: "老黄 (⌘0)" })).toBeInTheDocument();
    expect(entry?.textContent).toContain("老黄");

    useGuaguaAvatarStore.getState().setCustomName(null);
    await expect.element(screen.getByRole("button", { name: "Guagua (⌘0)" })).toBeInTheDocument();

    await screen.rerender(
      <SidebarGuaguaEntry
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

  it("renders a silent top-right inbox button whose label follows custom display name", async () => {
    using _reset = resetAvatarStore();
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
    expect(toggle?.getAttribute("aria-label")).toBe("Guagua ops log & profile");
    // Only the SVG icon—no unread pill, dot, or number.
    expect(toggle?.textContent?.trim()).toBe("");

    useGuaguaAvatarStore.getState().setCustomName("Jarvis");
    await expect
      .element(screen.getByRole("button", { name: "Jarvis ops log & profile" }))
      .toBeInTheDocument();

    toggle?.click();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("renders the two-tab Guagua details popover with 5 presets and custom name editor", async () => {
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

    // Switch to Profile tab and inspect all 5 presets in order + custom name input.
    const avatarTab = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-details-tab="avatar"]',
    );
    avatarTab?.click();
    await expect.element(screen.getByRole("button", { name: "Dynamic" })).toBeInTheDocument();

    expect(
      screen.container.querySelector(
        '[data-guagua-details-panel="avatar"] [data-guagua-model-badge="true"]',
      ),
    ).not.toBeNull();
    const buttons = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>("[data-guagua-avatar-preset]"),
    );
    expect(buttons.map((button) => button.dataset.guaguaAvatarPreset)).toEqual([
      "xiaomi-headphones",
      "xiaomi-coffee",
      "xiaomi-wink",
      "xiaomi-blush",
      "xiaomi-arms",
    ]);
    const selected = () =>
      buttons.filter((button) => button.getAttribute("aria-pressed") === "true");
    const dynamic = screen.getByRole("button", { name: "Dynamic" });
    await expect.element(dynamic).toHaveAttribute("aria-pressed", "true");
    expect(selected()).toHaveLength(0);
    for (const button of buttons) {
      const image = button.querySelector("img")!;
      await image.decode();
      expect([image.naturalWidth, image.naturalHeight]).toEqual([256, 256]);
      expect(image.src).toContain(button.dataset.guaguaAvatarPreset + ".webp");
      expect(getComputedStyle(image).objectFit).toBe("contain");
      expect(image.closest("picture")?.querySelector("source")?.srcset).toContain("-still");
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const alpha = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[3];
      expect([alpha(0, 0), alpha(255, 0), alpha(0, 255), alpha(255, 255)]).toEqual([0, 0, 0, 0]);
      expect(alpha(128, 118)).toBe(255);
      if (button.dataset.guaguaAvatarPreset === "xiaomi-coffee") {
        expect(alpha(173, 206)).toBe(255);
        expect(alpha(122, 228)).toBe(255);
      }
      await screen.getByRole("button", { name: button.getAttribute("aria-label")! }).click();
      expect(selected()).toEqual([button]);
      expect(useGuaguaAvatarStore.getState().preset).toBe(button.dataset.guaguaAvatarPreset);
      expect(screen.container.querySelector("[data-guagua-avatar] img")?.getAttribute("src")).toBe(
        image.getAttribute("src"),
      );
    }
    await expect.element(dynamic).toHaveAttribute("aria-pressed", "false");
    await dynamic.click();
    expect(useGuaguaAvatarStore.getState().preset).toBe("xiaomi-dynamic");
    expect(selected()).toHaveLength(0);
    const uploadTile = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-avatar-upload-tile="true"]',
    );
    expect(uploadTile).not.toBeNull();
    expect(uploadTile?.textContent).toContain("Upload");
    // Plan B: removed Reset button, duplicate top upload button, and preset subtitle text.
    expect(screen.container.querySelector('[data-guagua-name-reset="true"]')).toBeNull();
    expect(screen.container.querySelector('[data-guagua-avatar-upload-button="true"]')).toBeNull();
    const avatarPanelText =
      screen.container.querySelector('[data-guagua-details-panel="avatar"]')?.textContent ?? "";
    expect(avatarPanelText).not.toContain("Kurisu");
    expect(avatarPanelText).not.toContain("Upload image");

    // Upload tile triggers the hidden file input and highlights when a custom image is active.
    const fileInput = screen.container.querySelector<HTMLInputElement>(
      '[data-guagua-avatar-file-input="true"]',
    )!;
    const clickSpy = vi.spyOn(fileInput, "click").mockImplementation(() => {});
    uploadTile?.click();
    expect(clickSpy).toHaveBeenCalledTimes(1);
    clickSpy.mockRestore();

    useGuaguaAvatarStore
      .getState()
      .setCustomImage(
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+XioAAAAASUVORK5CYII=",
      );
    await expect
      .element(screen.getByRole("button", { name: "Upload custom image" }))
      .toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: "Kurisu · Headphones" }).click();
    expect(useGuaguaAvatarStore.getState().customImage).toBeNull();
    expect(useGuaguaAvatarStore.getState().preset).toBe("xiaomi-headphones");

    // Name input: IME composing Enter must not commit, normal Enter commits, clearing restores default.
    const nameInput = screen.container.querySelector<HTMLInputElement>(
      '[data-guagua-name-input="true"]',
    )!;
    expect(nameInput).not.toBeNull();
    expect(nameInput.placeholder).toBe("Guagua");
    expect(screen.container.querySelector('[data-guagua-name-reset="true"]')).toBeNull();

    await screen.getByLabelText("Display name").fill("马斯克助理");
    nameInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
    );
    expect(useGuaguaAvatarStore.getState().customName).toBeNull();

    nameInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true }),
    );
    expect(useGuaguaAvatarStore.getState().customName).toBe("马斯克助理");
    await expect
      .element(screen.getByRole("dialog", { name: "马斯克助理 details" }))
      .toBeInTheDocument();
    // Plan B: no Reset button even after setting a custom name.
    expect(screen.container.querySelector('[data-guagua-name-reset="true"]')).toBeNull();

    // Clearing the input and pressing Enter restores the default name.
    await screen.getByLabelText("Display name").fill("");
    nameInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true }),
    );
    expect(useGuaguaAvatarStore.getState().customName).toBeNull();
    await expect
      .element(screen.getByRole("dialog", { name: "Guagua details" }))
      .toBeInTheDocument();

    // Blur auto-saves typed name, and Escape during edit reverts draft without closing popover.
    await screen.getByLabelText("Display name").fill("老黄管家");
    nameInput.blur();
    await expect
      .element(screen.getByRole("dialog", { name: "老黄管家 details" }))
      .toBeInTheDocument();
    expect(useGuaguaAvatarStore.getState().customName).toBe("老黄管家");

    await screen.getByLabelText("Display name").fill("临时草稿");
    nameInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: false,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(useGuaguaAvatarStore.getState().customName).toBe("老黄管家");
    expect(onClose).toHaveBeenCalledTimes(1);

    // Outside pointerdown during active IME composition must not persist unconfirmed pinyin.
    nameInput.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await screen.getByLabelText("Display name").fill("masike");
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(useGuaguaAvatarStore.getState().customName).toBe("老黄管家");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("loads the default avatar for retired IDs and preserves custom images and names", async () => {
    using _reset = resetAvatarStore();
    const restore = async (preset: string, customImage: string | null) => {
      window.localStorage.setItem(
        GUAGUA_AVATAR_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          state: { preset, customImage, customName: "Marsk", customNameSyncedWithServer: true },
        }),
      );
      await useGuaguaAvatarStore.persist.rehydrate();
      expect(useGuaguaAvatarStore.getState()).toMatchObject({
        preset: "xiaomi-dynamic",
        customImage,
        customName: "Marsk",
        customNameSyncedWithServer: true,
      });
    };
    for (const id of [
      "arctic-fox",
      "dachshund",
      "ragdoll",
      "samoyed",
      "altman",
      "jensen",
      "musk",
      "tibo",
      "trump",
      "claude56_01",
      "claude56_02",
      "claude56_03",
      "claude56_04",
      "claude56_05",
    ]) {
      useGuaguaAvatarStore.getState().setPreset("xiaomi-arms");
      await restore(id, null);
      await using screen = await render(
        <SidebarGuaguaEntry isActive shortcutLabel="⌘0" onSelect={() => {}} />,
      );
      const image = screen.container.querySelector<HTMLImageElement>("[data-guagua-avatar] img")!;
      await image.decode();
      expect(image.src).toContain("xiaomi-headphones-still.webp");
      expect(image.naturalWidth).toBe(256);
      expect(screen.container.textContent).toContain("Marsk");
    }
    await restore(
      "claude56_05",
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+XioAAAAASUVORK5CYII=",
    );
    await using screen = await render(
      <SidebarGuaguaEntry isActive shortcutLabel="⌘0" onSelect={() => {}} />,
    );
    const image = screen.container.querySelector<HTMLImageElement>("[data-guagua-avatar] img")!;
    await image.decode();
    expect(image.naturalWidth).toBe(1);
    expect(screen.container.textContent).toContain("Marsk");
  });

  it("falls back to localized Chinese default name (呱呱) and Chinese portrait labels in zh locale", async () => {
    using _reset = resetAvatarStore();
    window.localStorage.setItem(
      GUAGUA_AVATAR_STORAGE_KEY,
      JSON.stringify({ state: { preset: "claude56_03" }, version: 1 }),
    );
    await useGuaguaAvatarStore.persist.rehydrate();
    await using screen = await render(
      <>
        <SidebarGuaguaEntry isActive shortcutLabel="⌘0" onSelect={() => {}} />
        <GuaguaDetailsPopover
          primaryEnvironmentId={ENV_ID}
          primaryThreadId={GUAGUA_THREAD_ID}
          timestampFormat="24-hour"
          initialTab="avatar"
          opsThreadsOverride={[]}
          onOpenThread={() => {}}
          onClose={() => {}}
        />
      </>,
      { locale: "zh" },
    );

    expect(
      screen.container.querySelector('[data-guagua-sidebar-entry="true"]')?.textContent,
    ).toContain("呱呱");
    expect(
      screen.container.querySelector<HTMLInputElement>('[data-guagua-name-input="true"]')
        ?.placeholder,
    ).toBe("呱呱");
    const dynamic = screen.getByRole("button", { name: "动态" });
    await expect.element(dynamic).toHaveAttribute("aria-pressed", "true");
    const portraits = screen.container.querySelectorAll<HTMLImageElement>(
      "[data-guagua-avatar] img",
    );
    expect(portraits).toHaveLength(2);
    await expect.poll(() => portraits[1]?.src).toContain("xiaomi-headphones.webp");
    expect(portraits[0]?.src).toContain("xiaomi-headphones-still.webp");
    for (const image of portraits) {
      await image.decode();
      expect(image.naturalWidth).toBe(256);
    }
    for (const label of ["戴耳机", "喝咖啡", "眨眼", "脸红", "抱臂"]) {
      await expect
        .element(screen.getByRole("button", { name: "红莉栖 · " + label }))
        .toBeInTheDocument();
    }
    expect(
      screen.container.querySelector('[data-guagua-avatar-upload-tile="true"]')?.textContent,
    ).toContain("上传");
    expect(
      screen.container.querySelector('[data-guagua-details-panel="avatar"]')?.textContent ?? "",
    ).not.toContain("红莉栖");
  });

  it("hides the Z3 Dot project prefix and renders Guagua avatar and custom name in ChatHeader", async () => {
    using _reset = resetAvatarStore();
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
    expect(screen.container.textContent).toContain("Guagua");
    expect(screen.container.querySelector('[data-guagua-avatar="true"]')).not.toBeNull();
    expect(
      screen.container.querySelector<HTMLImageElement>("[data-guagua-avatar] img")?.src,
    ).toContain("xiaomi-headphones-still.webp");

    useGuaguaAvatarStore.getState().setCustomName("大老板");
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for 大老板" }))
      .toBeInTheDocument();
    expect(screen.container.textContent).toContain("大老板");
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

  it("reserves details height only for an expanded nonempty manager inbox", async () => {
    const anchorRef = createRef<Element>();
    const handle = PopoverCreateHandle();
    const at = "2026-12-08T02:00:00.000Z";
    const show = (collapsed: boolean, runId?: string) => (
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
        <BackgroundRelayRail
          environmentId={ENV_ID}
          timestampFormat="24-hour"
          focus="inbox"
          mode="inline"
          collapsed={collapsed}
          canAnswer
          onToggleCollapsed={vi.fn()}
          onAnswerQuestion={vi.fn()}
          onBringToChat={vi.fn()}
          onOpenThread={vi.fn()}
          snapshot={{
            workflows: [],
            questions: [],
            runs: runId
              ? [
                  {
                    runId,
                    workflow: "guagua-feishu-topic",
                    version: 8,
                    title: "Reply",
                    status: "running",
                    detail: null,
                    result: null,
                    pauses: 0,
                    retired: false,
                    resumesAt: null,
                    parentRunId: null,
                    parentStep: null,
                    startedAt: at,
                    updatedAt: at,
                    endedAt: null,
                    tags: ["feishu:stage:drafting"],
                  },
                ]
              : [],
          }}
          renderLayout={(belowCard, belowCardExpanded) => (
            <ThreadDetailsCard
              threadRef={{ environmentId: ENV_ID, threadId: GUAGUA_THREAD_ID }}
              anchor={anchorRef}
              handle={handle}
              contentKey="manager-inbox"
              belowCard={belowCard}
              belowCardExpanded={belowCardExpanded}
            >
              {() => <div>Details</div>}
            </ThreadDetailsCard>
          )}
        />
      </ChatCanvasContext>
    );
    await using screen = await render(show(false));
    const height = () =>
      screen.container.querySelector<HTMLElement>("[data-thread-details-card]")?.style.maxHeight;
    expect(height()).toBe("800px");
    await screen.rerender(show(false, "first"));
    expect(height()).toBe("352px");
    await screen.rerender(show(true, "first"));
    expect(height()).toBe("800px");
    await screen.rerender(show(true, "second"));
    expect(height()).toBe("352px");
    await screen.rerender(show(true));
    expect(height()).toBe("800px");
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

it("keeps live and failed ops visible while folding completed batches with navigable details", async () => {
  const onOpenThread = vi.fn();
  const now = Date.parse("2026-12-29T12:34:56");
  vi.setSystemTime(now);
  using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
  const items = ["a", "b", "c", "d", "e"].map((id, i) => ({
    environmentId: ENV_ID,
    id: ThreadId.make(id),
    title: i ? "台账同步 · T452 · 1 条" : "台账跟进",
    updatedAt: new Date(now - i * 1000).toISOString(),
    state: ([null, null, "running", "approval_pending", "failed"] as const)[i] ?? null,
  }));
  await using screen = await render(
    <GuaguaDetailsPopover
      primaryEnvironmentId={ENV_ID}
      primaryThreadId={GUAGUA_THREAD_ID}
      timestampFormat="24-hour"
      opsThreadsOverride={items}
      onOpenThread={onOpenThread}
      onClose={vi.fn()}
    />,
    { locale: "zh" },
  );
  const root = screen.container;
  const visible = () =>
    [...root.querySelectorAll("[data-guagua-ops-thread]")].map((el) =>
      el.getAttribute("data-guagua-ops-thread"),
    );
  expect(visible()).toEqual(["c", "d", "e"]);
  const summary = root.querySelector<HTMLButtonElement>('[data-ops-group="ledger"] > button')!;
  expect(summary.textContent).toContain("今日 2 次");
  summary.click();
  await vi.waitFor(() => expect(visible()).toEqual(["c", "d", "e", "a", "b"]));
  root.querySelector<HTMLButtonElement>('[data-guagua-ops-thread="b"]')!.click();
  expect(onOpenThread).toHaveBeenCalledWith("b", ENV_ID);
});
