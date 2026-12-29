import {
  EnvironmentId,
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadFamily,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { ScrollArea } from "../ui/scroll-area";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  commandSucceeds: false,
  command: vi.fn(),
  canOperate: false,
  relatedShells: [] as unknown[],
  remoteShells: new Map<string, { title: string }>(),
  connectedEnvironment: null as EnvironmentId | null,
  family: null as OrchestrationV2ThreadFamily | null,
  familyQuery: {},
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  threadTitles: {} as Record<string, string>,
  threadTitlesLookup: "settled" as "settled" | "pending" | "failed",
  archivedThreads: [] as unknown[],
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) =>
    atom === null
      ? { data: null, isSuccess: false, isPending: false }
      : atom === state.familyQuery || state.threadTitlesLookup === "settled"
        ? {
            data: atom === state.familyQuery ? state.family : state.threadTitles,
            isSuccess: true,
            isPending: false,
            error: null,
          }
        : {
            data: null,
            isSuccess: false,
            isPending: state.threadTitlesLookup === "pending",
            error: state.threadTitlesLookup === "failed" ? "Lookup failed" : null,
          }) as never,
}));

vi.mock(import("../../state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadFamily: () => state.familyQuery as never,
    },
  };
});

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((_atom: unknown, select: unknown) => (select ? state.canOperate : false)) as never,
}));

vi.mock(import("../../state/entities"), () => ({
  readThreadShell: ((ref: { threadId: ThreadId }) => {
    const source = state.relatedShells.find(
      (item) => (item as { id: string }).id === ref.threadId,
    ) as { lineage: unknown } | undefined;
    return source ? { source, lineage: source.lineage } : null;
  }) as never,
  useReopenedRemoteTasks: () => new Set(),
  useQuietThreadShell: ((ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null) as never,
  useQuietThreadShellSelector: ((
    ref: { environmentId: EnvironmentId; threadId: ThreadId } | null,
    select: (shell: { title: string } | null) => unknown,
  ) =>
    select(
      ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null,
    )) as never,
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null ? null : { projection: state.projection }) as never,
  useThreadRelationshipShells: (() =>
    state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells]) as never,
  useProjects: (() => []) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useAnyEnvironmentHiding: (() => false) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  // The click rule reads the client setting, whose module asks for these.
  useEnvironments: (() => []) as never,
  usePrimaryEnvironment: (() => null) as never,
  useEnvironment: ((id: EnvironmentId | null) =>
    id !== null && id === state.connectedEnvironment
      ? { label: "Linked machine", connection: { phase: "connected" } }
      : null) as never,
  useEnvironmentProvidersIgnoringCheckedAt: () => state.providers,
}));
vi.mock(import("../../state/peerLinks"), () => ({
  peerLinkEnvironment: { readThread: {} } as never,
  useLinkedEnvironments: (() => new Map()) as never,
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  refreshArchivedThreadsForEnvironment: vi.fn(),
  readArchivedThreadShell: () => null,
  useArchivedThreadSnapshots: (() => ({
    snapshots: [{ environmentId: "environment", snapshot: { threads: state.archivedThreads } }],
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: unknown) => async (input: unknown) => {
    state.command(command, input);
    return state.commandSucceeds
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error("Connection lost")));
  }) as never,
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { act, fakeTimers, render } from "../../../test/render";
import { isMacPlatform } from "../../lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { useClosedViewStore } from "../../closedViewStore";
import { threadEnvironment } from "../../state/threads";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { ToastProvider } from "../ui/toast";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("fork");

function setup() {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  state.commandSucceeds = false;
  state.command.mockClear();
  state.canOperate = false;
  state.relatedShells = [];
  state.remoteShells.clear();
  state.connectedEnvironment = null;
  state.family = null;
  state.providers = new Map();
  state.threadTitles = { source: "Source" };
  state.threadTitlesLookup = "settled";
  state.archivedThreads = [];
  state.projection = {
    thread: {
      id: threadId,
      title: "Fork",
      activeProviderThreadId: null,
      lineage: { parentThreadId: ThreadId.make("source"), relationshipToParent: "fork" },
      forkedFrom: null,
    },
    runs: [{ id: "run", ordinal: 1, status: "completed" }],
    subagents: [],
    contextTransfers: [],
    providerThreads: [],
    providerSessions: [{ id: "session", status: "ready" }],
  };
}

it.each([["merge", "Could not merge back"]])(
  "clears the previous %s error after a successful retry",
  async (action, title) => {
    setup();
    await using screen = await render(
      <ToastProvider timeout={0}>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={threadId}
          showLineage
          showSideChats
        />
      </ToastProvider>,
      { router: "/environment/fork" },
    );

    const runAction = async () => {
      if (action === "merge") {
        await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
      } else {
        await screen.getByRole("button", { name: "More thread actions" }).click();
        await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
      }
    };

    await runAction();
    await expect.element(page.getByText(title, { exact: true })).toBeVisible();
    expect(screen.router?.state.location.pathname).toBe("/environment/fork");

    state.commandSucceeds = true;
    await runAction();

    await expect.element(page.getByText(title, { exact: true })).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe(
        action === "merge" ? "/environment/source" : "/environment/fork",
      );
    });
    if (action === "disconnect") {
      await expect
        .element(screen.getByRole("button", { name: "More thread actions" }))
        .toBeEnabled();
    }
  },
);

it("waits for the title lookup before showing a transfer whose thread has no shell", async () => {
  setup();
  const deletedSideChat = "deleted-side-chat";
  state.projection = {
    ...(state.projection as object),
    contextTransfers: [
      {
        sourceThreadId: threadId,
        targetThreadId: ThreadId.make(deletedSideChat),
        status: "completed",
      },
    ],
  };
  const panel = (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats
    />
  );

  state.threadTitlesLookup = "pending";
  const pending = await render(panel);
  await expect.element(pending.getByText("source", { exact: true })).toBeVisible();
  expect(pending.container.textContent).not.toContain(deletedSideChat);
  await pending[Symbol.asyncDispose]();

  state.threadTitlesLookup = "failed";
  await using failed = await render(panel);
  await expect.element(failed.getByText(deletedSideChat, { exact: true })).toBeVisible();
});

it("opens an idle child beside the thread, and in its place with the modifier", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("omitted-child");
  const environmentId = EnvironmentId.make("local");
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Idle child",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  const partners = screen.getByRole("button", { name: /Partners/ });
  await expect.element(partners.getByText("History 1", { exact: true })).toBeVisible();
  await partners.click();
  const history = screen.getByRole("button", { name: "Completed partners (1)" });
  await expect.element(history).toHaveAttribute("aria-expanded", "false");
  const child = screen.getByRole("button", { name: /Idle child/ });
  await expect.element(child).not.toBeInTheDocument();
  await history.click();
  await expect.element(child).toBeEnabled();
  const title = screen.getByText("Idle child", { exact: true }).element();
  expect(getComputedStyle(title).fontSize).toBe("12px");
  expect(getComputedStyle(title).fontWeight).toBe("400");
  expect(child.element().getBoundingClientRect().height).toBe(28);
  expect(getComputedStyle(child.element()).columnGap).toBe("6px");
  expect(child.element().querySelector("svg")?.getBoundingClientRect().width).toBe(12);
  await partners.click();
  await expect.element(child).not.toBeInTheDocument();
  await partners.click();
  await history.click();
  const panelRef = scopeThreadRef(environmentId, projection.thread.id);
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef);
  await child.click();
  expect(panel()).toMatchObject({
    isOpen: true,
    activeSurfaceId: "thread:omitted-child",
    surfaces: [{ kind: "thread", threadId: childId }],
  });
  expect(screen.router?.state.location.pathname).toBe("/");
  // Idle children can be omitted from the shell; the route loads the child's own detail.
  await child.click({ modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"] });
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/local/omitted-child"),
  );
  expect(panel().surfaces).toHaveLength(1);
});

it("keeps focus on the list when Show more pages reveal the last rows", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const environmentId = EnvironmentId.make("local");
  const { updatedAt } = projection.thread;
  state.projection = {
    ...projection,
    subagents: Array.from({ length: 7 }, (_, index) => ({
      id: NodeId.make(`agent-${index}`),
      threadId: projection.thread.id,
      runId: null,
      parentNodeId: NodeId.make("parent"),
      origin: "app_owned",
      createdBy: "agent",
      driver: "codex",
      providerInstanceId: projection.thread.providerInstanceId,
      providerThreadId: null,
      childThreadId: ThreadId.make(`omitted-child-${index}`),
      nativeTaskRef: null,
      prompt: `Inspect the change part ${index}`,
      title: `Agent ${index}`,
      model: null,
      status: "completed",
      result: null,
      startedAt: null,
      completedAt: updatedAt,
      updatedAt,
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Partners/ }).click();
  await screen.getByRole("button", { name: "Completed partners (7)" }).click();
  await screen.getByRole("button", { name: "Show 1 more" }).click();
  await expect.element(screen.getByRole("list", { name: "Completed partners" })).toHaveFocus();
});

it("shows a lineage thread's full title in its tooltip", async () => {
  setup();
  const longTitle = "Compare the lineage tooltip against a title that the row truncates";
  const sourceThread = {
    ...(state.projection as { thread: Record<string, unknown> }).thread,
    id: "source",
    title: longTitle,
    lineage: { parentThreadId: null, relationshipToParent: null },
  };
  state.relatedShells = [sourceThread];
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
  );

  await userEvent.hover(page.getByText(longTitle, { exact: true }));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
});

const sideId = ThreadId.make("side");
const parent = scopeThreadRef(environmentId, threadId);
function renderSideChat(status = "completed", title = "Release notes") {
  setup();
  state.canOperate = true;
  state.relatedShells = [
    {
      id: sideId,
      title,
      status,
      lineage: {
        parentThreadId: threadId,
        relationshipToParent: "fork",
        rootThreadId: threadId,
        sideChat: true,
      },
    },
  ];
  return render(
    <ToastProvider timeout={0}>
      <ConfirmDialogHost />
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage={false}
        showSideChats
      />
    </ToastProvider>,
  );
}

const deleteButton = () => page.getByRole("button", { name: "Delete side chat Release notes" });
const tabs = (ref = parent) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.map(
    (tab) => tab.id,
  );

it("reveals the action on keyboard focus without moving the title in a narrow panel", async () => {
  const title = "Release notes for a very long side chat that will not fit";
  await using _screen = await renderSideChat("completed", title);
  const label = page.getByText(title, { exact: true }).element();
  const row = label.closest("li")!;
  row.style.width = "240px";
  const button = page
    .getByRole("button", { name: `Delete side chat ${title}` })
    .element() as HTMLButtonElement;
  const before = label.getBoundingClientRect();
  expect(label.scrollWidth).toBeGreaterThan(before.width);
  expect(getComputedStyle(button.parentElement!).opacity).toBe("0");
  await act(async () => button.focus());
  expect(getComputedStyle(button.parentElement!).opacity).toBe("1");
  expect(label.getBoundingClientRect().width).toBe(before.width);
  expect(before.right).toBeLessThanOrEqual(button.getBoundingClientRect().left);
  expect(row.getBoundingClientRect().height).toBe(32);
});

it("confirms deletion and closes only the deleted side chat across panel hosts", async () => {
  await using _screen = await renderSideChat();
  const other = scopeThreadRef(EnvironmentId.make("other"), threadId);
  const secondHost = scopeThreadRef(environmentId, ThreadId.make("second-host"));
  const side = scopeThreadRef(environmentId, sideId);
  const panels = useRightPanelStore.getState();
  panels.openThread(parent, ThreadId.make("sibling"));
  panels.openThread(parent, sideId);
  panels.openThread(other, sideId);
  panels.openThread(secondHost, sideId);
  panels.openThread(side, ThreadId.make("sibling"));
  state.commandSucceeds = true;
  await userEvent.hover(page.getByText("Release notes", { exact: true }));
  await deleteButton().click();
  await expect.element(page.getByText('Delete side chat "Release notes"?')).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(state.command).not.toHaveBeenCalled();
  expect(tabs()).toContain("thread:side");
  await userEvent.hover(page.getByText("Release notes", { exact: true }));
  await deleteButton().click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await vi.waitFor(() => expect(tabs()).not.toContain("thread:side"));
  expect(state.command).toHaveBeenCalledExactlyOnceWith(threadEnvironment.delete, {
    environmentId,
    input: { threadId: sideId },
  });
  expect(tabs()).toContain("thread:sibling");
  expect(tabs(other)).toContain("thread:side");
  expect(tabs(secondHost)).not.toContain("thread:side");
  expect(tabs(side)).toEqual([]);
  expect(
    useClosedViewStore
      .getState()
      .entries.some((entry) => entry.kind === "panel-tab" && entry.surface.id === "thread:side"),
  ).toBe(false);
});

it("does not queue a second confirmation on rapid clicks", async () => {
  await using _screen = await renderSideChat();
  const button = deleteButton().element() as HTMLButtonElement;
  await act(async () => {
    button.click();
    button.click();
  });
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  expect(state.command).not.toHaveBeenCalled();
});

it("keeps the tab on deletion failure and reports the error", async () => {
  await using _screen = await renderSideChat();
  useRightPanelStore.getState().openThread(parent, sideId);
  await userEvent.hover(page.getByText("Release notes", { exact: true }));
  await deleteButton().click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.element(page.getByText("Could not delete the side chat")).toBeVisible();
  expect(tabs()).toContain("thread:side");
});

it.each(["running", "waiting", "queued", "preparing", "starting"])(
  "blocks deletion while %s",
  async (status) => {
    await using _screen = await renderSideChat(status);
    await expect.element(deleteButton()).toHaveAttribute("aria-disabled", "true");
    await act(async () => {
      (deleteButton().element() as HTMLButtonElement).click();
    });
    expect(state.command).not.toHaveBeenCalled();
    expect(page.getByRole("alertdialog").query()).toBeNull();
  },
);

it("rechecks the side chat after confirmation", async () => {
  await using _screen = await renderSideChat();
  await userEvent.hover(page.getByText("Release notes", { exact: true }));
  await deleteButton().click();
  state.relatedShells = [{ ...(state.relatedShells[0] as object), activeRunId: "new-run" }];
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.element(page.getByText("Stop this side chat before deleting it.")).toBeVisible();
  expect(state.command).not.toHaveBeenCalled();
});

it("shows a side chat's full title in its tooltip", async () => {
  setup();
  const longTitle = "Side chat question with a title that the side chat row truncates";
  state.relatedShells = [
    {
      id: "side",
      title: longTitle,
      lineage: {
        parentThreadId: threadId,
        relationshipToParent: "fork",
        rootThreadId: threadId,
        sideChat: true,
      },
    },
  ];
  await using _screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage={false}
      showSideChats
    />,
  );

  expect(page.getByRole("button", { name: /Delete side chat/ }).query()).toBeNull();
  await userEvent.hover(page.getByText(longTitle, { exact: true }));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
});

it("shows a remote subagent's full title in its tooltip even when its environment is unavailable", async () => {
  setup();
  const longTitle = "Investigate a remote subagent issue across linked environments";
  const remoteEnvId = EnvironmentId.make("remote-env");
  const remoteThreadId = ThreadId.make("remote-thread");
  const now = DateTime.makeUnsafe("2026-10-31T20:00:00.000Z");
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: longTitle,
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
        remoteChild: {
          environmentId: remoteEnvId,
          threadId: remoteThreadId,
          label: "Remote VM with a long machine name in the office",
        },
      },
    ],
  };
  await using screen = await render(
    <div style={{ width: 320 }}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={threadId}
        showLineage
        showSideChats={false}
      />
    </div>,
    { router: "/environment/fork" },
  );

  // A finished remote task sits with the other finished agents, not in its own list.
  await expect
    .element(screen.getByRole("button", { name: new RegExp(longTitle) }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Partners/ }).click();
  await screen.getByRole("button", { name: "Completed partners (1)" }).click();
  const row = screen.getByRole("button", { name: new RegExp(longTitle) });
  // A long environment label must not squeeze the title out of the row.
  const title = page.getByText(longTitle, { exact: true }).element();
  expect(title.clientWidth).toBeGreaterThan(0);
  expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
  expect(getComputedStyle(title).textOverflow).toBe("ellipsis");
  expect(getComputedStyle(title).fontSize).toBe("12px");
  const dot = row.element().querySelector("[aria-hidden=true].rounded-full");
  expect(dot?.getBoundingClientRect().right).toBeLessThan(title.getBoundingClientRect().left);
  await userEvent.hover(row);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
  // This client is not connected there, so the row reads the thread through this environment.
  expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
    "Read the thread on Remote VM with a long machine name in the office",
  );

  await row.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
});

it("keeps remote subagents in Partners as they finish", async () => {
  setup();
  const remoteTitle = "Remote subagent running on a linked machine";
  state.relatedShells = [
    {
      id: ThreadId.make("finished-local-agent"),
      title: "Finished local agent",
      lineage: { parentThreadId: threadId, relationshipToParent: "subagent" },
      activityRunStatus: "completed",
    },
  ];
  using _timers = fakeTimers();
  vi.setSystemTime(new Date("2026-11-23T12:12:00.000Z"));
  const startedAt = DateTime.makeUnsafe("2026-11-23T12:00:00.000Z");
  const runningProjection = {
    ...(state.projection as Record<string, unknown>),
    subagents: [
      {
        id: NodeId.make("remote-agent"),
        threadId,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "remote",
        providerInstanceId: "provider",
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Run remote task",
        title: remoteTitle,
        model: null,
        status: "running",
        result: null,
        startedAt,
        completedAt: null,
        updatedAt: startedAt,
        remoteChild: {
          environmentId: EnvironmentId.make("remote-env"),
          threadId: ThreadId.make("remote-thread"),
          label: "127x05",
        },
      },
    ],
  };
  const panel = () => (
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />
  );
  state.projection = runningProjection;
  await using screen = await render(panel(), { router: "/environment/fork" });

  // Assert synchronously: expect.element polls on timers this test fakes.
  const partners = screen.getByRole("button", { name: /Partners/ });
  const row = screen.getByRole("button", { name: new RegExp(remoteTitle) });
  expect(partners.element().getAttribute("aria-expanded")).toBe("false");
  expect(partners.element().getAttribute("aria-description")).toBe("1 running");
  expect(row.query()).toBeNull();
  expect(partners.element().querySelector(".bg-info")).not.toBeNull();
  expect(partners.element().textContent).toContain("1 running");
  expect(partners.element().textContent).not.toContain("2");

  const partnersButton = partners.element();
  if (!(partnersButton instanceof HTMLElement)) {
    throw new Error("Expected Partners toggle to be an HTMLElement");
  }
  await act(() => partnersButton.click());
  expect(row.element().textContent).toContain("12m");
  const list = row.element().closest("ul");
  expect(list?.firstElementChild?.textContent).toContain(remoteTitle);
  expect(screen.getByText("Finished local agent").query()).toBeNull();

  const [agent] = runningProjection.subagents;
  state.projection = {
    ...runningProjection,
    subagents: [{ ...agent, status: "completed", completedAt: startedAt }],
  };
  await screen.rerender(panel());
  expect(partners.element().getAttribute("aria-expanded")).toBe("true");
  expect(partners.element().getAttribute("aria-description")).toBeNull();
  expect(partners.element().querySelector(".bg-info")).toBeNull();
  expect(partners.element().textContent).toContain("History 2");
  expect(row.query()).toBeNull();
  const finished = screen.getByRole("button", { name: "Completed partners (2)" }).element();
  if (!(finished instanceof HTMLElement)) throw new Error("Missing history control");
  await act(() => finished.click());
  expect(row.query()).not.toBeNull();
});

it("explains why Merge back is unavailable before the fork completes a run", async () => {
  setup();
  state.projection = { ...(state.projection as Record<string, unknown>), runs: [] };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  const mergeBack = screen.getByRole("button", { name: "Merge back to source conversation" });
  await userEvent.hover(mergeBack);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      "Complete a run in this fork before merging it back",
    ),
  );

  state.commandSucceeds = true;
  await mergeBack.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
});

it("shows a delegated-from thread's full title in its tooltip even when its environment is unavailable", async () => {
  setup();
  const longTitle = "Parent task delegated from another machine that has a long description";
  state.projection = {
    ...(state.projection as Record<string, unknown>),
    thread: {
      ...(state.projection as { thread: Record<string, unknown> }).thread,
      delegatedFrom: {
        environmentId: EnvironmentId.make("parent-env"),
        threadId: ThreadId.make("parent-thread"),
        title: longTitle,
      },
    },
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={threadId}
      showLineage
      showSideChats={false}
    />,
    { router: "/environment/fork" },
  );

  const row = screen.getByRole("button", { name: new RegExp(longTitle) });
  await userEvent.hover(row);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(longTitle),
  );
  expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
    "Delegated from a linked environment. Connect to it to open the parent thread.",
  );

  await row.click({ force: true });
  expect(screen.router?.state.location.pathname).toBe("/environment/fork");
});

it("hides a deleted fork and keeps unloaded and archived forks with their current titles", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.threadTitles = { "unloaded-fork": "Unloaded fork", "archived-fork": "Archived fork" };
  state.archivedThreads = [
    {
      ...projection.thread,
      id: ThreadId.make("archived-fork"),
      title: "Old archived title",
      archivedAt: projection.thread.updatedAt,
      lineage: { parentThreadId: projection.thread.id, relationshipToParent: "fork" },
    },
  ];
  state.projection = {
    ...projection,
    contextTransfers: ["deleted-fork", "unloaded-fork", "archived-fork"].map((id) => ({
      sourceThreadId: projection.thread.id,
      targetThreadId: ThreadId.make(id),
      status: "pending",
    })),
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await expect.element(screen.getByText("Unloaded fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Archived fork", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("deleted-fork", { exact: true })).not.toBeInTheDocument();
});

it.each([1, 18])("continues scrolling the panel past a list of %i subagents", async (count) => {
  setup();
  const projection = makeThreadProjectionFixture();
  state.projection = projection;
  state.relatedShells = Array.from({ length: count }, (_, index) => ({
    id: ThreadId.make(`subagent-${index}`),
    title: `Subagent ${index}`,
    forkedFrom: null,
    lineage: { parentThreadId: projection.thread.id, relationshipToParent: "subagent" },
    activityRunStatus: "running",
    status: "running",
  }));
  await using screen = await render(
    <div data-testid="panel" style={{ height: 320, width: 280 }}>
      <ScrollArea>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={projection.thread.id}
          showLineage
          showSideChats
        />
        <div style={{ height: 600 }} />
      </ScrollArea>
    </div>,
  );
  const partners = screen.getByRole("button", { name: /Partners/ });
  await expect.element(partners).toHaveAccessibleDescription(`${count} running`);
  await expect
    .element(screen.getByRole("list", { name: "Related threads" }))
    .not.toBeInTheDocument();
  await partners.click();
  if (count > 6) {
    await screen.getByRole("button", { name: "Show 12 more" }).click();
    await expect.element(screen.getByText("Subagent 17", { exact: true })).toBeInTheDocument();
  }
  const list = screen.getByRole("list", { name: "Related threads" }).element();
  const viewport = screen
    .getByTestId("panel")
    .element()
    .querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
  list.scrollTop = list.scrollHeight;
  if (count > 6) expect(list.scrollTop).toBeGreaterThan(0);
  viewport.scrollTop = 0;
  await userEvent.wheel(list, { delta: { y: 300 } });
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
});

it("separates running, pending approvals, failures and queued partners from idle history", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const timestamp = "2026-10-31T10:00:00.000Z";
  state.projection = {
    ...projection,
    runs: [],
    latestFreshContextBoundary: { ordinal: 20, timestamp },
  };
  state.relatedShells = ["running", "waiting", "approval", "queued", "failed", "idle", "old"].map(
    (name) => ({
      id: ThreadId.make(`child-${name}`),
      title: `Task ${name}`,
      lineage: { parentThreadId: projection.thread.id, relationshipToParent: "subagent" },
      createdAt: DateTime.makeUnsafe(
        name === "old" || name === "approval" ? "2026-10-31T09:00:00.000Z" : timestamp,
      ),
      status: name === "approval" ? "idle" : name === "old" ? "failed" : name,
      pendingRuntimeRequest: name === "approval" ? { kind: "command" } : null,
    }),
  );
  await using screen = await render(
    <div style={{ width: 248 }}>
      <ThreadRelationshipsPanel
        environmentId={environmentId}
        threadId={projection.thread.id}
        showLineage
        showSideChats={false}
      />
    </div>,
  );
  const partners = screen.getByRole("button", { name: /Partners/ });
  await expect.element(partners.getByText("1 running", { exact: true })).toBeVisible();
  await expect.element(partners.getByText("2 waiting", { exact: true })).toBeVisible();
  await expect.element(partners.getByText("1 failed", { exact: true })).toBeVisible();
  await expect.element(partners.getByText("1 queued", { exact: true })).toBeVisible();
  expect(partners.element().scrollWidth).toBeLessThanOrEqual(partners.element().clientWidth);
  await partners.click();
  for (const name of ["running", "waiting", "approval", "queued", "failed"]) {
    await expect.element(screen.getByText(`Task ${name}`, { exact: true })).toBeVisible();
  }
  await expect.element(screen.getByText("Task idle")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Task old")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Completed partners (1)" }).click();
  await expect.element(screen.getByText("Task idle")).toBeVisible();
  await expect.element(screen.getByText("Task old")).not.toBeInTheDocument();
});

it("filters pre-freshContext completed and failed partners while keeping active and post-cutoff ones", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const runBefore = RunId.make("run-before-clear");
  const runAfter = RunId.make("run-after-clear");
  const tBefore = DateTime.makeUnsafe("2026-10-31T09:00:00.000Z");
  const tClear = DateTime.makeUnsafe("2026-10-31T10:00:00.000Z");
  const tAfter = DateTime.makeUnsafe("2026-10-31T10:05:00.000Z");
  const makeSubagent = (overrides: {
    id: string;
    childId: string;
    runId: RunId | null;
    title: string;
    status: "running" | "waiting" | "completed" | "failed";
    startedAt: DateTime.Utc;
  }) => ({
    id: NodeId.make(overrides.id),
    threadId: projection.thread.id,
    runId: overrides.runId,
    parentNodeId: NodeId.make("parent"),
    origin: "app_owned" as const,
    createdBy: "agent" as const,
    driver: "codex" as const,
    providerInstanceId: projection.thread.providerInstanceId,
    providerThreadId: null,
    childThreadId: ThreadId.make(overrides.childId),
    nativeTaskRef: null,
    prompt: overrides.title,
    title: overrides.title,
    model: null,
    status: overrides.status,
    result: null,
    startedAt: overrides.startedAt,
    completedAt:
      overrides.status === "completed" || overrides.status === "failed"
        ? overrides.startedAt
        : null,
    updatedAt: overrides.startedAt,
  });

  state.projection = {
    ...projection,
    runs: [
      {
        id: runBefore,
        threadId: projection.thread.id,
        ordinal: 1,
        status: "completed",
        userMessageId: MessageId.make("msg-1"),
        requestedAt: tBefore,
        startedAt: tBefore,
        completedAt: tBefore,
      },
      {
        id: runAfter,
        threadId: projection.thread.id,
        ordinal: 2,
        status: "completed",
        freshContext: true,
        userMessageId: MessageId.make("msg-2"),
        requestedAt: tClear,
        startedAt: tClear,
        completedAt: tAfter,
      },
    ],
    subagents: [
      makeSubagent({
        id: "old-failed",
        childId: "child-old-failed",
        runId: runBefore,
        title: "Stale failed partner",
        status: "failed",
        startedAt: tBefore,
      }),
      makeSubagent({
        id: "old-done",
        childId: "child-old-done",
        runId: runBefore,
        title: "Stale completed partner",
        status: "completed",
        startedAt: tBefore,
      }),
      makeSubagent({
        id: "old-running",
        childId: "child-old-running",
        runId: runBefore,
        title: "Still running partner",
        status: "running",
        startedAt: tBefore,
      }),
      makeSubagent({
        id: "old-waiting",
        childId: "child-old-waiting",
        runId: runBefore,
        title: "Waiting input partner",
        status: "waiting",
        startedAt: tBefore,
      }),
      makeSubagent({
        id: "new-done",
        childId: "child-new-done",
        runId: runAfter,
        title: "Fresh context partner",
        status: "completed",
        startedAt: tAfter,
      }),
    ],
  };

  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />,
  );

  const partners = screen.getByRole("button", { name: /Partners/ });
  // Waiting and completed partners never inflate the running count.
  expect(partners.element().textContent).not.toContain("failed");
  expect(partners.element().textContent).toContain("1 running");
  expect(partners.element().textContent).toContain("1 waiting");
  await expect.element(partners).toHaveAccessibleDescription("1 running");

  await partners.click();
  await expect.element(screen.getByText("Still running partner", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Waiting input partner", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Fresh context partner", { exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Completed partners (1)" }).click();
  await expect.element(screen.getByText("Fresh context partner", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Stale failed partner", { exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Stale completed partner", { exact: true }))
    .not.toBeInTheDocument();

  // Historical pre-clear partners are accessible on demand via the collapsed toggle.
  const togglePrevious = screen.getByRole("button", { name: "Show previous context (2)" });
  await expect.element(togglePrevious).toHaveAttribute("aria-expanded", "false");
  await togglePrevious.click();
  await expect.element(screen.getByText("Stale failed partner", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Stale completed partner", { exact: true })).toBeVisible();

  const hidePrevious = screen.getByRole("button", { name: "Hide previous context (2)" });
  await expect.element(hidePrevious).toHaveAttribute("aria-expanded", "true");
  await hidePrevious.click();
  await expect
    .element(screen.getByText("Stale failed partner", { exact: true }))
    .not.toBeInTheDocument();
});

it("leaves previous context accessible without a stale failure badge when no current partners remain", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const runBefore = RunId.make("run-before-clear");
  const runAfter = RunId.make("run-after-clear");
  const tBefore = DateTime.makeUnsafe("2026-10-31T09:00:00.000Z");
  const tClear = DateTime.makeUnsafe("2026-10-31T10:00:00.000Z");
  state.projection = {
    ...projection,
    runs: [
      {
        id: runBefore,
        threadId: projection.thread.id,
        ordinal: 1,
        status: "completed",
        userMessageId: MessageId.make("msg-1"),
        requestedAt: tBefore,
        startedAt: tBefore,
        completedAt: tBefore,
      },
      {
        id: runAfter,
        threadId: projection.thread.id,
        ordinal: 2,
        status: "completed",
        freshContext: true,
        userMessageId: MessageId.make("msg-2"),
        requestedAt: tClear,
        startedAt: tClear,
        completedAt: tClear,
      },
    ],
    subagents: [
      {
        id: NodeId.make("old-failed"),
        threadId: projection.thread.id,
        runId: runBefore,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: ThreadId.make("child-old-failed"),
        nativeTaskRef: null,
        prompt: "Old failed task",
        title: "Old failed task",
        model: null,
        status: "failed",
        result: null,
        startedAt: tBefore,
        completedAt: tBefore,
        updatedAt: tBefore,
      },
    ],
  };

  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />,
  );

  const partners = screen.getByRole("button", { name: /Partners/ });
  await expect.element(partners.getByText("History 1", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("failed");
  await partners.click();
  await screen.getByRole("button", { name: "Show previous context (1)" }).click();
  await expect.element(screen.getByText("Old failed task")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open subagents in panel" }))
    .toBeVisible();
});

it("keeps failures visible and folds completed partners when freshContext was never used", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const run1 = RunId.make("run-1");
  const run2 = RunId.make("run-2");
  const t1 = DateTime.makeUnsafe("2026-10-31T09:00:00.000Z");
  const t2 = DateTime.makeUnsafe("2026-10-31T10:00:00.000Z");
  state.projection = {
    ...projection,
    runs: [
      {
        id: run1,
        threadId: projection.thread.id,
        ordinal: 1,
        status: "completed",
        userMessageId: MessageId.make("msg-1"),
        requestedAt: t1,
        startedAt: t1,
        completedAt: t1,
      },
      {
        id: run2,
        threadId: projection.thread.id,
        ordinal: 2,
        status: "completed",
        userMessageId: MessageId.make("msg-2"),
        requestedAt: t2,
        startedAt: t2,
        completedAt: t2,
      },
    ],
    subagents: [
      {
        id: NodeId.make("failed-1"),
        threadId: projection.thread.id,
        runId: run1,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: ThreadId.make("child-failed-1"),
        nativeTaskRef: null,
        prompt: "Failed task",
        title: "Earlier failed partner",
        model: null,
        status: "failed",
        result: null,
        startedAt: t1,
        completedAt: t1,
        updatedAt: t1,
      },
      {
        id: NodeId.make("done-2"),
        threadId: projection.thread.id,
        runId: run2,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: ThreadId.make("child-done-2"),
        nativeTaskRef: null,
        prompt: "Done task",
        title: "Later completed partner",
        model: null,
        status: "completed",
        result: null,
        startedAt: t2,
        completedAt: t2,
        updatedAt: t2,
      },
    ],
  };

  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats={false}
    />,
  );

  const partners = screen.getByRole("button", { name: /Partners/ });
  expect(partners.element().textContent).toContain("1 failed");
  expect(partners.element().textContent).not.toContain("2");
  await partners.click();
  await expect.element(screen.getByText("Earlier failed partner", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Later completed partner", { exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Completed partners (1)" }).click();
  await expect.element(screen.getByText("Later completed partner", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Show previous context/ }))
    .not.toBeInTheDocument();
});
