import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import * as commandPalette from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import * as previewActions from "../components/preview/previewActionBus";
import * as newThreadHooks from "../hooks/useHandleNewThread";
import * as scratchHooks from "../hooks/useScratchProject";
import * as settings from "../hooks/useSettings";
import * as storage from "../hooks/useLocalStorage";
import * as threadActions from "../lib/chatThreadActions";
import * as entities from "../state/entities";
import * as projectsState from "../state/projects";
import * as session from "../state/session";
import { Atom } from "effect/reactivity";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import { installChatRouteCommands } from "./chatRouteCommands";
import * as dispatcher from "./dispatcher";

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

describe("new thread commands", () => {
  it("chat.new opens a new thread in the active thread's project directly", async () => {
    using stack = new DisposableStack();
    const zeCode = project("ze-code");
    const imageOpt = project("image-opt");
    const handleNewThread = vi.fn().mockResolvedValue(null);
    const startScratchThread = vi.fn().mockResolvedValue(undefined);
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
    });
    using _projects = vi.spyOn(entities, "readProjects").mockReturnValue([zeCode, imageOpt]);
    using _thread = vi.spyOn(entities, "readThreadShell").mockReturnValue({
      id: ThreadId.make("thread-1"),
      environmentId: zeCode.environmentId,
      projectId: zeCode.id,
    } as ReturnType<typeof entities.readThreadShell>);
    using _newThread = vi
      .spyOn(newThreadHooks, "createNewThreadHandler")
      .mockReturnValue(handleNewThread);
    using _scratch = vi.spyOn(scratchHooks, "createScratchProjectActions").mockReturnValue({
      scratchWorkspaceRootFor: () => "/scratch",
      scratchEnvironmentId: () => EnvironmentId.make("local"),
      openScratchProject: vi.fn().mockResolvedValue(null),
      startScratchThread,
    });
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});

    const router = {
      state: {
        matches: [
          {
            routeId: "/_chat/env/$environmentId/thread/$threadId",
            params: { environmentId: "local", threadId: "thread-1" },
          },
        ],
      },
    } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0]["chat.new"]!(event);
    await Promise.resolve();

    expect(openPicker).not.toHaveBeenCalled();
    expect(startScratchThread).not.toHaveBeenCalled();
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: zeCode.environmentId,
      projectId: zeCode.id,
    });
  });

  it("chat.new uses the single sidebar project filter when no thread is open", async () => {
    using stack = new DisposableStack();
    const zeCode = project("ze-code");
    const imageOpt = project("image-opt");
    const previousUi = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(previousUi, true));
    const imageOptKey = buildSidebarProjectSnapshots({
      projects: [zeCode, imageOpt],
      groupScratchProjects: true,
      settings: {
        sidebarProjectGroupingMode: DEFAULT_CLIENT_SETTINGS.sidebarProjectGroupingMode,
        sidebarProjectGroupingOverrides: DEFAULT_CLIENT_SETTINGS.sidebarProjectGroupingOverrides,
      },
      primaryEnvironmentId: EnvironmentId.make("local"),
      resolveEnvironmentLabel: () => null,
    }).find((group) => group.id === imageOpt.id)!.projectKey;
    useUiStateStore.setState({ sidebarProjectScopeKeys: [imageOptKey] });

    const handleNewThread = vi.fn().mockResolvedValue(null);
    const startScratchThread = vi.fn().mockResolvedValue(undefined);
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
    });
    using _projects = vi.spyOn(entities, "readProjects").mockReturnValue([zeCode, imageOpt]);
    using _newThread = vi
      .spyOn(newThreadHooks, "createNewThreadHandler")
      .mockReturnValue(handleNewThread);
    using _scratch = vi.spyOn(scratchHooks, "createScratchProjectActions").mockReturnValue({
      scratchWorkspaceRootFor: () => "/scratch",
      scratchEnvironmentId: () => EnvironmentId.make("local"),
      openScratchProject: vi.fn().mockResolvedValue(null),
      startScratchThread,
    });
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});

    const router = { state: { matches: [] } } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0]["chat.new"]!(event);
    await Promise.resolve();

    expect(openPicker).not.toHaveBeenCalled();
    expect(startScratchThread).not.toHaveBeenCalled();
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: imageOpt.environmentId,
      projectId: imageOpt.id,
    });
  });

  it("chat.new starts without a project when no thread or single filter is active", async () => {
    using stack = new DisposableStack();
    const previousUi = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(previousUi, true));
    useUiStateStore.setState({ sidebarProjectScopeKeys: [] });

    const handleNewThread = vi.fn().mockResolvedValue(null);
    const startScratchThread = vi.fn().mockResolvedValue(undefined);
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
    });
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("ze-code"), project("image-opt")]);
    using _newThread = vi
      .spyOn(newThreadHooks, "createNewThreadHandler")
      .mockReturnValue(handleNewThread);
    using _scratch = vi.spyOn(scratchHooks, "createScratchProjectActions").mockReturnValue({
      scratchWorkspaceRootFor: () => "/scratch",
      scratchEnvironmentId: () => EnvironmentId.make("local"),
      openScratchProject: vi.fn().mockResolvedValue(null),
      startScratchThread,
    });
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});

    const router = { state: { matches: [] } } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0]["chat.new"]!(event);
    await Promise.resolve();

    expect(openPicker).not.toHaveBeenCalled();
    expect(handleNewThread).not.toHaveBeenCalled();
    expect(startScratchThread).toHaveBeenCalledExactlyOnceWith(EnvironmentId.make("local"));
  });

  it("chat.new falls back to the project picker when scratch is unavailable", async () => {
    using stack = new DisposableStack();
    const previousUi = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(previousUi, true));
    useUiStateStore.setState({ sidebarProjectScopeKeys: [] });

    const handleNewThread = vi.fn().mockResolvedValue(null);
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
    });
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("ze-code"), project("image-opt")]);
    using _newThread = vi
      .spyOn(newThreadHooks, "createNewThreadHandler")
      .mockReturnValue(handleNewThread);
    using _scratch = vi.spyOn(scratchHooks, "createScratchProjectActions").mockReturnValue({
      scratchWorkspaceRootFor: () => null,
      scratchEnvironmentId: () => null,
      openScratchProject: vi.fn().mockResolvedValue(null),
      startScratchThread: vi.fn().mockResolvedValue(undefined),
    });
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});

    const router = { state: { matches: [] } } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0]["chat.new"]!(event);
    await Promise.resolve();

    expect(handleNewThread).not.toHaveBeenCalled();
    expect(openPicker).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
  });

  it("chat.newInProject opens the project picker directly", () => {
    using stack = new DisposableStack();
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = { state: { matches: [] } } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0]["chat.newInProject"]!(event);

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(openPicker).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
  });

  it("chat.newLocal keeps starting from the default project context", () => {
    using stack = new DisposableStack();
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: true,
    });
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")]);
    using _ready = vi
      .spyOn(projectsState, "defaultProjectFallbackReadyAtom")
      .mockReturnValue(Atom.make(true));
    using _storedProject = vi.spyOn(storage, "getLocalStorageItem").mockReturnValue("local:idle");
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using startLocal = vi.spyOn(threadActions, "startNewThreadFromContext").mockResolvedValue(true);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = { state: { matches: [] } } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0]["chat.newLocal"]!(event);

    expect(openPicker).not.toHaveBeenCalled();
    expect(startLocal).toHaveBeenCalledOnce();
    expect(startLocal.mock.calls[0]![0].defaultProjectRef).toEqual({
      environmentId: "local",
      projectId: "idle",
    });
  });
});

describe("preview commands", () => {
  it.each([
    { command: "preview.find", action: "find" },
    { command: "preview.refresh", action: "refresh" },
    { command: "preview.focusUrl", action: "focus-url" },
  ] as const)("$command reaches the right panel on a draft thread", ({ command, action }) => {
    const draftId = DraftId.make("draft-1");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(
        { environmentId: EnvironmentId.make("local"), projectId: ProjectId.make("active") },
        draftId,
      );
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.getState().clearDraftThread(draftId));
    using _scope = vi.spyOn(session, "readEnvironmentScope").mockReturnValue(true);
    using dispatch = vi.spyOn(previewActions, "dispatchPreviewAction").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      state: { matches: [{ routeId: "/_chat/draft/$draftId", params: { draftId } }] },
    } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0][command]!(event);

    expect(dispatch).toHaveBeenCalledWith(action);
  });

  it("preview.find leaves the key unclaimed on non-thread chat routes", () => {
    using dispatch = vi.spyOn(previewActions, "dispatchPreviewAction").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      state: { matches: [{ routeId: "/_chat/pull-requests", params: {} }] },
    } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    const result = register.mock.calls[0]![0]["preview.find"]!(event);

    expect(result).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
