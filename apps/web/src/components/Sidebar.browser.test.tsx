import appCss from "../index.css?inline";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import * as shelfHooks from "../state/olderSettledShelf";
import { createWorkspaceFocusController, workspaceAreaProps } from "../lib/workspaceFocus";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  type LocalApi,
  ProjectId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { useProjects, useServerConfigs, useQuietThreadShells } from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { readLocalApi } from "../localApi";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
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

// regression: #41549 a grouped project's folder New thread went to the primary copy
describe("sidebar project folder new thread", () => {
  it("starts in the copy of the viewed thread, as the new-thread shortcut does", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
    const primary = EnvironmentId.make("local");
    const dev1 = EnvironmentId.make("dev1");
    const repositoryIdentity = {
      canonicalKey: "github.com/acme/demo-repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/acme/demo-repo.git",
      },
      displayName: "acme/demo-repo",
    };
    const primaryCopy = { ...project("demo-primary"), repositoryIdentity };
    const dev1Copy = {
      ...project("demo-dev1"),
      environmentId: dev1,
      repositoryIdentity,
    };
    vi.mocked(usePrimaryEnvironmentId).mockReturnValue(primary);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([primary, dev1]);
    vi.mocked(useProjects).mockReturnValue([primaryCopy, dev1Copy]);
    const dev1Thread = makeThreadFixture({
      environmentId: dev1,
      id: ThreadId.make("dev1-thread"),
      projectId: dev1Copy.id,
      title: "dev1 work",
    });
    vi.mocked(useQuietThreadShells).mockReturnValue([dev1Thread]);
    const threadRef = scopeThreadRef(dev1, dev1Thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    const dev1ProjectRef = scopeProjectRef(dev1, dev1Copy.id);
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: dev1Thread,
      defaultProjectRef: dev1ProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: threadRef,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "New thread in acme/demo-repo" }));

    expect(startThread).toHaveBeenCalledExactlyOnceWith(dev1ProjectRef);
  });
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
  localStorage.removeItem(pickerKey);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
  const local = project("Local project");
  const remote = { ...project("Remote project"), environmentId: EnvironmentId.make("remote") };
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

it("moves project folders only when the drag starts with Command held", async () => {
  using stack = new DisposableStack();
  const previousSettings = getClientSettings();
  const previousOrder = useUiStateStore.getState().projectOrder;
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  stack.defer(() => useUiStateStore.setState({ projectOrder: previousOrder }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    sidebarProjectSortOrder: "created_at",
  });
  const [alpha, beta] = [project("Alpha"), project("Beta")] as const;
  vi.mocked(useProjects).mockReturnValue([alpha, beta]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    threadShell(alpha.id, 10),
    threadShell(beta.id, 11),
  ]);
  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const folders = screen.getByTestId("sidebar-project-folder");
  await vi.waitFor(() => expect(folders.nth(0).element().textContent).toContain("Alpha"));
  await vi.waitFor(() => expect(folders.nth(1).element().textContent).toContain("Beta"));

  function drag(metaKey: boolean) {
    const from = folders.nth(0).element();
    const to = folders.nth(1).element();
    const dataTransfer = new DataTransfer();
    const event = (type: string) =>
      new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, metaKey });
    if (!from.dispatchEvent(event("dragstart"))) return;
    to.dispatchEvent(event("dragover"));
    to.dispatchEvent(event("drop"));
    from.dispatchEvent(event("dragend"));
  }

  await act(() => drag(false));
  await vi.waitFor(() => expect(folders.nth(0).element().textContent).toContain("Alpha"));
  await act(() => drag(true));
  await vi.waitFor(() => expect(folders.nth(0).element().textContent).toContain("Beta"));
  await vi.waitFor(() => expect(folders.nth(1).element().textContent).toContain("Alpha"));
  expect(getClientSettings().sidebarProjectSortOrder).toBe("manual");
  expect(useUiStateStore.getState().projectOrder).toHaveLength(2);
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
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });
});

describe("sidebar thread rename", () => {
  // regression: #35151 an untouched rename wrote back the title it opened with over a newer one
  it.each(["{Enter}", "{Tab}"])(
    "ending an untouched rename with %s keeps a title that arrived while it was open",
    async (finish) => {
      const activeProject = project("active");
      const routeThreadRef: ScopedThreadRef = {
        environmentId: activeProject.environmentId,
        threadId: ThreadId.make("thread-0"),
      };
      const shellTitled = (title: string) => ({ ...threadShell(activeProject.id, 0), title });
      const updateMetadata = vi.fn().mockResolvedValue({ _tag: "Success" });
      vi.mocked(useOrchestrationCommand).mockReturnValue(updateMetadata);
      vi.mocked(readEnvironmentScope).mockReturnValue(true);
      vi.mocked(useEnvironmentScope).mockReturnValue(true);
      vi.mocked(useProjects).mockReturnValue([activeProject]);
      vi.mocked(useQuietThreadShells).mockReturnValue([shellTitled("Fix the login redirect")]);
      vi.mocked(useThreadRouteTarget).mockReturnValue({
        kind: "server",
        threadRef: routeThreadRef,
      });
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
      const tree = () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      );
      await using screen = await render(tree());
      await userEvent.dblClick(screen.getByText("Fix the login redirect").first());
      const input = screen.getByRole("textbox", { name: "Thread title" });
      await expect.element(input).toHaveValue("Fix the login redirect");

      vi.mocked(useQuietThreadShells).mockReturnValue([shellTitled("Generated title")]);
      await screen.rerender(tree());
      await userEvent.keyboard(finish);

      await expect.element(input).not.toBeInTheDocument();
      expect(updateMetadata).not.toHaveBeenCalled();
    },
  );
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

describe("sidebar thread menu", () => {
  it("tells the menu whether the keyboard opened it", async () => {
    const activeProject = project("active");
    const thread = threadShell(activeProject.id, 0);
    const threadRef = { environmentId: activeProject.environmentId, threadId: thread.id };
    const show = vi.fn().mockResolvedValue(null);
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as unknown as LocalApi);
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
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
      routeThreadRef: threadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const row = screen.getByText("Thread 0").first();
    await expect.element(row).toBeInTheDocument();
    row.element().closest<HTMLElement>("[data-sidebar-row]")!.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(show.mock.lastCall?.[2]).toBe("keyboard");
    await userEvent.click(row, { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(show.mock.lastCall?.[2]).toBe("mouse");
  });
});

it("lists five threads per project folder until Show all reveals the rest", async () => {
  using stack = new DisposableStack();
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
  const alpha = project("Alpha");
  vi.mocked(useProjects).mockReturnValue([alpha]);
  vi.mocked(useQuietThreadShells).mockReturnValue(
    Array.from({ length: 7 }, (_, index) => threadShell(alpha.id, index + 1)),
  );
  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const rows = screen.getByText(/^Thread \d+$/);
  await vi.waitFor(() => expect(rows.all()).toHaveLength(5));
  await userEvent.click(screen.getByRole("button", { name: "Show all", exact: true }));
  await vi.waitFor(() => expect(rows.all()).toHaveLength(7));
  await userEvent.click(screen.getByRole("button", { name: "Show less", exact: true }));
  await vi.waitFor(() => expect(rows.all()).toHaveLength(5));
});

describe("sidebar settled pagination", () => {
  it("keeps the viewport in place when showing more settled threads", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const focusController = createWorkspaceFocusController(document);
    stack.defer(() => focusController.dispose());
    let loading = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => ({
      ...originalShelf(input),
      loading,
      retry: () => {
        loading = true;
      },
    }));
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${index}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    threads.unshift(threadShell(activeProject.id, 100));
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: { environmentId: activeProject.environmentId, threadId: threads[0]!.id },
    });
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
      routeThreadRef: { environmentId: activeProject.environmentId, threadId: threads[0]!.id },
    });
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
      <SidebarProvider
        {...workspaceAreaProps("sidebar", 0, "Threads")}
        style={{ height: 400, minHeight: 400 }}
      >
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const more = screen.getByRole("button", { name: "Show 25 more", exact: true });
    await expect.element(more).toBeInTheDocument();
    const moreButton = more.element() as HTMLButtonElement;
    const viewport = moreButton.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    viewport.style.height = "300px";
    viewport.style.maxHeight = "300px";
    moreButton.scrollIntoView({ block: "nearest" });
    const before = viewport.scrollTop;
    expect(before).toBeGreaterThan(0);
    moreButton.focus({ preventScroll: true });
    await act(() => moreButton.click());
    await expect
      .element(screen.getByRole("button", { name: "Loading", exact: true }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Loading", exact: true }))
      .toHaveFocus();
    expect(viewport.scrollTop).toBe(before);
    const loadedRows = screen.container.querySelectorAll("[data-thread-item]").length;
    await act(() => moreButton.click());
    expect(screen.container.querySelectorAll("[data-thread-item]")).toHaveLength(loadedRows);
  });
});
