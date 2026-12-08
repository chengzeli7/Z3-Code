import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  type IssueListEntry,
  type IssueListInput,
  type IssueListResult,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

const selectedIssue = {
  who: "assigned",
  status: "open",
  selectedEnvironmentId: "env-1",
  selectedProjectId: "project-1",
  selectedHost: "linear.app",
  tracker: "linear",
  scope: "APP",
  key: "APP-18028",
} as const;

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  loadPage:
    vi.fn<
      (request: { input: IssueListInput }) => Promise<AsyncResult.AsyncResult<IssueListResult>>
    >(),
  registry: null as unknown as AtomRegistry.AtomRegistry,
  detailReads: [] as Array<string>,
  requestedTargets: [] as Array<ReadonlyArray<{ environmentId: string; input: IssueListInput }>>,
  search: null as Record<string, string> | null,
}));

const environmentId = EnvironmentId.make("env-1");
const openAnswers = Atom.make<ReadonlyArray<readonly [EnvironmentId, IssueListResult]>>([]);
const closedAnswers = Atom.make<ReadonlyArray<readonly [EnvironmentId, IssueListResult]>>([]);

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useSearch: (() => state.search ?? selectedIssue) as never,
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
    environments: [
      {
        environmentId: "env-1",
        label: "Z3 Code",
        serverConfig: { environment: { capabilities: { issues: true } } },
      },
    ],
  })) as never,
  useIssuesSupported: () => true,
}));
vi.mock(import("~/state/issues"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    issueEnvironment: {
      ...actual.issueEnvironment,
      detail: ((target: Parameters<typeof actual.issueEnvironment.detail>[0]) => {
        state.detailReads.push(JSON.stringify(target));
        return actual.issueEnvironment.detail(target);
      }) as never,
    },
    useIssueList: (
      targets: ReadonlyArray<{ environmentId: EnvironmentId; input: IssueListInput }>,
    ) => {
      state.requestedTargets.push(targets);
      const isClosed = targets.some((target) => target.input.state === "closed");
      const currentOpen = useAtomValue(openAnswers);
      const currentClosed = useAtomValue(closedAnswers);
      return {
        answers: targets.length === 0 ? [] : isClosed ? currentClosed : currentOpen,
        readAnswers: () =>
          targets.length === 0 ? [] : state.registry.get(isClosed ? closedAnswers : openAnswers),
        isPending: false,
        error: null,
        refresh: () => {},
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
  state.loadPage.mockReset();
  state.detailReads = [];
  state.requestedTargets = [];
  state.search = null;
  const registry = AtomRegistry.make();
  state.registry = registry;
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

const panelSurfaces = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ISSUES_PANEL_REF).surfaces;

function linearEntry(overrides: Partial<IssueListEntry> = {}): IssueListEntry {
  const key = overrides.key ?? "APP-18028";
  return {
    tracker: IssueTrackerKind.make("linear"),
    host: "linear.app",
    scope: "APP",
    key,
    displayKey: key,
    title: "Selected issue",
    url: `https://linear.app/acme/issue/${key}`,
    projectId: ProjectId.make("project-1"),
    projectTitle: "emochi-android",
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
    viewers: { "linear.app": "chengze" },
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

  it("hides the issue panel when Back clears the selection and reopens it on Forward", async () => {
    using setupState = setup();
    setupState.registry.set(openAnswers, [
      [environmentId, linearResult([linearEntry({ key: "APP-18028", title: "Selected issue" })])],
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
});
