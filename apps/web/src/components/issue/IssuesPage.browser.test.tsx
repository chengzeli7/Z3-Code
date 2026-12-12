import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ThreadId,
  type IssueCandidates,
  type IssueListEntry,
  type IssueListInput,
  type IssueListResult,
  type IssueSetStateInput,
  type IssueState,
} from "@t3tools/contracts";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

const selectedIssue = {
  who: "assigned",
  status: "open",
  selectedEnvironmentId: "env-1",
  selectedProjectId: "project-1",
  selectedHost: "linear.app",
  tracker: "linear",
  scope: "APP",
  key: "DEMO-101",
} as const;

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  newThread: vi.fn(async () => ({ draftId: "draft-1", threadId: "thread-new" })),
  refresh: vi.fn(),
  loadPage:
    vi.fn<
      (request: { input: IssueListInput }) => Promise<AsyncResult.AsyncResult<IssueListResult>>
    >(),
  setState: vi.fn<
    (request: {
      environmentId: EnvironmentId;
      input: IssueSetStateInput;
    }) => Promise<AsyncResult.AsyncResult<void, string>>
  >(async () => AsyncResult.success(undefined)),
  refreshIssueLists: vi.fn(),
  candidatesData: null as IssueCandidates | null,
  registry: null as unknown as AtomRegistry.AtomRegistry,
  detailReads: [] as Array<string>,
  requestedTargets: [] as Array<ReadonlyArray<{ environmentId: string; input: IssueListInput }>>,
  search: null as Record<string, string> | null,
  environments: [
    {
      environmentId: "env-1",
      label: "Z3 Code",
      serverConfig: { environment: { capabilities: { issues: true } } },
    },
  ] as Array<{
    environmentId: string;
    label: string;
    connection?: { phase: EnvironmentConnectionPhase };
    serverConfig: {
      environment: { capabilities: { issues: boolean; linearConfigured?: boolean } };
    };
  }>,
  visibleThreads: [] as ReadonlyArray<EnvironmentThreadShell>,
}));

const environmentId = EnvironmentId.make("env-1");
const remoteEnvironmentId = EnvironmentId.make("env-air");
const openAnswers = Atom.make<ReadonlyArray<readonly [EnvironmentId, IssueListResult]>>([]);
const closedAnswers = Atom.make<ReadonlyArray<readonly [EnvironmentId, IssueListResult]>>([]);
const openPending = Atom.make(false);

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useSearch: (() => state.search ?? selectedIssue) as never,
}));
vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => state.newThread) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useVisibleThreadShells: () => state.visibleThreads,
}));
vi.mock(import("~/state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    primaryServerKeybindingsAtom: Atom.make(DEFAULT_RESOLVED_KEYBINDINGS) as never,
  };
});
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    isReady: true,
    environments: state.environments,
  })) as never,
  useIssuesSupported: () => true,
}));
vi.mock(import("~/state/issues"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    issueEnvironment: {
      ...actual.issueEnvironment,
      candidates: ((target: Parameters<typeof actual.issueEnvironment.candidates>[0]) =>
        state.candidatesData !== null
          ? Atom.make(AsyncResult.success(state.candidatesData))
          : actual.issueEnvironment.candidates(target)) as never,
      detail: ((target: Parameters<typeof actual.issueEnvironment.detail>[0]) => {
        state.detailReads.push(JSON.stringify(target));
        return actual.issueEnvironment.detail(target);
      }) as never,
    },
    refreshIssueLists: (envId: EnvironmentId) => state.refreshIssueLists(envId),
    useIssueList: (
      targets: ReadonlyArray<{ environmentId: EnvironmentId; input: IssueListInput }>,
    ) => {
      state.requestedTargets.push(targets);
      const isClosed = targets.some((target) => target.input.state === "closed");
      const currentOpen = useAtomValue(openAnswers);
      const currentClosed = useAtomValue(closedAnswers);
      const isOpenPending = useAtomValue(openPending);
      return {
        answers: targets.length === 0 ? [] : isClosed ? currentClosed : currentOpen,
        readAnswers: () =>
          targets.length === 0 ? [] : state.registry.get(isClosed ? closedAnswers : openAnswers),
        isPending: targets.length === 0 ? false : isClosed ? false : isOpenPending,
        error: null,
        refresh: state.refresh,
        reload: () => {},
        retry: () => {},
      };
    },
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => {
  const { useAtomCommand } = await original();
  const { issueEnvironment } = await import("~/state/issues");
  return {
    useAtomCommand: (command, options) =>
      Object.is(command, issueEnvironment.listPage)
        ? (state.loadPage as never)
        : Object.is(command, issueEnvironment.setState)
          ? (state.setState as never)
          : useAtomCommand(command, options),
  };
});

import {
  ISSUES_PANEL_REF,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { IssuesPage } from "./IssuesPage";

function setup() {
  state.navigate.mockReset();
  state.newThread.mockClear();
  state.refresh.mockReset();
  state.loadPage.mockReset();
  state.setState.mockReset();
  state.setState.mockResolvedValue(AsyncResult.success(undefined));
  state.refreshIssueLists.mockReset();
  state.candidatesData = null;
  state.detailReads = [];
  state.requestedTargets = [];
  state.search = null;
  state.visibleThreads = [];
  state.environments = [
    {
      environmentId: "env-1",
      label: "Z3 Code",
      serverConfig: { environment: { capabilities: { issues: true } } },
    },
  ];
  const registry = AtomRegistry.make();
  registry.set(openAnswers, []);
  registry.set(closedAnswers, []);
  registry.set(openPending, false);
  state.registry = registry;
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

const panelSurfaces = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ISSUES_PANEL_REF).surfaces;

function linearEntry(overrides: Partial<IssueListEntry> = {}): IssueListEntry {
  const key = overrides.key ?? "DEMO-101";
  return {
    tracker: IssueTrackerKind.make("linear"),
    host: "linear.app",
    scope: "APP",
    key,
    displayKey: key,
    title: "Selected issue",
    url: `https://linear.app/acme/issue/${key}`,
    projectId: ProjectId.make("project-1"),
    projectTitle: "demo-app",
    state: { category: "open", name: "In Progress", workflowType: "started" },
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-02T00:00:00.000Z",
    closedAt: null,
    author: null,
    assignees: [],
    labels: [],
    commentCount: 0,
    priority: 2,
    ...overrides,
  };
}

function linearResult(entries: ReadonlyArray<IssueListEntry>): IssueListResult {
  return {
    viewers: { "linear.app": "alex" },
    trackers: [
      {
        tracker: IssueTrackerKind.make("github"),
        host: "github.com",
        projectCount: 4,
        configured: true,
        capabilities: null,
        detail: null,
      },
      {
        tracker: IssueTrackerKind.make("linear"),
        host: "linear.app",
        projectCount: 1,
        configured: true,
        capabilities: null,
        detail: null,
      },
    ],
    errors: [],
    entries,
    nextCursors: {},
  };
}

function githubOnlyResult(): IssueListResult {
  return {
    viewers: {},
    trackers: [
      {
        tracker: IssueTrackerKind.make("github"),
        host: "github.com",
        projectCount: 2,
        configured: true,
        capabilities: null,
        detail: null,
      },
    ],
    errors: [],
    entries: [],
    nextCursors: {},
  };
}

describe("IssuesPage (Linear)", () => {
  it("locks queries to linear.app assigned issues, groups Active/Backlog/Completed with Completed collapsed lazily, and sorts by priority", async () => {
    using setupState = setup();
    setupState.registry.set(openAnswers, [
      [
        environmentId,
        linearResult([
          linearEntry({
            key: "APP-20",
            title: "Low priority active",
            priority: 4,
            updatedAt: "2026-10-05T00:00:00.000Z",
          }),
          linearEntry({
            key: "APP-10",
            title: "Urgent active",
            priority: 1,
            updatedAt: "2026-10-01T00:00:00.000Z",
          }),
          linearEntry({
            key: "APP-30",
            title: "Backlog item",
            priority: 2,
            state: { category: "open", name: "Backlog", workflowType: "backlog" },
          }),
          linearEntry({
            tracker: IssueTrackerKind.make("github"),
            host: "github.com",
            scope: "owner/repo",
            key: "99",
            displayKey: "#99",
            title: "GitHub noise",
            url: "https://github.com/owner/repo/issues/99",
          }),
        ]),
      ],
    ]);
    setupState.registry.set(closedAnswers, [
      [
        environmentId,
        linearResult([
          linearEntry({
            key: "APP-40",
            title: "Completed item",
            priority: 3,
            state: {
              category: "closed",
              name: "Done",
              closeReason: "completed",
              workflowType: "completed",
            },
          }),
        ]),
      ],
    ]);
    state.search = { who: "assigned", status: "open" };

    await using screen = await render(
      <RegistryContext value={setupState.registry}>
        <IssuesPage />
      </RegistryContext>,
    );

    // Header is unified as Linear, and initial query only requests open assigned Linear issues.
    expect(screen.getByRole("heading", { name: "Linear" }).element()).toBeTruthy();
    expect(state.requestedTargets[0]).toEqual([
      {
        environmentId: "env-1",
        input: { host: "linear.app", state: "open", involvement: "assigned", limit: 100 },
      },
    ]);
    // Completed stays collapsed on initial load with zero closed query targets.
    expect(state.requestedTargets[1]).toEqual([]);

    // GitHub issues and environment labels like "Z3 Code" are never shown; Urgent sorts before Low within Active.
    expect(screen.container.textContent).not.toContain("GitHub noise");
    expect(screen.container.textContent).not.toContain("Z3 Code");
    const text = screen.container.textContent ?? "";
    expect(text.indexOf("Urgent active")).toBeLessThan(text.indexOf("Low priority active"));
    expect(text.indexOf("Low priority active")).toBeLessThan(text.indexOf("Backlog item"));
    expect(text).not.toContain("Completed item");

    // Expanding Completed lazily requests closed Linear issues and renders them.
    const completedToggle = screen
      .getByRole("button", { name: /Completed/ })
      .element() as HTMLButtonElement;
    expect(completedToggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(completedToggle);
    expect(completedToggle.getAttribute("aria-expanded")).toBe("true");
    await expect.element(screen.getByRole("button", { name: /Completed item/ })).toBeVisible();
    expect(
      state.requestedTargets.some((targets) =>
        targets.some(
          (target) => target.input.host === "linear.app" && target.input.state === "closed",
        ),
      ),
    ).toBe(true);

    // Cmd/Ctrl+F focuses the search box.
    const searchInput = screen
      .getByRole("searchbox", { name: "Search Linear issues" })
      .element() as HTMLInputElement;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true }));
    expect(document.activeElement).toBe(searchInput);
  });

  it("keeps loading skeleton instead of flashing No Linear team connected when a non-Linear environment answers first", async () => {
    using setupState = setup();
    state.environments = [
      {
        environmentId: remoteEnvironmentId,
        label: "MacBook Air",
        serverConfig: { environment: { capabilities: { issues: true } } },
      },
      {
        environmentId,
        label: "MacBook Pro",
        serverConfig: { environment: { capabilities: { issues: true } } },
      },
    ];
    setupState.registry.set(openPending, true);
    setupState.registry.set(openAnswers, [[remoteEnvironmentId, githubOnlyResult()]]);
    state.search = { who: "assigned", status: "open" };

    await using screen = await render(
      <RegistryContext value={setupState.registry}>
        <IssuesPage />
      </RegistryContext>,
    );

    expect(screen.getByRole("status", { name: "Loading Linear issues" }).element()).toBeTruthy();
    expect(screen.container.textContent).not.toContain("No Linear team connected");

    await act(() => {
      setupState.registry.set(openAnswers, [
        [remoteEnvironmentId, githubOnlyResult()],
        [environmentId, linearResult([linearEntry({ key: "APP-77", title: "Ready from local" })])],
      ]);
      setupState.registry.set(openPending, false);
    });

    await expect.element(screen.getByRole("button", { name: /Ready from local/ })).toBeVisible();
    expect(screen.container.textContent).not.toContain("No Linear team connected");
  });

  it("renders cached issues immediately with a subtle syncing state while background revalidation is pending", async () => {
    using setupState = setup();
    setupState.registry.set(openPending, true);
    setupState.registry.set(openAnswers, [
      [environmentId, linearResult([linearEntry({ key: "APP-88", title: "Cached issue" })])],
    ]);
    state.search = { who: "assigned", status: "open" };

    await using screen = await render(
      <RegistryContext value={setupState.registry}>
        <IssuesPage />
      </RegistryContext>,
    );

    await expect.element(screen.getByRole("button", { name: /Cached issue/ })).toBeVisible();
    expect(screen.container.textContent).toContain("Syncing…");
    expect(screen.container.textContent).not.toContain("No Linear team connected");
  });

  it("supports quick filters, keyboard navigation, and launching or opening a linked thread", async () => {
    using setupState = setup();
    state.visibleThreads = [
      {
        environmentId,
        id: ThreadId.make("thread-existing"),
        title: "Work on APP-1",
        archivedAt: null,
        updatedAt: "2026-10-05T00:00:00.000Z",
        issues: [
          {
            projectId: ProjectId.make("project-1"),
            tracker: IssueTrackerKind.make("linear"),
            host: "linear.app",
            scope: "APP",
            key: "APP-1",
            url: "https://linear.app/acme/issue/APP-1",
            displayKey: "APP-1",
            title: "Urgent started issue",
            source: "manual",
          },
        ],
      } as unknown as EnvironmentThreadShell,
    ];
    setupState.registry.set(openAnswers, [
      [
        environmentId,
        linearResult([
          linearEntry({
            key: "APP-1",
            title: "Urgent started issue",
            priority: 1,
            state: { category: "open", name: "In Progress", workflowType: "started" },
          }),
          linearEntry({
            key: "APP-2",
            title: "Low todo issue",
            priority: 4,
            state: { category: "open", name: "Todo", workflowType: "unstarted" },
          }),
        ]),
      ],
    ]);
    state.search = { who: "assigned", status: "open" };

    await using screen = await render(
      <RegistryContext value={setupState.registry}>
        <IssuesPage />
      </RegistryContext>,
    );

    // Quick filter: Urgent & High hides the low-priority row.
    const urgentFilter = screen.getByRole("button", { name: /Urgent & High/ });
    await userEvent.click(urgentFilter);
    await expect
      .element(screen.getByRole("button", { name: /Urgent started issue/ }))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Low todo issue");

    // Clear quick filter restores both rows.
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await expect.element(screen.getByRole("button", { name: /Low todo issue/ })).toBeVisible();

    // Keyboard J highlights first row, Enter opens its detail panel, R refreshes.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    await expect
      .element(screen.getByRole("button", { name: /Urgent started issue/ }))
      .toHaveAttribute("aria-current", "true");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ISSUES_PANEL_REF)
        .isOpen,
    ).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ISSUES_PANEL_REF)
        .isOpen,
    ).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }));
    expect(state.refresh).toHaveBeenCalledTimes(1);

    // Clicking Start thread on unlinked APP-2 launches a new draft thread seeded with the issue.
    await userEvent.click(screen.getByRole("button", { name: "Start a thread for APP-2" }));
    expect(state.newThread).toHaveBeenCalledTimes(1);
    expect(state.newThread).toHaveBeenCalledWith(
      { environmentId: "env-1", projectId: "project-1" },
      expect.objectContaining({
        prompt: expect.stringContaining("APP-2: Low todo issue"),
      }),
    );
  });

  it("hides the issue panel when Back clears the selection and reopens it on Forward", async () => {
    using setupState = setup();
    setupState.registry.set(openAnswers, [
      [environmentId, linearResult([linearEntry({ key: "DEMO-101", title: "Selected issue" })])],
    ]);
    const listOnly = { who: "assigned", status: "open" };
    state.search = listOnly;
    const ui = () => (
      <RegistryContext value={setupState.registry}>
        <IssuesPage />
      </RegistryContext>
    );
    await using screen = await render(ui());
    const row = screen.getByRole("button", { name: /Selected issue/ });
    const panelOpen = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ISSUES_PANEL_REF)
        .isOpen;

    await act(() => (row.element() as HTMLButtonElement).click());
    state.search = selectedIssue;
    await screen.rerender(ui());
    await expect.element(row).toHaveAttribute("aria-current", "true");
    const tabs = panelSurfaces();

    state.search = listOnly;
    await screen.rerender(ui());
    await expect.element(row).not.toHaveAttribute("aria-current");
    expect(panelOpen()).toBe(false);
    expect(panelSurfaces()).toEqual(tabs);

    state.search = selectedIssue;
    await screen.rerender(ui());
    await expect.element(row).toHaveAttribute("aria-current", "true");
    expect(panelOpen()).toBe(true);
  });

  it("skips remote environments without Linear configured or disconnected so no request or timeout fires", async () => {
    using setupState = setup();
    const sleepingEnvId = EnvironmentId.make("env-sleep");
    state.environments = [
      {
        environmentId,
        label: "MacBook Pro",
        connection: { phase: "connected" },
        serverConfig: { environment: { capabilities: { issues: true, linearConfigured: true } } },
      },
      {
        environmentId: remoteEnvironmentId,
        label: "MacBook Air",
        connection: { phase: "connected" },
        serverConfig: { environment: { capabilities: { issues: true, linearConfigured: false } } },
      },
      {
        environmentId: sleepingEnvId,
        label: "Old Sleeping Air",
        connection: { phase: "reconnecting" },
        serverConfig: { environment: { capabilities: { issues: true } } },
      },
    ];
    setupState.registry.set(openAnswers, [
      [environmentId, linearResult([linearEntry({ key: "APP-55", title: "Local Linear issue" })])],
    ]);
    state.search = { who: "assigned", status: "open" };

    await using screen = await render(
      <RegistryContext value={setupState.registry}>
        <IssuesPage />
      </RegistryContext>,
    );

    await expect.element(screen.getByRole("button", { name: /Local Linear issue/ })).toBeVisible();
    expect(state.requestedTargets[0]).toEqual([
      {
        environmentId: "env-1",
        input: { host: "linear.app", state: "open", involvement: "assigned", limit: 100 },
      },
    ]);
  });

  it("changes status inline with optimistic cross-section move, silent sync, and rollback on failure", async () => {
    using setupState = setup();
    const workflowStates: ReadonlyArray<IssueState> = [
      { category: "open", name: "Backlog", workflowType: "backlog" },
      { category: "open", name: "Todo", workflowType: "unstarted" },
      { category: "open", name: "In Progress", workflowType: "started" },
      { category: "closed", name: "Done", closeReason: "completed", workflowType: "completed" },
    ];
    state.candidatesData = {
      labels: [],
      assignees: [],
      states: [...workflowStates],
      truncated: false,
    };

    let resolveFirstWrite!: (result: AsyncResult.AsyncResult<void, string>) => void;
    state.setState.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstWrite = resolve;
        }),
    );

    const activeEntry = linearEntry({
      key: "APP-201",
      title: "Inline status test",
      state: { category: "open", name: "In Progress", workflowType: "started" },
    });
    setupState.registry.set(openAnswers, [[environmentId, linearResult([activeEntry])]]);
    state.search = { who: "assigned", status: "open" };

    await using screen = await render(
      <RegistryContext value={setupState.registry}>
        <IssuesPage />
      </RegistryContext>,
    );

    const statusTrigger = screen.getByRole("button", { name: "Change status: In Progress" });
    await userEvent.click(statusTrigger);
    // Clicking the status button must not open the detail panel.
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ISSUES_PANEL_REF)
        .isOpen,
    ).toBe(false);

    // Pick Backlog: row immediately moves into Backlog section before the RPC resolves.
    const backlogOption = page.getByRole("menuitemradio", { name: "Backlog" });
    await expect.element(backlogOption).toBeVisible();
    await userEvent.click(backlogOption);

    await expect
      .element(screen.getByRole("button", { name: "Change status: Backlog" }))
      .toBeVisible();
    expect(screen.getByRole("button", { name: /Backlog\s*1/ }).element()).toBeTruthy();
    expect(state.setState).toHaveBeenCalledWith({
      environmentId,
      input: {
        projectId: ProjectId.make("project-1"),
        tracker: IssueTrackerKind.make("linear"),
        host: "linear.app",
        scope: "APP",
        key: "APP-201",
        state: "Backlog",
      },
    });

    // Resolve first write -> silent refresh triggers and state stays Backlog.
    await act(async () => {
      resolveFirstWrite(AsyncResult.success(undefined));
    });
    expect(state.refreshIssueLists).toHaveBeenCalledWith(environmentId);
    await expect
      .element(screen.getByRole("button", { name: "Change status: Backlog" }))
      .toBeVisible();

    // Update server answer to reflect Backlog so second write starts from converged state.
    await act(() => {
      setupState.registry.set(openAnswers, [
        [
          environmentId,
          linearResult([
            {
              ...activeEntry,
              state: { category: "open", name: "Backlog", workflowType: "backlog" },
            },
          ]),
        ],
      ]);
    });

    // Second write fails: optimistic move to Done rolls back cleanly to Backlog.
    state.setState.mockResolvedValueOnce(AsyncResult.failure(Cause.fail("Linear rejected update")));
    await userEvent.click(screen.getByRole("button", { name: "Change status: Backlog" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Done" }));

    await expect
      .element(screen.getByRole("button", { name: "Change status: Backlog" }))
      .toBeVisible();
  });

  it("copies the open issue link on Cmd/Ctrl+Shift+C with feedback", async () => {
    using setupState = setup();
    setupState.registry.set(openAnswers, [
      [
        environmentId,
        linearResult([
          linearEntry({
            key: "APP-7",
            title: "Selected issue",
            url: "https://linear.app/acme/issue/APP-7",
          }),
        ]),
      ],
    ]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    using _clipboard = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const ui = () => (
      <RegistryContext value={setupState.registry}>
        <IssuesPage />
      </RegistryContext>
    );
    await using screen = await render(ui());
    const row = screen.getByRole("button", { name: /Selected issue/ });
    await act(() => (row.element() as HTMLButtonElement).click());

    await act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "C",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(writeText).toHaveBeenCalledWith("https://linear.app/acme/issue/APP-7");
  });
});
