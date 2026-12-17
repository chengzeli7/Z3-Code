import { createMemoryHistory } from "@tanstack/react-router";
import { THREAD_HANDOFF_REQUEST_PROMPT } from "@t3tools/client-runtime/state/long-thread-handoff";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { openCommandPalette } from "~/commandPaletteBus";
import { useCommandPaletteStore } from "~/commandPaletteStore";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { resetLongThreadHandoffDismissalsForTests } from "~/components/chat/longThreadHandoffDismissStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

function withResetDismissals(): Disposable {
  resetLongThreadHandoffDismissalsForTests();
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  return {
    [Symbol.dispose]: () => {
      resetLongThreadHandoffDismissalsForTests();
      useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
    },
  };
}

it("hides the automatic offer banner at 40 turns while preserving manual Command Palette trigger", async () => {
  using _dismissals = withResetDismissals();
  const thread = threadWithHistory("thread-40", 40);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText("thread-40: question 39")).toBeVisible();
  await expect.element(page.getByText("This thread has reached 40 turns")).not.toBeInTheDocument();

  openCommandPalette();
  const handoffCommand = page.getByText("Summarize & continue in new thread");
  await expect.element(handoffCommand).toBeVisible();
  await handoffCommand.click();

  await vi.waitFor(() =>
    expect(
      dispatchedCommands().some(
        (command) =>
          command.type === "message.dispatch" && command.text === THREAD_HANDOFF_REQUEST_PROMPT,
      ),
    ).toBe(true),
  );
});

it("shows the summarizing banner while a manual handoff summary run is in progress", async () => {
  using _dismissals = withResetDismissals();
  const base = threadWithHistory("thread-handoff-summarizing", 41);
  const lastRunIndex = base.runs.length - 1;
  const lastUserIndex = base.items.findLastIndex((item) => item.type === "user_message");
  const lastAssistantIndex = base.items.findLastIndex((item) => item.type === "assistant_message");
  const runs = base.runs.map((runItem, index) =>
    index === lastRunIndex
      ? { ...runItem, status: "running" as const, completedAt: null }
      : runItem,
  );
  const items = base.items.flatMap((item, index) => {
    if (index === lastUserIndex && item.type === "user_message") {
      return [{ ...item, text: THREAD_HANDOFF_REQUEST_PROMPT }];
    }
    if (index === lastAssistantIndex) {
      return [];
    }
    return [item];
  });
  const thread = { ...base, runs, items };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText("Summarizing thread for handoff…")).toBeVisible();
});

it("opens a fresh pre-filled draft thread once the handoff summary reply is ready", async () => {
  using _dismissals = withResetDismissals();
  const base = threadWithHistory("thread-handoff-ready", 41);
  const lastUserIndex = base.items.findLastIndex((item) => item.type === "user_message");
  const lastAssistantIndex = base.items.findLastIndex((item) => item.type === "assistant_message");
  const items = base.items.map((item, index) => {
    if (index === lastUserIndex && item.type === "user_message") {
      return { ...item, text: THREAD_HANDOFF_REQUEST_PROMPT };
    }
    if (index === lastAssistantIndex && item.type === "assistant_message") {
      return {
        ...item,
        text: "1. Goal: ship long-thread handoff.\n2. Next step: verify mobile notice.",
      };
    }
    return item;
  });
  const thread = { ...base, items };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText("Handoff summary is ready")).toBeVisible();
  await page.getByRole("button", { name: "Continue in new thread" }).click();

  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toContain("/draft/");
  });
  await vi.waitFor(() => {
    const content = editor.element().textContent ?? "";
    expect(content).toContain("Goal: ship long-thread handoff.");
    expect(content).toContain("Next step: verify mobile notice.");
  });
});

it("suppresses the automatic long-thread offer banner in the Ze Dot project", async () => {
  using _dismissals = withResetDismissals();
  const zeDotProjectId = ProjectId.make("project-ze-dot");
  const thread = { ...threadWithHistory("thread-ze-dot-40", 40), projectId: zeDotProjectId };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
    extraProjects: [
      {
        id: zeDotProjectId,
        title: "Ze Dot",
        workspaceRoot: "/Users/dev/.ze-code-dot",
      },
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText("thread-ze-dot-40: question 39")).toBeVisible();
  await expect.element(page.getByText("This thread has reached 40 turns")).not.toBeInTheDocument();
});

it("keeps agent-dispatched messages in the main timeline without showing background relay UI in non-manager projects", async () => {
  using _dismissals = withResetDismissals();
  const base = threadWithHistory("thread-normal-agent-dispatch", 1);
  const dispatchText = "请修复 PR #1969 的冲突并运行定向单测";
  const items = base.items.map((item) =>
    item.type === "user_message"
      ? {
          ...item,
          text: dispatchText,
          createdBy: "agent" as const,
          creationSource: "mcp" as const,
          senderThreadId: ThreadId.make("thread-ze-dot-manager"),
        }
      : item,
  );
  const thread = { ...base, title: "ze-code 修复线程", items };
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await expect.element(page.getByText(dispatchText)).toBeVisible();
  expect(screen.container.querySelector("[data-background-relay-rail]")).toBeNull();
  expect(screen.container.querySelector("[data-background-relay-rail-toggle]")).toBeNull();
});

it("hides the left timeline minimap only in the Ze Dot primary manager thread", async () => {
  using _dismissals = withResetDismissals();
  const zeDotProjectId = ProjectId.make("project-ze-dot-minimap");
  const managerThread = {
    ...threadWithHistory("thread-ze-dot-manager-minimap", 4),
    projectId: zeDotProjectId,
    title: "总管 · 工作与雷达中心",
    pinned: true as const,
  };
  const normalThread = {
    ...threadWithHistory("thread-normal-project-minimap", 4),
    title: "ze-code 常规会话",
  };
  using _environment = installFakeEnvironment([managerThread, normalThread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
    extraProjects: [
      {
        id: zeDotProjectId,
        title: "Ze Dot",
        workspaceRoot: "/Users/dev/.ze-code-dot",
      },
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  // 1) Manager primary thread hides the left minimap rail.
  const managerRouter = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${managerThread.id}`] }),
  );
  await managerRouter.load();
  await using managerScreen = await render(<AppRoot router={managerRouter} />, { router: false });
  await expect.element(page.getByText("thread-ze-dot-manager-minimap: question 3")).toBeVisible();
  expect(managerScreen.container.querySelector('[data-testid="timeline-minimap"]')).toBeNull();

  // 2) Normal project thread still renders the left minimap rail as before.
  const normalRouter = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${normalThread.id}`] }),
  );
  await normalRouter.load();
  await using normalScreen = await render(<AppRoot router={normalRouter} />, { router: false });
  await expect.element(page.getByText("thread-normal-project-minimap: question 3")).toBeVisible();
  await expect.element(normalScreen.getByTestId("timeline-minimap")).toBeInTheDocument();
});
