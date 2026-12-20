import type { AnyRouter } from "@tanstack/react-router";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, stubGlobal } from "../../test/render";
import { RELEASED_COMPLETION_GRACE_MS } from "./ThreadNotificationCoordinator.logic";

const state = vi.hoisted(() => ({
  mode: "notifications",
  inApp: false,
  toast: vi.fn(),
  closeToast: vi.fn(),
  shells: null as unknown as { set: (id: string, value: unknown) => void },
  navigate: vi.fn(),
  sound: vi.fn(),
  unlock: vi.fn(),
  badge: vi.fn(),
  settingsListeners: new Set<() => void>(),
}));
vi.mock(import("./ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: {
      ...actual.toastManager,
      add: state.toast as never,
      close: state.closeToast as never,
    },
  };
});
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentShell: {
      ...actual.environmentShell,
      stateValueAtom: ((id: string) => shellAtom(id)) as never,
    },
  };
});
vi.mock(import("../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      // Read lazily: the factory runs before this module's own bindings exist.
      get environmentIdsAtom() {
        return environmentIdsAtom as never;
      },
    },
  };
});
vi.mock(import("../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      statusAtom: (() => liveAtom) as never,
      quietThreadAtom: (() => detailAtom) as never,
    },
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      pendingSubagentRequestsAtom: (() => noRequestsAtom) as never,
      get delegatedUnderParentAtom() {
        return noDelegatedAtom as never;
      },
    },
  };
});
vi.mock(import("../state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentProjects: {
      ...actual.environmentProjects,
      get projectsAtom() {
        return projectsAtom as never;
      },
      projectAtom: ((ref: { readonly environmentId: string; readonly projectId: string }) =>
        Atom.make(
          testProjects.find(
            (project) =>
              project.environmentId === ref.environmentId && project.id === ref.projectId,
          ) ?? null,
        )) as never,
    },
  };
});
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((id: string) => serverConfigAtom(id)) as never,
      workflowsLive: (() => workflowAtom) as never,
      scheduledTasksLive: (({ environmentId }: { readonly environmentId: string }) =>
        scheduledTasksAtom(environmentId)) as never,
    },
  };
});
vi.mock(import("../hooks/useSettings"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    subscribeClientSettings: (listener: () => void) => {
      state.settingsListeners.add(listener);
      const unsubscribe = actual.subscribeClientSettings(listener);
      return () => {
        state.settingsListeners.delete(listener);
        unsubscribe();
      };
    },
    getClientSettings: () => ({
      ...actual.getClientSettings(),
      notificationMode: state.mode as ReturnType<
        typeof actual.getClientSettings
      >["notificationMode"],
      inAppNotificationsEnabled: state.inApp,
      sidebarProjectGroupingMode: "repository" as const,
      sidebarProjectGroupingOverrides: {},
    }),
  };
});
vi.mock(import("../threadNotifications"), async (original) => ({
  ...(await original()),
  playNotificationSound: state.sound,
  unlockNotificationAudio: state.unlock,
  setNotificationBadge: state.badge,
}));

import { buildGuaguaCardContextRecord } from "./chat/guaguaCardQuote";
import { useUnreadStore } from "../unreadStore";
import { useUiStateStore } from "../uiStateStore";
import { startThreadNotifications } from "./ThreadNotificationCoordinator";
import { setScheduledTaskMuted, setThreadMuted } from "../threadMuteStore";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { ensureLocalApi } from "../localApi";

const liveAtom = Atom.make("live");
const detailAtom = Atom.make<unknown>(null);
const workflowAtom = Atom.make<unknown>(AsyncResult.initial());
function results(...ids: string[]) {
  const now = DateTime.makeUnsafe("2099-01-01T00:00:00.000Z");
  const runs = ids.map((id) => ({
    id,
    userMessageId: "u" + id,
    status: "completed",
    completedAt: now,
  }));
  const messages = ids.flatMap((id) => [
    {
      id: "u" + id,
      text: "Task " + id,
      context:
        id === "atoll" || id === "feishu"
          ? {
              records: [
                buildGuaguaCardContextRecord({
                  runId: id,
                  questionName: id === "atoll" ? "atoll-todo:T161" : "decide",
                  title: id,
                  code: id,
                }),
              ],
            }
          : undefined,
      scheduledTaskId: id === "patrol" ? "timer" : undefined,
      senderThreadId: id === "child" ? "child" : undefined,
    },
    { id: "a" + id, text: "Done", streaming: id === "stream" },
  ]);
  const visibleTurnItems = ids.map((id) => ({
    item: {
      type: "assistant_message",
      phase: id === "intermediate" ? "commentary" : "final_answer",
      messageId: "a" + id,
      runId: id,
    },
  }));
  registry.set(detailAtom, { projection: { runs, messages, visibleTurnItems, subagents: [] } });
}
let registry: AtomRegistry.AtomRegistry;
const shellAtom = Atom.family((_id: string) => Atom.make<unknown>(null));
const serverConfigAtom = Atom.family((_id: string) => Atom.make<unknown>(null));
const scheduledTasksAtom = Atom.family((_id: string) =>
  Atom.make<
    AsyncResult.AsyncResult<
      {
        readonly tasks: ReadonlyArray<{
          readonly id: ScheduledTaskId;
          readonly threadId: ThreadId | null;
        }>;
      },
      never
    >
  >(AsyncResult.success({ tasks: [] })),
);
const environmentIdsAtom = Atom.make<ReadonlyArray<string>>([]);
const noRequestsAtom = Atom.make<ReadonlyMap<string, "approval" | "user_input">>(new Map());
const noDelegatedAtom = Atom.make<ReadonlySet<string>>(new Set<string>());
const testProjects = [
  ...["project", "other"].map((id) => ({
    id,
    environmentId: "one",
    title: id,
    workspaceRoot: `/repo/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-09-13T07:00:00.000Z",
    updatedAt: "2026-09-13T07:00:00.000Z",
    scripts: [],
  })),
  {
    id: "z3-dot",
    environmentId: "one",
    title: "Z3 Dot",
    workspaceRoot: "/Users/test/.z3-code-dot",
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-09-13T07:00:00.000Z",
    updatedAt: "2026-09-13T07:00:00.000Z",
    scripts: [],
  },
];
const projectsAtom = Atom.make(testProjects);
state.shells = { set: (id, value) => registry.set(shellAtom(id), value) };

class TestNotification extends EventTarget {
  static permission = "granted";
  static sent: TestNotification[] = [];
  close = vi.fn();
  get tag() {
    return this.options.tag ?? "";
  }
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    TestNotification.sent.push(this);
  }
}

const thread = {
  id: "thread",
  projectId: "project",
  title: "Test thread",
  createdBy: "user" as "user" | "agent" | "system",
  creationSource: "web" as "web" | "mobile" | "mcp" | "provider" | "server",
  originScheduledTaskId: undefined as ScheduledTaskId | undefined,
  workflowRun: undefined as
    | {
        readonly environmentId: string;
        readonly runId: string;
        readonly workflow: string;
        readonly step: string;
      }
    | undefined,
  pinnedAt: null as string | null,
  archivedAt: null as string | null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingRequestId: "request-1",
  session: null as { status: string } | null,
  latestTurn: { turnId: "turn", state: "running", completedAt: null as string | null },
};
let focused = false;
let visibility = "visible";

const SHELL_NOW = DateTime.makeUnsafe("2026-09-13T07:00:00.000Z");

function toV2ThreadShell(input: typeof thread) {
  const latestTurn = input.latestTurn;
  return {
    id: input.id,
    projectId: input.projectId,
    title: input.title,
    originScheduledTaskId: input.originScheduledTaskId,
    ...(input.workflowRun === undefined ? {} : { workflowRun: input.workflowRun }),
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: input.id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    latestRunId: latestTurn.turnId,
    activeRunId: null,
    status:
      latestTurn.state === "completed"
        ? "completed"
        : latestTurn.state === "error" || input.session?.status === "error"
          ? "failed"
          : "running",
    pendingRuntimeRequest: input.hasPendingUserInput
      ? { id: input.pendingRequestId, kind: "user_input", createdAt: SHELL_NOW }
      : input.hasPendingApprovals
        ? { id: input.pendingRequestId, kind: "command", createdAt: SHELL_NOW }
        : null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: SHELL_NOW,
    updatedAt: SHELL_NOW,
    latestRunRequestedAt: SHELL_NOW,
    latestRunStartedAt: SHELL_NOW,
    latestRunCompletedAt: latestTurn.completedAt
      ? DateTime.makeUnsafe(latestTurn.completedAt)
      : undefined,
    pinnedAt: input.pinnedAt ? DateTime.makeUnsafe(input.pinnedAt) : null,
    archivedAt: input.archivedAt ? DateTime.makeUnsafe(input.archivedAt) : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function shell(overrides: Partial<typeof thread> = {}, ...others: Partial<typeof thread>[]) {
  return {
    status: "live",
    snapshot: Option.some({
      threads: [overrides, ...others].map((override) =>
        toV2ThreadShell({ ...thread, ...override }),
      ),
    }),
  };
}
// The mocked modules read `state` and the focus flags, so every test resets them before
// starting the service.
function setup() {
  vi.clearAllMocks();
  useUnreadStore.setState({ tasks: [] });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const stack = new AsyncDisposableStack();
  stack.use(vi.spyOn(ensureLocalApi().persistence, "setClientSettings").mockResolvedValue());
  registry = AtomRegistry.make();
  const testRegistry = registry;
  stack.defer(() => testRegistry.dispose());
  state.mode = "notifications";
  state.inApp = false;
  state.settingsListeners.clear();
  useUiStateStore.setState({ sidebarProjectScopeKeys: [] });
  stack.defer(() => useUiStateStore.setState({ sidebarProjectScopeKeys: [] }));
  registry.set(environmentIdsAtom, ["one", "two"]);
  registry.set(noRequestsAtom, new Map());
  state.shells.set("one", shell());
  state.shells.set("two", shell());
  focused = false;
  visibility = "visible";
  TestNotification.permission = "granted";
  TestNotification.sent = [];
  stack.use(stubGlobal("Notification", TestNotification));
  stack.use(vi.spyOn(window, "focus").mockImplementation(() => undefined));
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => focused));
  stack.use(
    vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility as DocumentVisibilityState),
  );
  const routeListeners = new Set<() => void>();
  const route = { params: {} as Record<string, string> };
  const router = {
    state: { matches: [route] },
    navigate: state.navigate,
    subscribe: (_event: string, listener: () => void) => {
      routeListeners.add(listener);
      return () => routeListeners.delete(listener);
    },
  } as unknown as AnyRouter;
  return {
    start: () => {
      stack.defer(startThreadNotifications(testRegistry, router));
    },
    setEnvironmentIds: (ids: ReadonlyArray<string>) => testRegistry.set(environmentIdsAtom, ids),
    openThread: (environmentId: string, threadId: string) => {
      route.params = { environmentId, threadId };
      for (const listener of routeListeners) listener();
    },
    changeSettings: () => {
      for (const listener of state.settingsListeners) listener();
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it("notifies for a request added while a cursor-only snapshot keeps the thread list", async () => {
  await using app = setup();
  const initial = shell();
  app.setEnvironmentIds(["one"]);
  state.shells.set("one", initial);
  app.start();

  state.shells.set("one", {
    ...initial,
    snapshot: Option.map(initial.snapshot, (value) => ({ ...value, snapshotSequence: 1 })),
  });
  registry.set(noRequestsAtom, new Map([["thread", "approval"]]));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent[0]?.title).toBe("Approval needed");
});

it.each(["hasPendingApprovals"] as const)(
  "keeps %s unread while closing disabled notifications",
  async (flag) => {
    await using app = setup();
    app.start();
    state.shells.set("one", shell({ [flag]: true }));
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
    expect(state.badge).toHaveBeenLastCalledWith(1);
    const notification = TestNotification.sent[0]!;
    notification.dispatchEvent(new Event("click"));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
    });
    state.mode = "sound";
    app.changeSettings();
    expect(state.badge).toHaveBeenLastCalledWith(1);
    expect(notification.close).toHaveBeenCalled();
  },
);

it.each(["hasPendingApprovals"] as const)(
  "notifies once per %s request, not again as queued runs start behind it",
  async (flag) => {
    await using app = setup();
    app.start();
    const waiting = (turnId: string, pendingRequestId: string) =>
      shell({
        [flag]: true,
        pendingRequestId,
        latestTurn: { turnId, state: "running", completedAt: null },
      });
    state.shells.set("one", waiting("turn-1", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-1"));
    state.shells.set("one", waiting("turn-2", "request-2"));
    const title = flag === "hasPendingApprovals" ? "Approval needed" : "Input needed";
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([title, title]);
  },
);

it.each([false])(
  "presents one completion when a monitor ends with a final wake (disconnected: %s)",
  async (disconnect) => {
    await using app = setup();
    using _timers = fakeTimers();
    state.mode = "notifications-and-sound";
    app.start();
    const watching = (
      turnId: string,
      turnState: string,
      completedAt: string | null,
      latestRunBackgroundWake: boolean,
      pendingBackgroundTasks: ReadonlyArray<{ taskId: string; kind: "monitor" }>,
    ) => ({
      status: "live",
      snapshot: Option.some({
        threads: [
          {
            ...toV2ThreadShell({
              ...thread,
              latestTurn: { turnId, state: turnState, completedAt },
            }),
            latestRunBackgroundWake,
            pendingBackgroundTasks,
          },
        ],
      }),
    });
    const monitor = [{ taskId: "watch", kind: "monitor" as const }];
    const titles = () => TestNotification.sent.map(({ title }) => title);
    state.shells.set(
      "one",
      watching("turn", "completed", "2026-09-13T07:00:01.000Z", false, monitor),
    );
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
    expect(titles()).toEqual(["Thread completed"]);

    state.shells.set("one", watching("wake", "running", null, true, monitor));
    state.shells.set(
      "one",
      watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, monitor),
    );
    expect(titles()).toEqual(["Thread completed"]);

    // The adapter drains the roster before the final wake starts.
    state.shells.set("one", watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, []));
    expect(titles()).toEqual(["Thread completed"]);
    if (disconnect) {
      state.shells.set("one", {
        ...watching("wake", "completed", "2026-09-13T07:00:09.000Z", true, []),
        status: "cached",
      });
      vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
      expect(titles()).toEqual(["Thread completed"]);
    }

    state.shells.set("one", watching("final", "running", null, false, []));
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    state.shells.set("one", watching("final", "completed", "2026-09-13T07:00:11.000Z", false, []));
    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
    expect(titles()).toEqual(["Thread completed", "Thread completed"]);
    expect(state.sound).toHaveBeenCalledTimes(2);
  },
);

it.each(["hasPendingApprovals", "hasPendingUserInput"] as const)(
  "notifies for offline completion and %s once across reconnects",
  async (flag) => {
    await using app = setup();
    const asking = { id: "asking", hasPendingApprovals: true };
    const offline = { id: "offline", [flag]: true };
    const done = {
      id: "done",
      latestTurn: {
        turnId: "done-turn",
        state: "completed",
        completedAt: "2026-09-13T07:00:00.000Z",
      },
    };
    state.shells.set("one", shell({ id: "working" }, { id: "asking" }, { id: "offline" }, done));
    app.start();
    state.shells.set("one", shell({ id: "working" }, asking, { id: "offline" }, done));
    state.shells.set("one", {
      ...shell({ id: "working" }, asking, { id: "offline" }, done),
      status: "cached",
    });

    const completed = {
      id: "working",
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:05:00.000Z" },
    };
    state.shells.set("one", {
      ...shell(completed, asking, offline, done),
      status: "synchronizing",
    });
    state.shells.set("one", shell(completed, asking, offline, done));

    await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(3));
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([
      "Approval needed",
      "Thread completed",
      flag === "hasPendingApprovals" ? "Approval needed" : "Input needed",
    ]);
    state.shells.set("one", { ...shell(completed, asking, offline, done), status: "cached" });
    state.shells.set("one", shell(completed, asking, offline, done));
    expect(TestNotification.sent.map(({ title }) => title)).toEqual([
      "Approval needed",
      "Thread completed",
      flag === "hasPendingApprovals" ? "Approval needed" : "Input needed",
    ]);
  },
);

it("suppresses desktop, in-app, sound, and badge for muted threads and clears existing alerts when muted", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  state.inApp = true;
  const envId = EnvironmentId.make("one");
  const mutedRef = { environmentId: envId, threadId: ThreadId.make("muted") };
  const loudRef = { environmentId: envId, threadId: ThreadId.make("loud") };
  await setThreadMuted(mutedRef, true);

  state.shells.set("one", shell({ id: "muted" }, { id: "loud" }));
  app.start();

  // Muted thread completes -> zero desktop notification, zero toast, zero sound, zero badge.
  state.shells.set(
    "one",
    shell(
      {
        id: "muted",
        latestTurn: {
          turnId: "t1",
          state: "completed",
          completedAt: "2026-09-13T07:01:00.000Z",
        },
      },
      { id: "loud" },
    ),
  );
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.toast).not.toHaveBeenCalled();
  expect(state.sound).not.toHaveBeenCalled();
  expect(state.badge).not.toHaveBeenCalledWith(1);

  // Unmuted thread completes -> desktop notification + badge 1.
  state.shells.set(
    "one",
    shell(
      {
        id: "muted",
        latestTurn: {
          turnId: "t1",
          state: "completed",
          completedAt: "2026-09-13T07:01:00.000Z",
        },
      },
      {
        id: "loud",
        latestTurn: {
          turnId: "t2",
          state: "completed",
          completedAt: "2026-09-13T07:02:00.000Z",
        },
      },
    ),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // Muting the loud thread immediately closes its active notification and clears the badge.
  await setThreadMuted(loudRef, true);
  expect(TestNotification.sent[0]?.close).toHaveBeenCalledTimes(1);
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("closes a completion notification once the thread is read on another client", async () => {
  await using app = setup();
  app.start();
  const completedAt = "2026-09-13T07:05:00.000Z";
  const completed = (lastVisitedAt: string | null) => ({
    status: "live",
    snapshot: Option.some({
      threads: [
        {
          ...toV2ThreadShell({
            ...thread,
            latestTurn: { turnId: "turn", state: "completed", completedAt },
          }),
          lastVisitedAt: lastVisitedAt === null ? null : DateTime.makeUnsafe(lastVisitedAt),
        },
      ],
    }),
  });
  state.shells.set("one", completed(null));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  const notification = TestNotification.sent[0]!;
  expect(notification.title).toBe("Thread completed");
  expect(state.badge).toHaveBeenLastCalledWith(1);

  state.shells.set("one", completed("2026-09-13T07:06:00.000Z"));
  expect(notification.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("gives each Windows notification for a thread its own tag and closes the previous one", async () => {
  await using app = setup();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  app.start();
  const waiting = (pendingRequestId: string) =>
    shell({ hasPendingApprovals: true, pendingRequestId });
  state.shells.set("one", waiting("request-1"));
  state.shells.set("one", waiting("request-2"));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  const [first, second] = TestNotification.sent;
  expect(second!.tag).not.toBe(first!.tag);
  expect(first!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(1);
  second!.dispatchEvent(new Event("click"));
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: EnvironmentId.make("one"), threadId: "thread" },
  });
});

it("keeps new threads from a muted task quiet and resumes alerts after unmuting", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  state.inApp = true;
  const environmentId = EnvironmentId.make("one");
  const taskId = ScheduledTaskId.make("scheduled-task:nightly");
  const taskThread = (id: string) => ({ id, originScheduledTaskId: taskId });
  const completed = (turnId: string, completedAt = "2026-09-13T07:01:00.000Z") => ({
    turnId,
    state: "completed",
    completedAt,
  });
  await setScheduledTaskMuted(environmentId, taskId, true);
  app.start();
  state.shells.set("one", shell(taskThread("first"), taskThread("second")));
  state.shells.set(
    "one",
    shell({ ...taskThread("first"), latestTurn: completed("first") }, taskThread("second")),
  );
  focused = true;
  state.shells.set("one", shell({ ...taskThread("second"), latestTurn: completed("second") }));

  expect(TestNotification.sent).toHaveLength(0);
  expect(state.toast).not.toHaveBeenCalled();
  expect(state.sound).not.toHaveBeenCalled();
  expect(state.badge).not.toHaveBeenCalledWith(1);

  await setScheduledTaskMuted(environmentId, taskId, false);
  state.shells.set("one", shell(taskThread("third"), taskThread("fourth")));
  state.shells.set(
    "one",
    shell({ ...taskThread("third"), latestTurn: completed("third") }, taskThread("fourth")),
  );
  await vi.waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
  focused = false;
  state.shells.set("one", shell({ ...taskThread("fourth"), latestTurn: completed("fourth") }));

  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(state.sound).toHaveBeenCalledTimes(2);
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("follows this tab's project filter without replaying suppressed alerts", async () => {
  await using app = setup();
  app.start();
  const completed = (turnId: string, completedAt: string) =>
    shell({ latestTurn: { turnId, state: "completed", completedAt } });
  const titles = () => TestNotification.sent.map(({ title }) => title);

  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  state.shells.set("one", completed("turn", "2026-09-13T07:00:01.000Z"));
  expect(titles()).toEqual([]);
  expect(state.sound).not.toHaveBeenCalled();

  useUiStateStore.setState({ sidebarProjectScopeKeys: [] });
  expect(titles()).toEqual([]);

  state.shells.set(
    "one",
    shell({ latestTurn: { turnId: "next", state: "running", completedAt: null } }),
  );
  state.shells.set("one", completed("next", "2026-09-13T07:00:05.000Z"));
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(titles()).toEqual(["Thread completed"]);

  useUiStateStore.setState({ sidebarProjectScopeKeys: ["one:/repo/other"] });
  expect(TestNotification.sent[0]!.close).toHaveBeenCalled();
  expect(state.badge).toHaveBeenLastCalledWith(0);
});

it("notifies like the sidebar when the filtered project has not loaded", async () => {
  await using app = setup();
  useUiStateStore.setState({ sidebarProjectScopeKeys: ["offline:/repo/elsewhere"] });
  app.start();
  state.shells.set(
    "one",
    shell({
      latestTurn: { turnId: "turn", state: "completed", completedAt: "2026-09-13T07:00:01.000Z" },
    }),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(TestNotification.sent.map(({ title }) => title)).toEqual(["Thread completed"]);
});

it("defaults agent-dispatched and scheduled-task threads to muted while alerting user and Manager main console threads", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  state.inApp = true;
  const envId = EnvironmentId.make("one");
  const managerId = "mcp:launch:manager-main";
  const workerId = "mcp:launch:worker-task";
  const taskId = ScheduledTaskId.make("scheduled-task:patrol");
  const scheduledId = "scheduled-run-1";
  const userId = "user-chat-1";

  registry.set(serverConfigAtom("one"), {
    guaguaManagerIdentity: { projectId: "z3-dot", threadId: managerId },
  });

  const managerThread = {
    id: managerId,
    projectId: "z3-dot",
    title: "Manager",
    pinnedAt: "2026-09-13T07:00:00.000Z",
    createdBy: "agent" as const,
    creationSource: "mcp" as const,
  };
  const workerThread = {
    id: workerId,
    projectId: "project",
    title: "Agent Worker",
    createdBy: "agent" as const,
    creationSource: "mcp" as const,
  };
  const scheduledThread = {
    id: scheduledId,
    projectId: "project",
    title: "Nightly Patrol",
    createdBy: "user" as const,
    creationSource: "web" as const,
    originScheduledTaskId: taskId,
  };
  const userThread = {
    id: userId,
    projectId: "project",
    title: "User Chat",
    createdBy: "user" as const,
    creationSource: "web" as const,
  };
  const completed = (turnId: string, completedAt = "2026-09-13T07:01:00.000Z") => ({
    turnId,
    state: "completed",
    completedAt,
  });

  state.shells.set("one", shell(managerThread, workerThread, scheduledThread, userThread));
  app.start();

  // Agent-dispatched thread & scheduled task thread complete -> completely silent by default.
  state.shells.set(
    "one",
    shell(
      managerThread,
      { ...workerThread, latestTurn: completed("worker-1") },
      { ...scheduledThread, latestTurn: completed("scheduled-1") },
      userThread,
    ),
  );
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.toast).not.toHaveBeenCalled();
  expect(state.sound).not.toHaveBeenCalled();
  expect(state.badge).not.toHaveBeenCalledWith(1);

  // Manager main console (even launched via mcp:launch:...) alerts normally!
  state.shells.set(
    "one",
    shell(
      { ...managerThread, latestTurn: completed("manager-1") },
      { ...workerThread, latestTurn: completed("worker-1") },
      { ...scheduledThread, latestTurn: completed("scheduled-1") },
      userThread,
    ),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(state.sound).toHaveBeenCalledTimes(1);
  results("manager-1");
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // User-created chat alerts normally too.
  state.shells.set(
    "one",
    shell(
      { ...managerThread, latestTurn: completed("manager-1") },
      { ...workerThread, latestTurn: completed("worker-1") },
      { ...scheduledThread, latestTurn: completed("scheduled-1") },
      { ...userThread, latestTurn: completed("user-1") },
    ),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  expect(state.sound).toHaveBeenCalledTimes(2);
  expect(state.badge).toHaveBeenLastCalledWith(2);

  // Manually unmuting the agent-dispatched worker enables notifications on its next turn,
  // and re-muting immediately closes its active notification and updates the badge.
  const workerRef = { environmentId: envId, threadId: ThreadId.make(workerId) };
  await setThreadMuted(workerRef, false, { defaultMuted: true });
  state.shells.set(
    "one",
    shell(
      { ...managerThread, latestTurn: completed("manager-1") },
      { ...workerThread, latestTurn: { turnId: "worker-2", state: "running", completedAt: null } },
      { ...scheduledThread, latestTurn: completed("scheduled-1") },
      { ...userThread, latestTurn: completed("user-1") },
    ),
  );
  state.shells.set(
    "one",
    shell(
      { ...managerThread, latestTurn: completed("manager-1") },
      { ...workerThread, latestTurn: completed("worker-2", "2026-09-13T07:02:00.000Z") },
      { ...scheduledThread, latestTurn: completed("scheduled-1") },
      { ...userThread, latestTurn: completed("user-1") },
    ),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(3));
  expect(state.sound).toHaveBeenCalledTimes(3);
  expect(state.badge).toHaveBeenLastCalledWith(3);

  await setThreadMuted(workerRef, true, { defaultMuted: true });
  expect(TestNotification.sent[2]?.close).toHaveBeenCalledTimes(1);
  expect(state.badge).toHaveBeenLastCalledWith(2);
});

it("silences system/server workflow threads, mcp:* threads, and historically bound scheduled task threads while Manager console still plays sound", async () => {
  await using app = setup();
  state.mode = "notifications-and-sound";
  const envId = EnvironmentId.make("one");
  const managerId = "mcp:launch:demo-manager-thread-0001";
  const workflowDraftId = "workflow:4579aa6ecd21d232dc8348b0d432db72";
  const serverSystemId = "import:codex:01a1c360-a01a-7320-8cdf-c9fbecce9b9f";
  const mcpChildId = "mcp:7a5df53b-5e78-4484-8a1b-e17300143d42";
  const historicalManualScheduledId = "thread:project:daily-brief-legacy";
  const boundTaskId = ScheduledTaskId.make("scheduled-task:daily-brief-legacy");
  const userChatId = "thread:project:regular-user-chat";

  registry.set(serverConfigAtom("one"), {
    guaguaManagerIdentity: { projectId: "z3-dot", threadId: managerId },
  });
  registry.set(
    scheduledTasksAtom("one"),
    AsyncResult.success({
      tasks: [{ id: boundTaskId, threadId: ThreadId.make(historicalManualScheduledId) }],
    }),
  );

  const managerThread = {
    id: managerId,
    projectId: "z3-dot",
    title: "Manager",
    pinnedAt: "2026-09-13T07:00:00.000Z",
    createdBy: "agent" as const,
    creationSource: "mcp" as const,
  };
  const workflowThread = {
    id: workflowDraftId,
    projectId: "project",
    title: "呱呱起草飞书回复 · 私聊 · 林舟",
    createdBy: "system" as const,
    creationSource: "server" as const,
    workflowRun: {
      environmentId: "one",
      runId: "run-feishu-1",
      workflow: "guagua-feishu-topic",
      step: "draft-0",
    },
  };
  const serverSystemThread = {
    id: serverSystemId,
    projectId: "project",
    title: "PR Review 机器人每日任务巡检与修复",
    createdBy: "system" as const,
    creationSource: "server" as const,
  };
  const mcpChildThread = {
    id: mcpChildId,
    projectId: "project",
    title: "后台子线程",
    createdBy: "user" as const,
    creationSource: "web" as const,
  };
  const historicalScheduledThread = {
    id: historicalManualScheduledId,
    projectId: "project",
    title: "AI 每日简报",
    createdBy: "user" as const,
    creationSource: "web" as const,
  };
  const userChatThread = {
    id: userChatId,
    projectId: "project",
    title: "普通手动聊天",
    createdBy: "user" as const,
    creationSource: "web" as const,
  };
  const completed = (turnId: string, completedAt = "2026-09-13T07:01:00.000Z") => ({
    turnId,
    state: "completed",
    completedAt,
  });

  state.shells.set(
    "one",
    shell(
      managerThread,
      workflowThread,
      serverSystemThread,
      mcpChildThread,
      historicalScheduledThread,
      userChatThread,
    ),
  );
  app.start();

  // All background/workflow/mcp/historically-bound-scheduled threads complete -> 0 notifications, 0 sounds.
  state.shells.set(
    "one",
    shell(
      managerThread,
      { ...workflowThread, latestTurn: completed("wf-1") },
      { ...serverSystemThread, latestTurn: completed("sys-1") },
      { ...mcpChildThread, latestTurn: completed("mcp-1") },
      { ...historicalScheduledThread, latestTurn: completed("sched-1") },
      userChatThread,
    ),
  );
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.toast).not.toHaveBeenCalled();
  expect(state.sound).not.toHaveBeenCalled();
  expect(state.badge).not.toHaveBeenCalledWith(1);

  // Manager main console completes -> plays sound and sends notification normally!
  state.shells.set(
    "one",
    shell(
      { ...managerThread, latestTurn: completed("manager-1") },
      { ...workflowThread, latestTurn: completed("wf-1") },
      { ...serverSystemThread, latestTurn: completed("sys-1") },
      { ...mcpChildThread, latestTurn: completed("mcp-1") },
      { ...historicalScheduledThread, latestTurn: completed("sched-1") },
      userChatThread,
    ),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(1));
  expect(state.sound).toHaveBeenCalledTimes(1);
  results("manager-1");
  expect(state.badge).toHaveBeenLastCalledWith(1);

  // Regular user-created chat completes -> plays sound and sends notification normally!
  state.shells.set(
    "one",
    shell(
      { ...managerThread, latestTurn: completed("manager-1") },
      { ...workflowThread, latestTurn: completed("wf-1") },
      { ...serverSystemThread, latestTurn: completed("sys-1") },
      { ...mcpChildThread, latestTurn: completed("mcp-1") },
      { ...historicalScheduledThread, latestTurn: completed("sched-1") },
      { ...userChatThread, latestTurn: completed("user-1") },
    ),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(2));
  expect(state.sound).toHaveBeenCalledTimes(2);
  expect(state.badge).toHaveBeenLastCalledWith(2);

  // Explicitly unmuting the bound scheduled task enables sound/notification on the historical thread,
  // and re-muting closes its active notification immediately.
  await setScheduledTaskMuted(envId, boundTaskId, false);
  state.shells.set(
    "one",
    shell(
      { ...managerThread, latestTurn: completed("manager-1") },
      { ...workflowThread, latestTurn: completed("wf-1") },
      { ...serverSystemThread, latestTurn: completed("sys-1") },
      { ...mcpChildThread, latestTurn: completed("mcp-1") },
      {
        ...historicalScheduledThread,
        latestTurn: { turnId: "sched-2", state: "running", completedAt: null },
      },
      { ...userChatThread, latestTurn: completed("user-1") },
    ),
  );
  state.shells.set(
    "one",
    shell(
      { ...managerThread, latestTurn: completed("manager-1") },
      { ...workflowThread, latestTurn: completed("wf-1") },
      { ...serverSystemThread, latestTurn: completed("sys-1") },
      { ...mcpChildThread, latestTurn: completed("mcp-1") },
      {
        ...historicalScheduledThread,
        latestTurn: completed("sched-2", "2026-09-13T07:02:00.000Z"),
      },
      { ...userChatThread, latestTurn: completed("user-1") },
    ),
  );
  await vi.waitFor(() => expect(TestNotification.sent).toHaveLength(3));
  expect(state.sound).toHaveBeenCalledTimes(3);
  expect(state.badge).toHaveBeenLastCalledWith(2);

  await setScheduledTaskMuted(envId, boundTaskId, true);
  expect(TestNotification.sent[2]?.close).toHaveBeenCalledTimes(1);
  expect(state.badge).toHaveBeenLastCalledWith(2);
});

it("counts final manager results and decisions while notifications are off and another thread is open", async () => {
  await using app = setup();
  state.mode = "off";
  TestNotification.permission = "denied";
  const manager = {
    id: "manager",
    title: "总管",
    projectId: "z3-dot",
    pinnedAt: "2026-09-13T07:00:00.000Z",
  };
  state.shells.set("one", shell(manager, thread));
  app.start();
  app.openThread("one", "thread");
  results("one", "two", "three", "stream", "intermediate", "patrol", "child");
  expect(state.badge).toHaveBeenLastCalledWith(3);
  const question = (kind: string) => ({
    runId: kind,
    name: "decide",
    askedAt: "2026-12-01T00:00:00Z",
    request: { title: kind, choices: ["OK"], data: { guaguaCardKind: kind } },
  });
  const cards = (...kinds: string[]) =>
    registry.set(
      workflowAtom,
      AsyncResult.success({ runs: [], questions: kinds.map(question), workflows: [] }),
    );
  cards("feishu");
  expect(state.badge).toHaveBeenLastCalledWith(4);
  focused = true;
  window.dispatchEvent(new Event("focus"));
  app.openThread("one", "manager");
  results("one", "two", "three");
  cards("feishu");
  expect(state.badge).toHaveBeenLastCalledWith(4);
  results("one", "two", "three", "feishu");
  expect(state.badge).toHaveBeenLastCalledWith(4);
  cards("feishu", "pr");
  expect(state.badge).toHaveBeenLastCalledWith(5);
  useUnreadStore.getState().read("one:manager", "pr:decide");
  cards("feishu", "pr");
  expect(state.badge).toHaveBeenLastCalledWith(4);
  expect(TestNotification.sent).toHaveLength(0);
  results("one", "two", "three", "feishu", "atoll");
  expect(useUnreadStore.getState().tasks.find((item) => item.id === "T161")?.messageId).toBe(
    "aatoll",
  );
  await setThreadMuted(
    { environmentId: EnvironmentId.make("one"), threadId: ThreadId.make("manager") },
    true,
  );
  expect(state.badge).toHaveBeenLastCalledWith(0);
});
