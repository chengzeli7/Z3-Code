import "~/index.css";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import { EMPTY_TERMINAL_OUTPUT } from "@t3tools/shared/terminalOutput";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { useMessages } from "gt-react";
import { page } from "vite-plus/test/browser";
vi.mock(import("./CommandOutputPanel"), () => ({
  useCommandOutputStreaming: () => true,
  CommandOutputPanel: () => <div>Command output stream</div>,
}));
const commandOutput = (text: string) =>
  Atom.make(
    AsyncResult.success<CommandOutputView, never>({
      output: { ...EMPTY_TERMINAL_OUTPUT, text },
      running: true,
    }),
  );
let commandOutputAtom = commandOutput("");
vi.mock(import("../../state/orchestration"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      v2: { ...actual.orchestrationEnvironment.v2, commandOutput: () => commandOutputAtom },
    },
  };
});

import { render } from "../../../test/render";
import { backgroundWorkNowItems } from "./ThreadActivityBanners";
import { ThreadNow } from "./ThreadNow";

it("offers to open a subagent running in a linked environment", async () => {
  const remoteItemId = TurnItemId.make("subagent-item-1");
  await using screen = await render(
    <ThreadNow
      attention={null}
      goal={null}
      work={
        backgroundWorkNowItems({
          environmentId: EnvironmentId.make("mac"),
          threadId: ThreadId.make("parent"),
          tasks: [
            {
              taskId: "remote-task",
              itemId: remoteItemId,
              kind: "subagent",
              description: "Implement Anzen",
            },
          ],
          turnItems: [
            {
              id: remoteItemId,
              threadId: ThreadId.make("parent"),
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "running",
              title: "Implement Anzen",
              startedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
              completedAt: null,
              updatedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
              type: "subagent",
              subagentId: NodeId.make("subagent-1"),
              origin: "app_owned",
              driver: ProviderDriverKind.make("remote"),
              providerInstanceId: ProviderInstanceId.make("remote"),
              childThreadId: null,
              remoteChild: {
                environmentId: EnvironmentId.make("boat"),
                threadId: ThreadId.make("remote-child"),
                label: "Boat",
              },
              prompt: "",
              result: null,
            },
          ],
          stopDisabled: false,
          stopping: false,
          onStop: async () => undefined,
          onOpenThread: () => undefined,
        }).background
      }
    />,
  );
  const activeLine = screen.container.querySelector('[data-thread-now-active="true"]');
  expect(activeLine?.classList.contains("text-info-foreground")).toBe(true);
  expect(activeLine?.querySelector(".bg-info")).not.toBeNull();
  await screen.getByRole("button", { name: "Details", exact: true }).click();
  const details = page.getByRole("region", { name: "Background work" });
  await expect.element(details.getByRole("heading", { name: "Subagents" })).toBeVisible();
  const agent = details.getByRole("button", { name: "Open subagent: Implement Anzen" });
  await expect.element(agent.getByText("Running")).toBeVisible();
  await screen.getByRole("button", { name: "Hide", exact: true }).click();
  await expect.element(details).not.toBeInTheDocument();
});

it("offers Details for a task the line already shows only when the line is cut off", async () => {
  const view = (width: number, managerMode = false) => (
    <div style={{ width }}>
      <ThreadNow
        attention={null}
        goal={null}
        work={
          backgroundWorkNowItems({
            managerMode,
            environmentId: EnvironmentId.make("test"),
            threadId: ThreadId.make("thread"),
            tasks: [
              {
                taskId: "shell-task",
                itemId: TurnItemId.make("shell-item"),
                kind: "command",
                description: "sleep 600 && echo done",
                command: "sleep 600 && echo done",
                awaited: true,
              },
            ],
            // A running command whose output can stream, as OpenCode reports a background shell.
            turnItems: [
              {
                id: TurnItemId.make("shell-item"),
                threadId: ThreadId.make("thread"),
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "running",
                title: null,
                startedAt: null,
                completedAt: null,
                updatedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
                type: "command_execution",
                input: "sleep 600 && echo done",
              },
            ],
            stopDisabled: false,
            stopping: false,
            onStop: async () => undefined,
            onOpenThread: () => undefined,
          }).background
        }
      />
    </div>
  );
  await using screen = await render(view(600));
  await expect.element(page.getByText("Waiting · sleep 600 && echo done")).toBeVisible();
  expect(screen.container.querySelector('[data-thread-now-active="true"] .bg-info')).not.toBeNull();
  await expect.element(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Details", exact: true }))
    .not.toBeInTheDocument();

  await screen.rerender(view(160));
  await screen.getByRole("button", { name: "Details", exact: true }).click();
  await expect
    .element(
      page.getByRole("region", { name: "Background work" }).getByText("sleep 600 && echo done"),
    )
    .toBeVisible();
  await screen.getByRole("button", { name: "Hide", exact: true }).click();

  // The manager never puts the command on the line, even when it fits and has no output.
  await screen.rerender(view(600, true));
  expect(screen.container.textContent).not.toContain("sleep 600");
  await screen.getByRole("button", { name: "Details", exact: true }).click();
  await expect.element(page.getByText("Command output stream")).toBeVisible();
  expect(screen.container.textContent).toContain("sleep 600 && echo done");
  await screen.getByRole("button", { name: "Collapse", exact: true }).click();

  // Once the command prints, Details shows its output even when the line fits.
  commandOutputAtom = commandOutput("ready\n");
  await screen.rerender(view(600));
  commandOutputAtom = commandOutput("");
  await screen.rerender(view(601));
  await screen.getByRole("button", { name: "Details", exact: true }).click();
  await expect.element(page.getByText("Command output stream")).toBeVisible();
});

it("keeps long manager commands in Details and Stop reachable on narrow screens", async () => {
  const onStop = vi.fn(async () => undefined);
  const script = "python3 - <<'PY'\nimport subprocess\nprint('" + "x".repeat(300) + "')\nPY";
  function Commands() {
    const { background, userAction } = backgroundWorkNowItems(
      {
        managerMode: true,
        environmentId: EnvironmentId.make("test"),
        threadId: ThreadId.make("thread"),
        tasks: [script, "git status"].map((command) => ({
          taskId: command,
          kind: "command" as const,
          command,
          description: command,
          awaited: true,
        })),
        turnItems: [],
        stopDisabled: false,
        stopping: false,
        onStop,
        onOpenThread: () => undefined,
      },
      useMessages(),
    );
    return (
      <div data-manager-chat="" style={{ width: 280 }}>
        <ThreadNow attention={userAction} work={background} goal={null} />
      </div>
    );
  }
  await using screen = await render(<Commands />, { locale: "zh" });
  const line = screen.container.querySelector<HTMLElement>("[data-thread-now-line]")!;
  expect(line.textContent).toContain("后台任务 · 正在等待 2 条命令");
  expect(line.textContent).not.toContain("python3");
  expect(line.querySelector("svg")).toBeNull();
  expect(line.scrollWidth).toBe(line.clientWidth);
  const details = screen.getByRole("button", { name: "详情" });
  await details.click();
  const panel = screen.getByRole("region", { name: "后台任务" });
  await expect.element(panel).toBeVisible();
  expect(panel.element().textContent).toContain(script);
  expect(panel.element().textContent).toContain("git status");
  expect(line.scrollWidth).toBe(line.clientWidth);
  await screen.getByRole("button", { name: "收起", exact: true }).click();
  await expect.element(panel).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "停止", exact: true }).click();
  expect(onStop).toHaveBeenCalledTimes(1);
});
