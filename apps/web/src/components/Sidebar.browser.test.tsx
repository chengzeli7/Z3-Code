import appCss from "../index.css?inline";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as shelfHooks from "../state/olderSettledShelf";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  SourceControlProviderKind,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  ensureClientSettingsHydrated,
  getClientSettings,
} from "../hooks/useSettings";
import { LEGACY_THREAD_MUTE_STORAGE_KEY } from "../clientPersistenceStorage";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { I18nProvider } from "../i18n/I18nProvider";
import {
  readEnvironmentServerConfigLoaded,
  readThreadShell,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../state/entities";
import { projectFaviconUrlAtom } from "../state/assets";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { SidebarProjectFolderHeader } from "./sidebar/SidebarProjectFolderHeader";
import { isThreadMuted, setScheduledTaskMuted, setThreadMuted } from "../threadMuteStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { SharedTooltipProvider } from "./ui/shared-tooltip";
import { SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock("../state/assets", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useScratchProject", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  // The desktop defaults: holding Mod alone already matches a thread jump.
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
    { key: "mod+2", command: "thread.jump.2" },
    { key: "mod+shift+[", command: "thread.previous" },
  ]);
  return { ...(await original()), primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

function freshDrafts(stack: DisposableStack) {
  const previous = useComposerDraftStore.getState();
  stack.defer(() => useComposerDraftStore.setState(previous, true));
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  });
  return useComposerDraftStore.getState();
}

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("sidebar header new thread", () => {
  it.each([
    {
      name: "starts in the active thread's project on normal click",
      mode: "normal" as const,
      hasActiveThread: true,
      scopedProject: false,
      scratchAvailable: true,
      shift: false,
      expected: "active" as const,
    },
    {
      name: "starts in the active thread's project in boring sidebar",
      mode: "boring" as const,
      hasActiveThread: true,
      scopedProject: false,
      scratchAvailable: true,
      shift: false,
      expected: "active" as const,
    },
    {
      name: "starts in the single scoped sidebar project when no thread is open",
      mode: "normal" as const,
      hasActiveThread: false,
      scopedProject: true,
      scratchAvailable: true,
      shift: false,
      expected: "scoped" as const,
    },
    {
      name: "starts without a project when no thread or single filter is active",
      mode: "normal" as const,
      hasActiveThread: false,
      scopedProject: false,
      scratchAvailable: true,
      shift: false,
      expected: "scratch" as const,
    },
    {
      name: "falls back to the project picker when scratch is unavailable",
      mode: "normal" as const,
      hasActiveThread: false,
      scopedProject: false,
      scratchAvailable: false,
      shift: false,
      expected: "picker" as const,
    },
    {
      name: "opens the project picker on Shift+click",
      mode: "normal" as const,
      hasActiveThread: true,
      scopedProject: false,
      scratchAvailable: true,
      shift: true,
      expected: "picker" as const,
    },
  ])("$name", async (scenario) => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    const previousUi = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(previousUi, true));
    const activeProject = project("active");
    const idleProject = project("idle");
    const projects = [activeProject, idleProject];
    const idleProjectKey = deriveLogicalProjectKeyFromSettings(
      idleProject,
      selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
      { groupScratchProjects: true },
    );
    useUiStateStore.setState({
      sidebarProjectScopeKeys: scenario.scopedProject ? [idleProjectKey] : [],
    });
    const activeProjectRef = scopeProjectRef(activeProject.environmentId, activeProject.id);
    const idleProjectRef = scopeProjectRef(idleProject.environmentId, idleProject.id);
    const startThread = vi.fn().mockResolvedValue(null);
    const startScratchThread = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: scenario.hasActiveThread
        ? makeThreadFixture({
            id: ThreadId.make("thread-active"),
            environmentId: activeProject.environmentId,
            projectId: activeProject.id,
          })
        : null,
      defaultProjectRef: activeProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    vi.mocked(useScratchProject).mockReturnValue({
      scratchWorkspaceRootFor: () => (scenario.scratchAvailable ? "/scratch" : null),
      scratchEnvironmentId: () => (scenario.scratchAvailable ? activeProject.environmentId : null),
      openScratchProject: vi.fn().mockResolvedValue(null),
      startScratchThread,
    });
    vi.mocked(openCommandPalette).mockClear();
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "New thread", exact: true }), {
      modifiers: scenario.shift ? ["Shift"] : [],
    });

    if (scenario.expected === "picker") {
      expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
      expect(startThread).not.toHaveBeenCalled();
      expect(startScratchThread).not.toHaveBeenCalled();
    } else if (scenario.expected === "scratch") {
      expect(openCommandPalette).not.toHaveBeenCalled();
      expect(startThread).not.toHaveBeenCalled();
      expect(startScratchThread).toHaveBeenCalledExactlyOnceWith(activeProject.environmentId);
    } else {
      expect(openCommandPalette).not.toHaveBeenCalled();
      expect(startScratchThread).not.toHaveBeenCalled();
      expect(startThread).toHaveBeenCalledExactlyOnceWith(
        scenario.expected === "active" ? activeProjectRef : idleProjectRef,
      );
    }
  });
});

it("hides and restores an environment's threads and drafts from the project picker", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const ui = useUiStateStore.getState();
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => useUiStateStore.setState(ui, true));
  stack.defer(() => useComposerDraftStore.setState(drafts, true));
  useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });
  const local = project("web");
  const remote = { ...project("api"), environmentId: EnvironmentId.make("remote") };
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: local.environmentId, label: "Laptop" },
    { environmentId: remote.environmentId, label: "Studio" },
  ]);
  vi.mocked(useProjects).mockReturnValue([local, remote]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    threadShell(local.id, 0),
    { ...threadShell(remote.id, 1), environmentId: remote.environmentId },
  ]);
  stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());
  const draftId = DraftId.make("studio-draft");
  drafts.setProjectDraftThreadId(scopeProjectRef(remote.environmentId, remote.id), draftId, {
    threadId: ThreadId.make("studio-thread"),
  });
  drafts.setPrompt(draftId, "Unsent on Studio");

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const draft = screen.getByTestId("sidebar-draft-row");
  const remoteThread = screen.getByText("Thread 1").first();
  await expect.element(draft).toBeInTheDocument();
  await expect.element(remoteThread).toBeInTheDocument();
  await screen.getByRole("combobox", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: "All environments" }).click();
  await page.getByRole("checkbox", { name: "Studio" }).click();
  await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
  await expect.element(remoteThread).not.toBeInTheDocument();
  await expect.element(draft).not.toBeInTheDocument();
  await page.getByRole("checkbox", { name: "All environments" }).click();
  await expect.element(remoteThread).toBeInTheDocument();
  await expect.element(draft).toBeInTheDocument();
});

// regression: #38623 unsent drafts are listed above threads but mod+1..9 skipped them
describe("sidebar numbered jumps", () => {
  it("numbers the unsent draft at the top before the threads below it", async () => {
    using stack = new DisposableStack();
    const initial = freshDrafts(stack);
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const web = project("web");
    vi.mocked(useProjects).mockReturnValue([web]);
    const thread = threadShell(web.id, 0);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    const draftId = DraftId.make("unsent-draft");
    initial.setProjectDraftThreadId(scopeProjectRef(web.environmentId, web.id), draftId, {
      threadId: ThreadId.make("unsent-draft-thread"),
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    initial.setPrompt(draftId, "Unsent prompt");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const draftRow = screen.getByTestId("sidebar-draft-row");
    await expect.element(draftRow).toBeInTheDocument();
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await userEvent.keyboard("{Control>}");
    await expect.element(screen.getByText("Ctrl+1")).toBeVisible();
    await expect.element(draftRow.getByText("Ctrl+1")).toBeVisible();
    await expect.element(screen.getByText("Ctrl+2")).toBeVisible();
    await userEvent.keyboard("{/Control}");

    // Previous thread from the open thread steps up to the draft above it.
    await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}2{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).not.toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}1{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
  });
});

function threadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
}

it("counts only working rows and hides the work clock during long waits", async () => {
  using stack = new DisposableStack();
  freshDrafts(stack);
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });
  const web = project("Long waits");
  const now = "2026-01-01T12:00:00.000Z";
  vi.setSystemTime(now);
  stack.defer(() => vi.useRealTimers());
  const completedAt = "2026-01-01T00:00:00.000Z";
  const threads = ["active", "wait-a", "wait-b", "wait-c"].map((id) => {
    const active = id === "active";
    const startedAt = active ? now : completedAt;
    const runId = RunId.make(id);
    return makeThreadFixture({
      id: ThreadId.make(id),
      title: id,
      projectId: web.id,
      environmentId: web.environmentId,
      runtime: {
        status: active ? "running" : "idle",
        activeRunId: active ? runId : null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: null,
        updatedAt: startedAt,
      },
      latestRun: {
        runId,
        status: active ? "running" : "completed",
        requestedAt: startedAt,
        startedAt,
        completedAt: active ? null : completedAt,
        assistantMessageId: null,
      },
    });
  });
  vi.mocked(useProjects).mockReturnValue([web]);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const toggle = screen.getByTestId("sidebar-working-shelf-toggle");
  if (toggle.element().getAttribute("aria-expanded") !== "true") await userEvent.click(toggle);
  await expect.element(screen.getByText("wait-c", { exact: true })).toBeVisible();
  expect.soft(toggle.element().textContent).toMatch(/Working\s*1$/);
  const row = (id: string) => screen.container.querySelector(`[data-thread-item$=":${id}"]`);
  expect(row("active")?.querySelector("[aria-hidden] > .tabular-nums")).toBeTruthy();
  for (const id of ["wait-a", "wait-b", "wait-c"]) {
    expect(row(id)?.textContent).toContain("Waiting");
    expect.soft(row(id)?.querySelector("[aria-hidden] > .tabular-nums")).toBeNull();
  }
});

it.each([true, false])(
  "orders live threads ahead of ended threads with the Working section %s",
  async (workingShelfEnabled) => {
    using stack = new DisposableStack();
    freshDrafts(stack);
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarWorkingShelfEnabled: workingShelfEnabled,
    });
    const expansionKey = "t3code:sidebar:working-expanded";
    const previousExpansion = localStorage.getItem(expansionKey);
    localStorage.removeItem(expansionKey);
    stack.defer(() => {
      if (previousExpansion === null) localStorage.removeItem(expansionKey);
      else localStorage.setItem(expansionKey, previousExpansion);
    });
    const web = project("Sorted threads");
    const at = (minute: number) => `2026-01-01T10:0${minute}:00.000Z`;
    const shell = (id: string, overrides: Partial<EnvironmentThreadShell> = {}) =>
      makeThreadFixture({
        id: ThreadId.make(id),
        title: id,
        projectId: web.id,
        environmentId: web.environmentId,
        createdAt: at(0),
        ...overrides,
      });
    const firstPin = shell("first-pin", { pinnedAt: at(1), pinOrderKey: "g" });
    const secondPin = shell("second-pin", { pinnedAt: at(9), pinOrderKey: "t" });
    const running = shell("running", { latestUserAuthoredMessageAt: at(4) });
    const runtime = (status: "running" | "waiting" | "preparing" | "completed") => ({
      status,
      activeRunId: null,
      providerInstanceId: running.providerInstanceId,
      providerName: null,
      lastError: null,
      updatedAt: at(5),
    });
    const waiting = shell("waiting", {
      latestUserAuthoredMessageAt: at(2),
      runtime: runtime("waiting"),
    });
    const approval = shell("approval", {
      latestUserAuthoredMessageAt: at(3),
      hasPendingApprovals: true,
    });
    const newerReply = shell("newer-reply", {
      latestUserAuthoredMessageAt: at(1),
      latestConversationMessageAt: at(7),
    });
    const olderReply = shell("older-reply", {
      latestUserAuthoredMessageAt: at(6),
      latestConversationMessageAt: at(6),
      updatedAt: at(9),
    });
    const others = [secondPin, olderReply, waiting, newerReply, firstPin, approval];
    vi.mocked(useProjects).mockReturnValue([web]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      ...others,
      { ...running, runtime: runtime("running") },
    ]);
    const view = () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    );
    await using screen = await render(view());
    const rowIds = () =>
      [...screen.container.querySelectorAll("[data-thread-item]")].map((row) =>
        row.getAttribute("data-thread-item"),
      );
    const expectOrder = async (ids: string[]) =>
      vi.waitFor(() => expect(rowIds()).toEqual(ids.map((id) => `${web.environmentId}:${id}`)));
    await expectOrder([
      "first-pin",
      "second-pin",
      "running",
      "approval",
      "waiting",
      "newer-reply",
      "older-reply",
    ]);

    const launched = shell("launched", { createdAt: at(9), runtime: runtime("preparing") });
    vi.mocked(useQuietThreadShells).mockReturnValue([
      ...others,
      launched,
      {
        ...running,
        runtime: runtime("completed"),
        latestRun: {
          runId: RunId.make("sidebar-finished"),
          status: "completed",
          completedAt: at(9),
          startedAt: at(4),
          requestedAt: at(4),
          assistantMessageId: null,
        },
        latestConversationMessageAt: at(8),
      },
    ]);
    await screen.rerender(view());
    await expectOrder([
      "first-pin",
      "second-pin",
      "launched",
      "approval",
      "waiting",
      "running",
      "newer-reply",
      "older-reply",
    ]);
  },
);

it("scopes projects, threads and unsent drafts to the selected device", async () => {
  using stack = new DisposableStack();
  const previousSettings = getClientSettings();
  const pickerKey = "zecode:sidebar:environment-picker:v2";
  const previousDevice = localStorage.getItem(pickerKey);
  stack.defer(() => {
    __setClientSettingsForTests(previousSettings);
    if (previousDevice === null) localStorage.removeItem(pickerKey);
    else localStorage.setItem(pickerKey, previousDevice);
  });
  const previousUi = useUiStateStore.getState();
  const persisted = localStorage.getItem("t3code:ui-state:v1");
  stack.defer(() => {
    useUiStateStore.setState(previousUi, true);
    if (persisted === null) localStorage.removeItem("t3code:ui-state:v1");
    else localStorage.setItem("t3code:ui-state:v1", persisted);
  });
  localStorage.removeItem("t3code:ui-state:v1");
  useUiStateStore.setState({ sidebarExcludedEnvironmentIds: [] });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
  const local = project("Local project");
  const remote = { ...project("Remote project"), environmentId: EnvironmentId.make("remote") };
  localStorage.setItem(pickerKey, JSON.stringify(local.environmentId));
  const localThread = threadShell(local.id, 1);
  const remoteThread = { ...threadShell(remote.id, 2), environmentId: remote.environmentId };
  const draftStore = freshDrafts(stack);
  for (const [project, prompt] of [
    [local, "Local device draft"],
    [remote, "Remote device draft"],
  ] as const) {
    const draftId = DraftId.make(`${project.environmentId}-device-draft`);
    draftStore.setProjectDraftThreadId(
      scopeProjectRef(project.environmentId, project.id),
      draftId,
      {
        threadId: ThreadId.make(`${draftId}-thread`),
      },
    );
    draftStore.setPrompt(draftId, prompt);
  }
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(local.environmentId);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: local.environmentId, label: "Local device" },
    { environmentId: remote.environmentId, label: "Remote device" },
  ]);
  stack.defer(() => {
    vi.mocked(usePrimaryEnvironmentId).mockReset();
    vi.mocked(useEnvironmentIdentities).mockReset();
  });
  vi.mocked(useProjects).mockReturnValue([local, remote]);
  vi.mocked(useQuietThreadShells).mockReturnValue([localThread, remoteThread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue({
    kind: "server",
    threadRef: { environmentId: localThread.environmentId, threadId: localThread.id },
  });
  stack.defer(() => vi.mocked(useThreadRouteTarget).mockReset());
  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const projectFolders = screen.getByTestId("sidebar-project-folder");
  await expect.element(projectFolders.getByText("Local project", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Local device draft", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Remote device draft", { exact: true }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("combobox", { name: "Devices" }));
  await userEvent.click(screen.getByRole("option", { name: "Remote device" }));
  await expect
    .element(screen.getByRole("combobox", { name: "Devices" }))
    .toHaveTextContent("Remote device");
  await expect.element(projectFolders.getByText("Remote project", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Remote device draft", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Local device draft", { exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(projectFolders.getByText("Local project", { exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Thread 1", { exact: true })).not.toBeInTheDocument();
});

describe("sidebar render isolation", () => {
  // regression: #33100 Cmd+J re-rendered every sidebar row, which took hundreds of ms with many threads
  it("does not re-render thread rows when a quick Mod shortcut opens and focuses the terminal", async () => {
    using stack = new DisposableStack();
    freshDrafts(stack);
    const activeProject = project("active");
    const threads = Array.from({ length: 5 }, (_, index) => threadShell(activeProject.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    threads.unshift(threadShell(activeProject.id, 100));
    // A real wall-clock minute tick mid-test re-renders every row and reads as a leak.
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    const terminalInput = document.createElement("textarea");
    terminal.append(terminalInput);
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    stack.defer(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, false));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeShortcut = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, true));
    await act(() => terminalInput.focus());
    await userEvent.keyboard(`{/${modifier}}`);
    await act(() => terminalInput.blur());
    expect(
      rowRenders() - beforeShortcut,
      "thread rows re-rendered while opening the terminal with a quick Mod shortcut",
    ).toBe(0);

    const jumpLabelsSince = (start: number) =>
      vi
        .mocked(SortableThreadRow)
        .mock.calls.slice(start)
        .map(([props]) => props.jumpLabel)
        .filter((label) => label !== null);
    const beforeHold = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    expect(jumpLabelsSince(beforeHold), "holding Mod showed no jump hints").toHaveLength(2);
    expect(rowRenders() - beforeHold, "rows without a jump hint re-rendered").toBe(2);
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });

  it("virtualizes a large projects menu, isolates thread rows, and defers offscreen and flyby favicons", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());

    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarProjectSortOrder: "manual" });

    const previousScopeKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
    useUiStateStore.getState().setSidebarProjectScopeKeys([]);
    stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(previousScopeKeys));

    const projects = Array.from({ length: 120 }, (_, index) =>
      project(`project-${String(index).padStart(3, "0")}`),
    );
    const threads = Array.from({ length: 4 }, (_, index) => threadShell(projects[0]!.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: projects[0]!.environmentId,
      threadId: threads[0]!.id,
    };

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: projects[0]!.environmentId,
        projectId: projects[0]!.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    vi.mocked(projectFaviconUrlAtom).mockClear();
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useThreadRouteTarget).mockReset();
      vi.mocked(useHandleNewThread).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[640px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 3").first()).toBeInTheDocument();

    const requestedMenuProjectCwds = () =>
      new Set(
        vi
          .mocked(projectFaviconUrlAtom)
          .mock.calls.map(([target]) => target.cwd)
          .filter((cwd) => cwd !== projects[0]!.workspaceRoot),
      );
    expect(requestedMenuProjectCwds().size).toBe(0);

    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;
    const beforeOpen = rowRenders();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects", exact: true }));
    const searchInput = page.getByPlaceholder("Search projects...");
    await expect.element(searchInput).toBeVisible();

    await vi.waitFor(() => {
      const items = document.querySelectorAll('[data-slot="combobox-item"]');
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThan(35);
      expect(requestedMenuProjectCwds().size).toBeGreaterThan(0);
    });
    expect(rowRenders() - beforeOpen, "opening Projects menu re-rendered thread rows").toBe(0);

    const mountedOnOpen = document.querySelectorAll('[data-slot="combobox-item"]');
    expect(mountedOnOpen[0]?.getAttribute("aria-setsize")).toBe("122");
    expect(requestedMenuProjectCwds().size).toBeLessThan(mountedOnOpen.length);

    // Highlight an early option via keyboard before manually scrolling far away;
    // aria-activedescendant must keep resolving to that same mounted option.
    const searchInputEl = searchInput.element() as HTMLInputElement;
    await userEvent.keyboard("{ArrowDown}");
    let activeIdBeforeScroll = "";
    await vi.waitFor(() => {
      const activeId = searchInputEl.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      const activeOption = document.getElementById(activeId!);
      expect(activeOption?.textContent).toContain("project-000");
      activeIdBeforeScroll = activeId!;
    });

    // Jumping past middle rows settles on the destination without fetching skipped rows.
    const listRoot = document.querySelector<HTMLElement>('[data-slot="combobox-list"]')!;
    const scrollEl = Array.from(listRoot.querySelectorAll<HTMLElement>("*")).find(
      (element) => element.scrollHeight > element.clientHeight,
    )!;
    await act(() => {
      scrollEl.scrollTop = 960;
      scrollEl.dispatchEvent(new Event("scroll"));
      scrollEl.scrollTop = 2560;
      scrollEl.dispatchEvent(new Event("scroll"));
    });

    await vi.waitFor(() => {
      const hasDeepLoaded = Array.from(requestedMenuProjectCwds()).some((cwd) => {
        const match = /^\/projects\/project-(\d+)$/.exec(cwd);
        return match !== null && Number(match[1]) >= 65;
      });
      expect(hasDeepLoaded).toBe(true);
    });
    expect(requestedMenuProjectCwds().has("/projects/project-030")).toBe(false);
    expect(searchInputEl.getAttribute("aria-activedescendant")).toBe(activeIdBeforeScroll);
    const activeOptionAfterScroll = document.getElementById(activeIdBeforeScroll);
    expect(activeOptionAfterScroll).not.toBeNull();
    expect(activeOptionAfterScroll?.textContent).toContain("project-000");
    // Only the active row stays pinned offscreen; neighboring top rows still unmount.
    expect(
      Array.from(document.querySelectorAll('[data-slot="combobox-item"]')).some((item) =>
        item.textContent?.includes("project-002"),
      ),
    ).toBe(false);

    // Search stays isolated from thread rows, commits via Enter, and deep reopen skips row 0..5.
    const beforeSearch = rowRenders();
    await userEvent.type(searchInput, "project-095");
    await expect.element(page.getByText("project-095")).toBeVisible();
    expect(rowRenders() - beforeSearch, "searching projects re-rendered thread rows").toBe(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(searchInput).not.toBeInTheDocument();
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
      "local:/projects/project-095",
    ]);

    vi.mocked(projectFaviconUrlAtom).mockClear();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects: project-095" }));
    const reopenedSearch = page.getByPlaceholder("Search projects...");
    await expect.element(page.getByText("project-095")).toBeVisible();
    await vi.waitFor(() => expect(requestedMenuProjectCwds().size).toBeGreaterThan(0));
    expect(requestedMenuProjectCwds().has("/projects/project-002")).toBe(false);

    await userEvent.type(reopenedSearch, "project-001");
    await expect.element(page.getByText("project-001")).toBeVisible();
    await userEvent.clear(reopenedSearch);
    await expect.element(page.getByText("project-095")).toBeVisible();

    await userEvent.keyboard("{ArrowDown}{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() =>
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
        "local:/projects/project-095",
        "local:/projects/project-096",
      ]),
    );
    await expect.element(reopenedSearch).toBeVisible();
  });

  it("only re-renders affected thread rows when switching threads", async () => {
    // Keep visibility subscriptions fixed while counting route-driven renders.
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const settledThread = threads[1]!;
    const selection = useThreadSelectionStore.getState();
    selection.clearSelection();
    stack.defer(() => selection.clearSelection());
    stack.defer(() => ThreadUndo.invalidate("settle", keys[1]!));

    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReset();
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.threadId === settledThread.id && settle.mock.calls.length > 0
        ? { ...settledThread, settledOverride: "settled", settledAt: settledThread.createdAt }
        : (threads.find((thread) => thread.id === ref.threadId) ?? null),
    );
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
      vi.mocked(readThreadShell).mockReset();
    });

    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/local/thread-0"] }),
      disableGlobalCatchBoundary: true,
    });
    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      {
        // The sidebar needs real route params for each navigation.
        router: false,
      },
    );
    const row = (index: number) =>
      page.elementLocator(screen.container.querySelector(`[data-sidebar-row="${keys[index]}"]`)!);
    const unaffectedRowRenders = () =>
      vi.mocked(useThreadRunningTerminalIds).mock.calls.filter(([ref]) => {
        return ref.threadId === threads[2]!.id || ref.threadId === threads[3]!.id;
      }).length;
    await expect.element(row(0)).toHaveAttribute("aria-current", "page");
    const beforeSwitch = unaffectedRowRenders();
    expect(beforeSwitch).toBeGreaterThan(0);

    await userEvent.click(screen.getByText("Thread 1", { exact: true }));
    await expect.element(row(1)).toHaveAttribute("aria-current", "page");
    expect(unaffectedRowRenders() - beforeSwitch, "unaffected row renders").toBe(0);

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(screen.getByText("Thread 3", { exact: true }), { modifiers: [modifier] });
    expect(useThreadSelectionStore.getState().selectedThreadKeys).toEqual(
      new Set([keys[1], keys[3]]),
    );
    expect(router.state.location.pathname).toBe("/local/thread-1");

    await act(() => selection.clearSelection());
    await userEvent.click(row(1).getByRole("button", { name: "Settle thread", exact: true }));
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      environmentId: settledThread.environmentId,
      input: { threadId: settledThread.id },
    });
    await expect.element(row(2)).toHaveAttribute("aria-current", "page");
  });
});

describe("sidebar settle sweep", () => {
  // regression: #53960 dragging off the Settle button into the chat pane settled every row the cursor's y crossed
  it("settles nothing when the press is released outside the sidebar", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    stack.defer(() => {
      for (const key of keys) ThreadUndo.invalidate("settle", key);
    });
    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    stack.defer(() => {
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/" },
    );
    const rowAt = (index: number) =>
      screen.container.querySelector<HTMLElement>(`[data-sidebar-row="${keys[index]}"]`)!;
    await expect.element(page.elementLocator(rowAt(3))).toBeInTheDocument();
    const button = rowAt(0).querySelector<HTMLElement>('button[aria-label="Settle thread"]')!;
    const start = button.getBoundingClientRect();
    const outsideX = rowAt(0).getBoundingClientRect().right + 400;
    const pointer = (type: string, x: number, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
      });

    await act(() => {
      button.dispatchEvent(pointer("pointerdown", start.x + 4, start.y + 4, 1));
      document.dispatchEvent(pointer("pointermove", outsideX, start.y + 4, 1));
      const below = rowAt(2).getBoundingClientRect();
      document.dispatchEvent(pointer("pointermove", outsideX, below.y + 10, 1));
      document.dispatchEvent(pointer("pointerup", outsideX, below.y + 10, 0));
    });

    expect(settle).not.toHaveBeenCalled();
  });
});

describe("sidebar thread click", () => {
  // regression: #40715 macOS counts quick clicks on different rows, so the next row got detail 2 and was ignored
  it("opens another thread when the click arrives with a double-click count", async () => {
    const activeProject = project("active");
    const threads = [threadShell(activeProject.id, 0), threadShell(activeProject.id, 1)];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    const openRow = screen.getByText("Thread 0").first().element();
    await act(() => {
      openRow.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }),
      );
    });
    expect(navigate).not.toHaveBeenCalled();

    const row = screen.getByText("Thread 1").first().element();
    await act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });

    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ threadId: "thread-1" }) }),
    );
  });
});

describe("sidebar settled pagination", () => {
  it("retries a failed page without revealing another one", async () => {
    // Threads below `loaded` are listed; a page past them fails while `failing` is set.
    let loaded = 0;
    let failing = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => {
      const [, setVersion] = useState(0);
      if (!failing) loaded = Math.max(loaded, input.visibleCount);
      return {
        ...originalShelf(input),
        isListed: (thread) => Number(thread.id.split("-")[1]) < loaded,
        failed: input.visibleCount > loaded,
        retry: () => {
          if (input.visibleCount <= loaded) return;
          failing = false;
          setVersion((version) => version + 1);
        },
      };
    });
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRows = () =>
      screen.container.querySelectorAll(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      ).length;
    const retryButton = screen.getByRole("button", {
      name: "Could not load older threads. Retry",
      exact: true,
    });
    const moreButton = screen.getByRole("button", { name: /^Show \d+ more$/ });

    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);

    failing = true;
    await act(() => (moreButton.element() as HTMLButtonElement).click());
    await expect.element(retryButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);
    await act(() => (retryButton.element() as HTMLButtonElement).click());
    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(35);
  });

  // regression: #55393 one offline environment's failed page blocked revealing rows other environments already loaded
  it("reveals loaded rows while another environment's page has failed", async () => {
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => ({
      ...originalShelf(input),
      isListed: () => true,
      failed: true,
      retry: () => {},
    }));
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRows = () =>
      screen.container.querySelectorAll(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      ).length;
    const more = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-sidebar-row="settled:more"]')!;
    await expect.poll(() => more()).not.toBeNull();
    expect(settledRows()).toBe(10);

    await act(() => more().click());

    await expect.poll(settledRows).toBe(35);
  });
});

describe("sidebar settled placement", () => {
  // regression: #57384 a settled thread showed in Active while its environment's config was missing
  it("keeps a settled thread in Settled while its environment's config has not loaded", async () => {
    const activeProject = project("active");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make("settled-thread"),
        title: "Settled thread",
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);
    vi.mocked(useServerConfigs).mockReturnValue(new Map());
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = () =>
      screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]');
    await expect.poll(shelf).not.toBeNull();
    if (shelf()!.getAttribute("aria-expanded") === "false") await act(() => shelf()!.click());

    await expect
      .poll(
        () =>
          screen.container.querySelectorAll(
            '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
          ).length,
      )
      .toBe(1);
  });
});

async function useDesktopViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

/** Elements that poke out of the card, which would paint over the card next to it. */
function overflowingParts(card: HTMLElement) {
  const box = card.getBoundingClientRect();
  return [...card.querySelectorAll<HTMLElement>("*")].flatMap((node) => {
    const rect = node.getBoundingClientRect();
    const past = Math.max(
      rect.right - box.right,
      box.left - rect.left,
      rect.bottom - box.bottom,
      box.top - rect.top,
    );
    return rect.width > 0 && rect.height > 0 && past > 0.5
      ? [`${Math.round(past)}px ${node.outerHTML.slice(0, 60)}`]
      : [];
  });
}

describe("sidebar thread card layout", () => {
  const states = ["plain", "long", "linked", "working", "pinned"] as const;
  const RUNNING_TERMINALS = ["term-1"];
  // Heights per thread state, in the order above, including the li's py-0.5.
  it.each([
    { name: "default", layout: {}, heights: [64, 64, 82, 64, 64] },
    // Heights are measured back at the 16px default, so the card must scale with its contents.
    {
      name: "default, 20px interface font",
      layout: {},
      fontSize: 20,
      heights: [64, 64, 82, 64, 64],
    },
    {
      name: "title beside the project icon",
      layout: {
        top: ["projectIcon", "title", "spacer", "time"],
        middle: ["projectName"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
      },
      heights: [64, 82, 82, 82, 82],
    },
    {
      name: "everything on one line",
      layout: {
        top: [
          "projectIcon",
          "projectName",
          "title",
          "branch",
          "terminals",
          "pullRequest",
          "issues",
          "agents",
          "spacer",
          "time",
        ],
        middle: [],
        bottom: [],
        hidden: ["environment"],
      },
      heights: [40, 40, 40, 40, 40],
    },
    {
      name: "fixed height",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "agents"],
        // An older layout that kept only one line still means a fixed height.
        keep: ["bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A kept line with nothing on it still folds.
      name: "fixed height, title on top, empty middle",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
        hidden: ["projectName", "terminals", "issues"],
        keep: ["middle", "bottom"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      name: "fixed height with only the title",
      layout: {
        top: [],
        middle: ["title"],
        bottom: [],
        hidden: [
          "projectIcon",
          "projectName",
          "branch",
          "agents",
          "environment",
          "terminals",
          "subagents",
          "pullRequest",
          "issues",
        ],
        keep: ["middle", "bottom"],
      },
      heights: [64, 64, 64, 64, 64],
    },
    {
      name: "fixed height with only agents under the title",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["spacer", "agents"],
        hidden: ["branch", "terminals", "pullRequest", "issues", "time"],
        keep: ["middle", "bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // The time keeps a sparse card's last line, so that line never folds.
      name: "time on the bottom line",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["branch", "spacer", "time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // Under Fit, only the long title takes a second line; the hint stays at one line.
      name: "title wrapping onto two lines",
      layout: { middle: ["title:wrap"] },
      heights: [64, 84, 82, 64, 64],
      reserved: [64, 64, 82, 64, 64],
    },
    {
      // Same height reserves the second line on every card.
      name: "title wrapping, same height",
      layout: { middle: ["title:wrap"], keep: ["middle", "bottom"] },
      heights: [102, 102, 102, 102, 102],
    },
    {
      // On the top line hover controls narrow the title, so it reserves both lines to not jump.
      name: "title wrapping on the top line",
      layout: {
        top: ["projectIcon", "title:wrap", "time"],
        middle: [],
        bottom: ["environment:wide", "spacer", "pullRequest", "agents"],
        hidden: ["projectName"],
      },
      heights: [60, 60, 78, 60, 60],
    },
    {
      // With the time hidden, a status still shows, at the end of the top line.
      name: "time hidden",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
        hidden: ["time"],
      },
      heights: [64, 82, 82, 82, 82],
    },
    {
      // A time that ends the top line sits in the status slot, even after agents fold into it.
      name: "title on top, agents folding into its line",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "agents"],
        hidden: ["projectName", "terminals", "pullRequest", "issues", "environment"],
      },
      heights: [40, 58, 58, 58, 58],
    },
    {
      name: "compact forms",
      layout: {
        top: ["projectIcon", "projectName", "branch:compact", "spacer", "time"],
        middle: ["title", "environment:compact"],
        bottom: ["terminals", "pullRequest", "issues", "spacer", "agents"],
      },
      heights: [64, 64, 82, 64, 64],
    },
    {
      name: "empty middle, title on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: [],
        bottom: ["title", "branch", "pullRequest", "issues", "agents"],
      },
      heights: [62, 62, 62, 62, 62],
    },
    // Z3 Code selects machines in the header picker and omits environment labels from rows.
    {
      name: "two environments, default layout",
      layout: {},
      heights: [64, 64, 82, 64, 64],
      environments: 2,
    },
    {
      name: "two environments, wide environment on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: ["title"],
        bottom: ["environment:wide", "branch", "spacer", "pullRequest", "issues", "agents"],
      },
      heights: [64, 82, 82, 82, 82],
      environments: 2,
    },
    {
      name: "two environments, wide environment crowding the title's line",
      layout: {
        top: ["projectIcon", "title", "environment:wide", "spacer", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
      },
      heights: [40, 58, 58, 58, 58],
      environments: 2,
    },
  ])("$name: every card fits the height it reserves", async (row) => {
    const { layout, heights } = row;
    const environments = "environments" in row ? row.environments : 1;
    const scale = ("fontSize" in row ? row.fontSize : 16) / 16;
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const root = document.documentElement;
    const previousFontSize = root.style.fontSize;
    root.style.fontSize = `${16 * scale}px`;
    stack.defer(() => {
      root.style.fontSize = previousFontSize;
    });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: layout });
    const shortProject = project("web");
    const longName = "a-project-name-long-enough-to-crowd-any-line-it-is-placed-on";
    const remoteId = EnvironmentId.make("remote");
    const remoteLabel = "Studio Mac mini in the back office";
    const longProject = {
      ...project("long"),
      title: longName,
      ...(environments === 2 && { environmentId: remoteId }),
    };
    const environmentId = shortProject.environmentId;
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId, label: "This Mac" },
      ...(environments === 2 ? [{ environmentId: remoteId, label: remoteLabel }] : []),
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    const thread = (state: (typeof states)[number]) =>
      makeThreadFixture({
        environmentId: state === "long" ? longProject.environmentId : environmentId,
        id: ThreadId.make(`thread-${state}`),
        projectId: state === "long" ? longProject.id : shortProject.id,
        title:
          state === "long"
            ? "A thread title long enough that it can never fit on one sidebar line at all"
            : `Thread ${state}`,
        branch:
          state === "long"
            ? "feature/a-branch-name-long-enough-to-crowd-the-line-it-sits-on-too"
            : state === "plain"
              ? null
              : "fix/login",
        pinnedAt: state === "pinned" ? "2026-01-01T00:00:00.000Z" : null,
        ...(state === "working" && {
          runtime: {
            status: "running" as const,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        ...(state === "linked" && {
          pullRequests: [
            {
              host: "github.com",
              repository: "pingdotgg/t3code",
              number: 4242,
              url: "https://github.com/pingdotgg/t3code/pull/4242",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              snapshot: null,
              stack: null,
            },
          ],
          issues: [
            {
              tracker: IssueTrackerKind.make("linear"),
              host: "linear.app",
              scope: "example",
              key: "ABCDE-1234",
              projectId: shortProject.id,
              url: "https://linear.app/example/issue/ABCDE-1234",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              displayKey: "ABCDE-1234",
              title: "Login redirect loops",
            },
          ],
        }),
      });
    vi.mocked(useThreadRunningTerminalIds).mockImplementation(({ threadId }) =>
      threadId === ThreadId.make("thread-linked") ? RUNNING_TERMINALS : [],
    );
    stack.defer(() => vi.mocked(useThreadRunningTerminalIds).mockRestore());
    // A server config is what lets rows show linked pull requests and issues.
    const serverConfig = {
      environment: { capabilities: {} },
    } as unknown as EnvironmentServerConfig;
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [environmentId, serverConfig],
        [remoteId, serverConfig],
      ]),
    );
    vi.mocked(useProjects).mockReturnValue([shortProject, longProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(states.map(thread));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId, projectId: shortProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        {/* The app sidebar's width, so crowded lines have to fit it. */}
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const working = screen.getByRole("button", { name: "Working 1" });
    if (working.element().getAttribute("aria-expanded") !== "true") await userEvent.click(working);
    for (const state of states) {
      await expect.element(screen.getByText(thread(state).title).first()).toBeVisible();
    }
    if (!("hidden" in layout && layout.hidden.includes("pullRequest"))) {
      await expect.element(screen.getByRole("link", { name: /PR #4242/ })).toBeInTheDocument();
    }
    for (const [index, state] of states.entries()) {
      const item = screen.container.querySelector<HTMLElement>(
        `[data-thread-item$="thread-${state}"]`,
      )!;
      const card = item.querySelector<HTMLElement>("[data-testid=sidebar-row-card] > div")!;
      const reserved =
        Number.parseFloat(getComputedStyle(item).containIntrinsicSize.replace("auto ", "")) / scale;
      expect(Math.round(item.getBoundingClientRect().height / scale), state).toBe(heights[index]);
      expect(reserved + 4, `${state} reserved`).toBe(
        ("reserved" in row ? row.reserved : heights)[index],
      );
      expect(overflowingParts(card), state).toEqual([]);
      const issueKey = card.querySelector<HTMLElement>(
        '[aria-label^="Issue ABCDE-1234"] span > span',
      );
      if (issueKey) {
        const button = issueKey.closest("button")!;
        const siblings = [...button.parentElement!.children].filter((child) => child !== button);
        // Past its old 64px cap (78px with the icon) the key takes only room the line's other
        // text leaves over.
        const grown = button.getBoundingClientRect().width / scale - 78;
        const clippedText = siblings.filter(
          (child) =>
            child.classList.contains("basis-0") &&
            [child, ...child.querySelectorAll("*")].some(
              (node) => node.scrollWidth > node.clientWidth,
            ),
        );
        if (clippedText.length > 0)
          expect(grown, `${state}: issue key took a label's room`).toBeLessThan(1.5);
        // And it is clipped only when it got at least the spacers' share of that room.
        if (issueKey.scrollWidth > issueKey.clientWidth) {
          const freeRoom = siblings
            .filter((child) => child.classList.contains("flex-1"))
            .reduce((sum, child) => sum + child.getBoundingClientRect().width / scale, 0);
          expect(freeRoom, `${state}: issue key clipped beside free room`).toBeLessThanOrEqual(
            Math.max(grown, 0) + 1,
          );
        }
      }
      if ("top" in layout && layout.top.at(-1) === "time") {
        const inlineTime = card.querySelector(":scope > div:first-child > .tabular-nums");
        expect(inlineTime, `${state}: time outside the status slot`).toBeNull();
      }
      if (state === "working") {
        // The status takes the time's place: on its line, or the top line when the time is hidden.
        const timeLine =
          (["middle", "bottom"] as const).find(
            (line) =>
              line in layout && (layout as Record<string, string[]>)[line]!.includes("time"),
          ) ?? "top";
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let working: Node | null = null;
        while (working === null && walker.nextNode()) {
          if (walker.currentNode.textContent === "Working") working = walker.currentNode;
        }
        const lines = [...card.children];
        const statusLine = lines.findIndex((line) => line.contains(working));
        expect(statusLine, "working: line holding the status").toBe(
          timeLine === "top" ? 0 : timeLine === "bottom" ? lines.length - 1 : 1,
        );
      }
      // Z3 Code suppresses environment labels on sidebar thread rows in favor of the header picker.
      const environmentLabel = state === "long" && environments === 2 ? remoteLabel : "This Mac";
      const showsEnvironment =
        card.querySelector(`[aria-label="${environmentLabel}"]`) !== null ||
        card.textContent?.includes(environmentLabel) === true;
      expect(showsEnvironment, `${state}: environment hidden`).toBe(false);
      const title = screen.getByText(thread(state).title, { exact: true }).first().element();
      expect(title.getBoundingClientRect().width, state).toBeGreaterThan(0);
      // Hover swaps the status label for the row's controls.
      await userEvent.hover(card);
      expect(overflowingParts(card), `${state} hovered`).toEqual([]);
    }
  });

  it("shows the running subagents badge on a Working thread with no pending background tasks", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const proj = project("t3code");
    const workingWithSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-subagents"),
      projectId: proj.id,
      title: "J: Three-Tier Telemetry Privacy Audit",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-active"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
      runningSubagentCount: 4,
    });
    const workingWithoutSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-solo"),
      projectId: proj.id,
      title: "Solo working thread",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-solo"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-solo"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
    });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      workingWithSubagents,
      workingWithoutSubagents,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const workingToggle = screen.getByRole("button", { name: /^Working\s*2$/ });
    if (workingToggle.element().getAttribute("aria-expanded") !== "true") {
      await userEvent.click(workingToggle);
    }

    await expect.element(screen.getByText(workingWithSubagents.title)).toBeVisible();
    await expect.element(screen.getByText(workingWithoutSubagents.title)).toBeVisible();

    const withBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-subagents"]',
    )!;
    const withoutBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-solo"]',
    )!;

    const badge = withBadgeRow.querySelector('[role="img"][aria-label="4 subagents running"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("4");
    expect(withoutBadgeRow.querySelector('[role="img"][aria-label*="subagent"]')).toBeNull();
  });
});

it("migrates saved thread mutes and restores inherited sidebar mutes after hydration", async () => {
  await using _viewport = await useDesktopViewport();
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  const storage = window.localStorage;
  const settingsKey = "t3code:client-settings:v1";
  for (const key of [settingsKey, LEGACY_THREAD_MUTE_STORAGE_KEY]) {
    const value = storage.getItem(key);
    stack.defer(() => (value === null ? storage.removeItem(key) : storage.setItem(key, value)));
  }
  storage.setItem(
    settingsKey,
    JSON.stringify({ mutedThreadKeys: ["local:other", "local:thread-radar"] }),
  );

  const proj = project("ze-dot");
  const mutedThread = makeThreadFixture({
    environmentId: proj.environmentId,
    id: ThreadId.make("thread-radar"),
    projectId: proj.id,
    title: "Ze Dot Event Radar",
  });
  const loudThread = makeThreadFixture({
    environmentId: proj.environmentId,
    id: ThreadId.make("thread-main"),
    projectId: proj.id,
    title: "Main Control Thread",
  });
  const mutedRef = { environmentId: proj.environmentId, threadId: mutedThread.id };
  const taskId = ScheduledTaskId.make("scheduled-task:radar");
  const generated = makeThreadFixture({
    environmentId: proj.environmentId,
    id: ThreadId.make("new-automation-run"),
    projectId: proj.id,
    title: "New automation run",
    runtime: {
      status: "completed",
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "codex",
      lastError: null,
      updatedAt: "2026-09-13T07:01:00.000Z",
    },
    lastVisitedAt: "2026-09-13T07:00:00.000Z",
    latestRun: {
      runId: RunId.make("automation-run"),
      status: "completed",
      requestedAt: "2026-09-13T07:00:00.000Z",
      startedAt: "2026-09-13T07:00:00.000Z",
      completedAt: "2026-09-13T07:01:00.000Z",
      assistantMessageId: null,
    },
  });
  const taskThread = {
    ...generated,
    source: { ...generated.source, originScheduledTaskId: taskId },
  };
  storage.setItem(
    LEGACY_THREAD_MUTE_STORAGE_KEY,
    JSON.stringify({
      state: { mutedThreadKeys: [scopedThreadKey(mutedRef), "local:old-only", "", 42] },
      version: 1,
    }),
  );
  __resetClientSettingsPersistenceForTests();
  await ensureClientSettingsHydrated();
  expect(getClientSettings().mutedThreadKeys).toEqual([
    "local:other",
    "local:thread-radar",
    "local:old-only",
  ]);
  expect(storage.getItem(LEGACY_THREAD_MUTE_STORAGE_KEY)).toBeNull();
  await setScheduledTaskMuted(proj.environmentId, taskId, true);
  __resetClientSettingsPersistenceForTests();
  await ensureClientSettingsHydrated();
  expect(getClientSettings().mutedThreadKeys).toEqual([
    "local:other",
    "local:thread-radar",
    "local:old-only",
  ]);

  vi.mocked(useProjects).mockReturnValue([proj]);
  vi.mocked(useQuietThreadShells).mockReturnValue([mutedThread, loudThread, taskThread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });

  await using screen = await render(
    <SidebarProvider>
      <div className="flex w-64 min-w-0 flex-col overflow-hidden">
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </div>
    </SidebarProvider>,
  );

  await expect.element(screen.getByText("Ze Dot Event Radar")).toBeVisible();
  const muteButton = screen.getByTestId("sidebar-mute-indicator-thread-radar");
  await expect.element(muteButton).toBeVisible();
  expect(
    screen.container.querySelector("[data-testid=sidebar-mute-indicator-thread-main]"),
  ).toBeNull();

  const taskMuteButton = screen.getByTestId("sidebar-mute-indicator-new-automation-run");
  const taskUnreadRow = screen.getByRole("button", { name: /^New automation run, Done(?:,|$)/ });
  await expect.element(taskMuteButton).toBeVisible();
  await expect.element(taskUnreadRow).not.toBeInTheDocument();
  await userEvent.click(taskMuteButton);
  await expect.element(taskMuteButton).not.toBeInTheDocument();
  await expect.element(taskUnreadRow).toBeVisible();
  await expect.element(screen.getByText("New automation run")).toBeVisible();

  await userEvent.click(muteButton);
  await expect.element(muteButton).not.toBeInTheDocument();
  expect(isThreadMuted(mutedRef)).toBe(false);
  await expect.element(screen.getByText("Ze Dot Event Radar")).toBeVisible();
});

it("defaults agent-dispatched threads to muted in the sidebar and allows manual unmute/re-mute", async () => {
  const settingsKey = "t3code:client-settings:v1";
  const storage = window.localStorage;
  const previousSettings = storage.getItem(settingsKey);
  using stack = new DisposableStack();
  stack.defer(() =>
    previousSettings === null
      ? storage.removeItem(settingsKey)
      : storage.setItem(settingsKey, previousSettings),
  );
  storage.removeItem(settingsKey);
  __resetClientSettingsPersistenceForTests();
  await ensureClientSettingsHydrated();

  const proj = project("t3code");
  const completedRuntime = {
    status: "completed" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "codex",
    lastError: null,
    updatedAt: "2026-09-13T07:01:00.000Z",
  };
  const completedRun = {
    runId: RunId.make("run-completed"),
    status: "completed" as const,
    requestedAt: "2026-09-13T07:00:00.000Z",
    startedAt: "2026-09-13T07:00:00.000Z",
    completedAt: "2026-09-13T07:01:00.000Z",
    assistantMessageId: null,
  };
  const userThread = makeThreadFixture({
    environmentId: proj.environmentId,
    id: ThreadId.make("user-chat"),
    projectId: proj.id,
    title: "User Chat",
    runtime: completedRuntime,
    lastVisitedAt: "2026-09-13T07:00:00.000Z",
    latestRun: completedRun,
  });
  const baseAgentThread = makeThreadFixture({
    environmentId: proj.environmentId,
    id: ThreadId.make("mcp:launch:agent-worker"),
    projectId: proj.id,
    title: "Agent Worker",
    runtime: completedRuntime,
    lastVisitedAt: "2026-09-13T07:00:00.000Z",
    latestRun: completedRun,
  });
  const agentThread = {
    ...baseAgentThread,
    source: {
      ...baseAgentThread.source,
      createdBy: "agent" as const,
      creationSource: "mcp" as const,
    },
  };

  vi.mocked(useProjects).mockReturnValue([proj]);
  vi.mocked(useQuietThreadShells).mockReturnValue([userThread, agentThread]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });

  await using screen = await render(
    <SidebarProvider>
      <div className="flex w-64 min-w-0 flex-col overflow-hidden">
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </div>
    </SidebarProvider>,
  );

  // User thread is unmuted by default and shows unread completion ("Done").
  await expect
    .element(screen.getByRole("button", { name: /^User Chat, Done(?:,|$)/ }))
    .toBeVisible();
  expect(
    screen.container.querySelector("[data-testid=sidebar-mute-indicator-user-chat]"),
  ).toBeNull();

  // Agent-dispatched thread is muted by default: mute indicator visible, unread suppressed.
  const agentMuteButton = screen.getByTestId("sidebar-mute-indicator-mcp:launch:agent-worker");
  const agentUnreadRow = screen.getByRole("button", { name: /^Agent Worker, Done(?:,|$)/ });
  await expect.element(agentMuteButton).toBeVisible();
  await expect.element(agentUnreadRow).not.toBeInTheDocument();

  // Clicking the mute indicator unmutes the agent thread and restores unread visibility.
  await userEvent.click(agentMuteButton);
  await expect.element(agentMuteButton).not.toBeInTheDocument();
  await expect.element(agentUnreadRow).toBeVisible();

  // Explicit unmute persists across settings reload.
  __resetClientSettingsPersistenceForTests();
  await ensureClientSettingsHydrated();
  expect(
    isThreadMuted(
      { environmentId: proj.environmentId, threadId: agentThread.id },
      { thread: agentThread, project: proj },
    ),
  ).toBe(false);
});

describe("sidebar thread group collapse", () => {
  it("keeps muted work out of both collapsed indicators until a manual unmute", async () => {
    using stack = new DisposableStack();
    const storageKey = "t3code:sidebar:collapsed-groups";
    const saved = localStorage.getItem(storageKey);
    stack.defer(() =>
      saved === null
        ? localStorage.removeItem(storageKey)
        : localStorage.setItem(storageKey, saved),
    );
    localStorage.removeItem(storageKey);
    const proj = project("muted-work");
    const group = { id: "background", name: "Background" };
    const members = ["mcp:launch:demo", "workflow:demo", "scheduled"].map((id) => {
      const thread = makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
        group,
        runtime: {
          status: "completed",
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "codex",
          lastError: null,
          updatedAt: "2026-09-13T07:01:00.000Z",
        },
        lastVisitedAt: "2026-09-13T07:00:00.000Z",
        latestRun: {
          runId: RunId.make(id),
          status: "completed",
          requestedAt: "2026-09-13T07:00:00.000Z",
          startedAt: "2026-09-13T07:00:00.000Z",
          completedAt: "2026-09-13T07:01:00.000Z",
          assistantMessageId: null,
        },
      });
      return id === "scheduled"
        ? {
            ...thread,
            source: { ...thread.source, originScheduledTaskId: ScheduledTaskId.make("demo") },
          }
        : thread;
    });
    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          proj.environmentId,
          { environment: { environmentId: proj.environmentId } } as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(useQuietThreadShells).mockReturnValue(members);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: scopeProjectRef(proj.environmentId, proj.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    const [folder] = buildSidebarProjectSnapshots({
      projects: [proj],
      primaryEnvironmentId: proj.environmentId,
      settings: selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
      resolveEnvironmentLabel: () => null,
    });
    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
          <SharedTooltipProvider>
            <SidebarProjectFolderHeader
              group={folder!}
              collapsed
              hiddenThreads={members}
              onDragProject={undefined}
              draggedProject={undefined}
              onDropProject={vi.fn()}
              onToggle={vi.fn()}
              onNewThread={vi.fn()}
              onContextMenu={vi.fn()}
            />
          </SharedTooltipProvider>
        </div>
      </SidebarProvider>,
    );
    const heading = screen.container.querySelector<HTMLButtonElement>(
      'button[data-sidebar-row="group:active:background"]',
    )!;
    const header = screen.container.querySelector<HTMLButtonElement>(
      "button[data-project-folder]",
    )!;
    expect(heading, screen.container.textContent ?? "").not.toBeNull();
    await userEvent.click(heading);
    await expect.element(heading).toHaveAttribute("aria-expanded", "false");
    expect(heading.textContent).not.toMatch(/Done/i);
    expect(header.textContent).not.toMatch(/Done/i);
    const thread = members[0]!;
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    try {
      await setThreadMuted(ref, false, { thread });
      await expect.element(heading).toMatchTextContent(/Done/i);
      await expect.element(header).toMatchTextContent(/Done/i);
    } finally {
      await setThreadMuted(ref, true, { thread });
    }
    await expect.element(heading).not.toMatchTextContent(/Done/i);
    await expect.element(header).not.toMatchTextContent(/Done/i);
  });

  // regression: #51884 toggling a group in Snoozed collapsed the same group in Active above it
  it("expands a group in Snoozed without collapsing it in Active", async () => {
    using stack = new DisposableStack();
    for (const key of ["t3code:sidebar:collapsed-groups", "t3code:sidebar:snoozed-expanded"]) {
      const previous = window.localStorage.getItem(key);
      stack.defer(() =>
        previous === null
          ? window.localStorage.removeItem(key)
          : window.localStorage.setItem(key, previous),
      );
    }
    window.localStorage.removeItem("t3code:sidebar:collapsed-groups");
    window.localStorage.setItem("t3code:sidebar:snoozed-expanded", "true");

    const proj = project("t3code");
    const group = { id: "shared-group", name: "Shared Group" };
    const thread = (id: string, snoozed: boolean) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
        group,
        ...(snoozed
          ? { snoozedAt: "2026-01-01T00:00:00.000Z", snoozedUntil: "2099-01-01T00:00:00.000Z" }
          : {}),
      });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      thread("active-1", false),
      thread("active-2", false),
      thread("snoozed-1", true),
      thread("snoozed-2", true),
    ]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [proj.environmentId, { environment: { environmentId: proj.environmentId } } as never],
      ]),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const heading = (section: string) =>
      screen.container.querySelector<HTMLButtonElement>(
        `button[data-sidebar-row="group:${section}:shared-group"]`,
      )!;
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(heading("snoozed"));
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "true");
    expect(heading("active").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("sidebar thread hover card", () => {
  it("lays a right-to-left machine name out right to left", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const machineName = "حاسوب المكتب الرئيسي في الطابق الثاني";
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(activeProject.id, 0)]);
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: activeProject.environmentId, label: machineName },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    await using screen = await render(
      <SharedTooltipProvider>
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      </SharedTooltipProvider>,
    );

    await userEvent.hover(screen.getByText("Thread 0").first());

    const cardLine = () =>
      Array.from(document.querySelectorAll('[data-slot="tooltip-popup"] .truncate')).find(
        (element) => element.textContent === machineName,
      );
    await expect.poll(() => cardLine()?.getAttribute("dir")).toBe("rtl");
  });
});

describe("sidebar thread project name", () => {
  // regression: #57096 a thread in a repository's subfolder project showed the repository's name
  it("names a subfolder project, not its repository group, on the thread row", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/example-org/demo-repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example-org/demo-repo.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "example-org",
      name: "demo-repo",
      displayName: "example-org/demo-repo",
      rootPath: "/projects/demo-repo",
    };
    const root = {
      ...project("demo-repo"),
      workspaceRoot: "/projects/demo-repo",
      repositoryIdentity,
    };
    const storefront = {
      ...project("storefront"),
      workspaceRoot: "/projects/demo-repo/apps/storefront",
      repositoryIdentity,
    };
    vi.mocked(useProjects).mockReturnValue([root, storefront]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(storefront.id, 0)]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Thread 0").first()).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Thread 0, storefront" }))
      .toBeInTheDocument();
  });
});
