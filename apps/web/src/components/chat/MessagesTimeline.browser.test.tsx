import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGuaguaAvatarStore } from "~/guaguaAvatarStore";
import { AudioPreview } from "../files/AudioPreview";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { RegistryContext } from "@effect/atom-react";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Subagent,
  DEFAULT_CLIENT_SETTINGS,
} from "@t3tools/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import {
  createRef,
  Profiler,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import * as DateTime from "effect/DateTime";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { observeResize } from "~/lib/observeResize";
import { RevertConfirmHost, openRevertConfirm } from "./ChatOverlayHosts";
import { buildGuaguaCardContextRecord, withGuaguaCardReference } from "./guaguaCardQuote";
import { MessagesTimeline } from "./MessagesTimeline";
import { TimelineMinimap } from "./TimelineMinimap";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { PortalContainerContext } from "../ui/portal-container";
import { ScrollToEndButton } from "./TimelineOverlays";
import { useTimelineFollow } from "./useTimelineFollow";
import { resolveTimelineIsAtEnd } from "./MessagesTimeline.logic";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import {
  type PendingApproval,
  deriveTimelineEntriesFromVisibleTurnItems,
} from "../../session-logic";
import { ViewedImagesTimelineRow } from "./TimelineWorkEntryRow";
import { thoughtPreviewMarkdown } from "./TimelineWorkEntryRow.logic";
import { wordsHast } from "~/markdown/wordsHast";
import { TimelineRowActivityCtx, TimelineRowCtx } from "./timelineRowContext";
import { ThinkingTimelineRow } from "./TimelineWorkGroupRows";
import { collectThreadFindRanges } from "./threadFindHighlights";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { rememberTimelinePosition } from "./timelineScrollAnchoring";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";

const environmentQuery = vi.hoisted(() => ({
  error: "Pull request not found" as string | null,
  data: null as unknown,
  titles: null as Atom.Atom<AsyncResult.AsyncResult<Record<ThreadId, string>, never>> | null,
  titleEnvironments: [] as EnvironmentId[],
}));
vi.mock(import("~/state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadTitles: (target) => {
        if (environmentQuery.titles === null)
          return actual.orchestrationEnvironment.threadTitles(target);
        environmentQuery.titleEnvironments.push(target.environmentId);
        return environmentQuery.titles;
      },
    },
  };
});
vi.mock(import("~/state/presentation"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const paired = Atom.make({ connection: { phase: "connected" } });
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationAtom: ((environmentId) =>
        String(environmentId) === "paired-machine"
          ? paired
          : actual.environmentPresentations.presentationAtom(
              environmentId,
            )) as typeof actual.environmentPresentations.presentationAtom,
    },
  };
});
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: environmentQuery.data,
    dataUpdatedAt: 0,
    error: environmentQuery.error,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

const stubbedAsset = vi.hoisted(() => ({ url: "", failed: false }));
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlState: ((...args: Parameters<typeof actual.useAssetUrlState>) =>
      args[1] === null
        ? { _tag: "Loading" }
        : stubbedAsset.failed
          ? { _tag: "Failure" }
          : stubbedAsset.url
            ? { _tag: "Success", url: stubbedAsset.url }
            : actual.useAssetUrlState(...args)) as typeof actual.useAssetUrlState,
    useAssetUrls: ((...args: Parameters<typeof actual.useAssetUrls>) =>
      stubbedAsset.url
        ? args[1].map(() => stubbedAsset.url)
        : actual.useAssetUrls(...args)) as typeof actual.useAssetUrls,
  };
});

const previewAccess = vi.hoisted(() => ({ granted: false }));
vi.mock(import("~/browser/previewRuntime"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewAvailableFor: ((...args) =>
      previewAccess.granted ||
      actual.isPreviewAvailableFor(...args)) as typeof actual.isPreviewAvailableFor,
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readEnvironmentScope: ((...args) =>
      previewAccess.granted ||
      actual.readEnvironmentScope(...args)) as typeof actual.readEnvironmentScope,
  };
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

// The timeline remembers scroll position and open disclosures per thread key,
// so every render gets a fresh thread.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function message(
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
  id = "message-1",
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: { id, createdAt: CREATED_AT, ...entry },
  } as Entry;
}

function v2Item(type: string, fields: Record<string, unknown>) {
  const id = (fields.id as string | undefined) ?? type;
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: "thread-1",
    sourceItemId: id,
    item: {
      id,
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: {},
      type,
      ...fields,
    },
  } as never;
}

async function renderElement(element: ReactElement, options: { router?: false } = {}) {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(element, { container, ...options });
  const buttons = (name: string | RegExp) =>
    [...container.querySelectorAll<HTMLElement>("button, [role=button]")].filter((button) => {
      const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return Object.assign(screen, {
    text: () => container.textContent ?? "",
    buttons,
    button: (name: string | RegExp) => {
      const [match] = buttons(name);
      if (!match) throw new Error(`Missing button: ${String(name)}`);
      return match;
    },
  });
}

function renderTimeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  return renderElement(
    <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
  );
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

function openThreadsAtLastUserMessage(): Disposable {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, openThreadsAtLastUserMessage: true });
  return { [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS) };
}

function setup({ scheduledTasks = [] as ReadonlyArray<{ id: string; title: string }> } = {}) {
  environmentQuery.error = "Pull request not found";
  environmentQuery.data = { tasks: scheduledTasks };
}

const TASK_ID = ScheduledTaskId.make("task-1");
const AUTOMATION_PROMPT = "Triage the inbox\n\nLabel every new issue and close duplicates.";

it("opens Edit on the first destination prompt and only offers a conversation rewind", async () => {
  const props = baseProps();
  const runs = ["failed", "destination", "later"].map((id) => RunId.make(id));
  const entries = runs.map((runId) => message(runId, { runId, inputIntent: "turn_start" }, runId));
  const onConfirm = vi.fn();
  const capturedAt = DateTime.makeUnsafe(CREATED_AT);
  const projection = {
    checkpointScopes: [],
    checkpoints: [
      {
        id: CheckpointId.make("before-destination"),
        scopeId: CheckpointScopeId.make("root"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: NodeId.make("destination"),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: null,
        ref: CheckpointRef.make("refs/t3/baseline"),
        status: "ready" as const,
        files: [],
        capturedAt,
        conversationOnly: true as const,
      },
    ],
  };
  await using screen = await renderElement(
    <RegistryContext value={appAtomRegistry}>
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        supportsConversationRollback
        availableRevertTurnCounts={new Map(runs.map((id, index) => [id, index + 1]))}
        onRevertToTurnCount={(turnCount, messageId) =>
          openRevertConfirm(props.routeThreadKey, { turnCount, messageId })
        }
      />
      <RevertConfirmHost
        threadKey={props.routeThreadKey}
        environmentId={ENVIRONMENT_ID}
        projection={projection}
        worktreePath="/worktree"
        taskFolderPath={null}
        onConfirm={onConfirm}
      />
    </RegistryContext>,
  );
  const edits = screen.getByRole("button", { name: "Edit from here" });
  await expect.element(edits.nth(1)).toBeEnabled();
  await edits.first().click();
  await expect.element(page.getByRole("button", { name: "Revert files too" })).toBeDisabled();
  await page.getByRole("button", { name: "Revert and keep changes" }).click();
  expect(onConfirm).toHaveBeenCalledWith(1, MessageId.make("destination"), false);
});

describe("MessagesTimeline work rows", () => {
  it("stays at the end when a shorter question reveals an unmeasured earlier reply", async () => {
    setup();
    const props = baseProps();
    const runId = RunId.make("active");
    const entries = [
      message("Run the checks.", {}, "earlier-prompt"),
      message("Previous result.\n\n".repeat(36), { role: "assistant" }, "earlier-reply"),
      message("Start another run.", { runId }, "prompt"),
      ...Array.from({ length: 12 }, (_, i) =>
        message(`Checking ${i}.`, { role: "assistant", runId }, `check-${i}`),
      ),
      work("question", {
        runId,
        label: "Input requested",
        itemType: "user_input_request",
        tone: "tool",
      }),
      message("Still working.", { role: "assistant", runId }, "last"),
    ];
    const initialInset = 500;
    const shrunkInset = 275;
    const timeline = (inset: number) => (
      <div style={{ height: 748, width: 900, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          timelineEntries={entries}
          isWorking
          runningRunId={runId}
          awaitingUser="input"
          contentInsetEndAdjustment={inset}
        />
      </div>
    );
    await using screen = await render(timeline(initialInset));
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distance = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Still working.");
      expect(viewport.scrollTop).toBeGreaterThan(0);
      // The initial estimated height can also briefly report zero distance.
      expect(props.listRef.current!.getState().isFollowingEnd).toBe(true);
      expect(distance()).toBeLessThanOrEqual(1);
    });
    const shortfalls: number[] = [];
    // Scroll events dispatch a frame late, so one can read the content after the revealed reply
    // grew it but before Legend pins the end. Skip the two positions that were the end when set:
    // the initial pin, and the browser's clamp when the shrinking inset shortens the content.
    const settledScrollTop = viewport.scrollTop;
    const clampedScrollTop = settledScrollTop - (initialInset - shrunkInset);
    viewport.addEventListener("scroll", () => {
      const top = viewport.scrollTop;
      if (top !== settledScrollTop && top !== clampedScrollTop) shortfalls.push(distance());
    });

    await screen.rerender(timeline(shrunkInset));
    await vi.waitFor(() => {
      expect(viewport.textContent).toContain("Previous result.");
      expect(shortfalls.length).toBeGreaterThan(0);
      expect(distance()).toBeLessThanOrEqual(1);
    });
    expect(Math.max(...shortfalls)).toBeLessThanOrEqual(1);
  });

  it.each([
    { targetEnvironment: ENVIRONMENT_ID, href: `/${ENVIRONMENT_ID}/older-thread`, refresh: true },
    {
      targetEnvironment: "linked-machine",
      href: `/linked/${ENVIRONMENT_ID}/linked-machine/older-thread`,
      refresh: false,
    },
  ])(
    "links a thread read using its recorded title and environment",
    async ({ targetEnvironment, href, refresh }) => {
      setup();
      const titles = Atom.make<AsyncResult.AsyncResult<Record<ThreadId, string>, never>>(
        AsyncResult.initial(),
      );
      const registry = AtomRegistry.make();
      using _registry = { [Symbol.dispose]: () => registry.dispose() };
      environmentQuery.titles = titles;
      environmentQuery.titleEnvironments = [];
      onTestFinished(() => {
        environmentQuery.titles = null;
      });
      const projectedItem = v2Item("dynamic_tool", {
        runId: null,
        toolName: "mcp__t3-code__t3_thread_read",
        input: { threadId: "older-thread" },
        output: {
          thread: {
            threadId: "older-thread",
            title: "Recorded title",
            link: `[Recorded title](t3-thread://v2/${targetEnvironment}/older-thread)`,
          },
        },
        outputOmitted: true,
        updatedAt: DateTime.makeUnsafe(CREATED_AT),
      });
      const entries = deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [projectedItem],
        optimisticMessages: [],
      });
      const props = baseProps();
      await using screen = await renderElement(
        <RegistryContext value={registry}>
          <MessagesTimeline {...props} timelineEntries={entries} />
        </RegistryContext>,
      );
      await expect
        .element(screen.getByRole("link", { name: "Recorded title" }))
        .toHaveAttribute("href", href);
      if (refresh) {
        expect(new Set(environmentQuery.titleEnvironments)).toEqual(new Set([targetEnvironment]));
        await act(() =>
          registry.set(
            titles,
            AsyncResult.success({ [ThreadId.make("older-thread")]: "Current title" }),
          ),
        );
        await expect
          .element(screen.getByRole("link", { name: "Current title" }))
          .toHaveAttribute("href", href);
      } else {
        expect(environmentQuery.titleEnvironments).toEqual([]);
      }
    },
  );

  it.each(["following", "matching the estimate", "streaming", "reading history", "scrolling up"])(
    "lands a manager reply while %s",
    async (mode) => {
      const props = baseProps();
      const runId = RunId.make("manager-run");
      const reply = "Here are the results.\n\n".repeat(7);
      const entries = Array.from({ length: 24 }, (_, i) =>
        message(`Earlier ${i}`, {}, `past-${i}`),
      );
      // Legend estimates a new assistant row from earlier replies of the same type.
      if (mode === "matching the estimate") {
        entries.push(
          message(reply, { role: "assistant", runId: RunId.make("past-run") }, "past-reply"),
        );
      }
      entries.push(
        message("Current request", { runId }, "request"),
        work("launch", {
          runId,
          label: "Launched thread",
          toolData: { toolName: "t3_thread_launch" },
          itemType: "dynamic_tool",
          tone: "tool",
          toolLifecycleStatus: "completed",
        }),
      );
      const ui = (status: "waiting" | "streaming" | "completed") => {
        const running = status !== "completed";
        return (
          <div
            data-manager-chat=""
            style={{ height: 480, width: 760, display: "flex", flexDirection: "column" }}
          >
            <MessagesTimeline
              {...props}
              managerTasks={[]}
              hideBackgroundRelayTurns
              isWorking={running}
              runningRunId={running ? runId : null}
              latestRun={{
                runId,
                status: running ? "running" : "completed",
                startedAt: CREATED_AT,
                completedAt: running ? null : CREATED_AT,
              }}
              activeTurnStartedAt={running ? CREATED_AT : null}
              timelineEntries={
                status === "waiting"
                  ? entries
                  : [
                      ...entries,
                      message(reply, { role: "assistant", runId, streaming: running }, "reply"),
                    ]
              }
            />
          </div>
        );
      };
      await using screen = await render(ui("waiting"));
      const viewport = props.listRef.current!.getScrollableNode()!;
      const gap = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      await vi.waitFor(() => {
        expect(props.listRef.current!.getState().isFollowingEnd).toBe(true);
        expect(gap()).toBeLessThan(2);
        expect(viewport.querySelector("[data-manager-thinking]")).toBeTruthy();
      });
      await expect.element(screen.getByRole("img", { name: "Thinking" })).toBeVisible();
      // Exercise follow release and re-entry after the opening scroll has settled.
      viewport.scrollTop -= 350;
      const following = () => props.listRef.current!.getState().isFollowingEnd;
      await vi.waitFor(() => expect(following()).toBe(false));
      const reading = mode === "reading history";
      if (!reading) {
        viewport.scrollTop = viewport.scrollHeight;
        await vi.waitFor(() => expect(following()).toBe(true));
      }
      const anchor = screen.getByText(reading ? "Earlier 16" : "Current request").element();
      const position = () => anchor.getBoundingClientRect().top;
      const initialHeight = viewport.scrollHeight;
      const initialTop = viewport.scrollTop;
      const positions = [position()];
      let interruptedAt: number | undefined;
      viewport.addEventListener("scroll", () => {
        positions.push(position());
        if (
          mode === "scrolling up" &&
          viewport.scrollTop > initialTop &&
          interruptedAt === undefined
        ) {
          viewport.scrollTop -= 75;
          interruptedAt = viewport.scrollTop;
        }
      });
      if (mode === "streaming") {
        await screen.rerender(ui("streaming"));
        await vi.waitFor(() => expect(positions.length).toBeGreaterThan(1));
      }
      await screen.rerender(ui("completed"));
      await vi.waitFor(() => {
        expect(viewport.querySelector("[data-manager-thinking]")).toBeNull();
        expect(viewport.scrollHeight - initialHeight).toBeGreaterThan(150);
        if (reading || mode === "scrolling up") {
          expect(following()).toBe(false);
          expect(viewport.scrollTop).toBe(reading ? initialTop : interruptedAt);
        } else {
          expect(gap()).toBeLessThan(2);
        }
      });
      expect(anchor.checkVisibility()).toBe(true);
      positions.push(position());
      if (reading) {
        expect(new Set(positions).size).toBe(1);
      } else if (mode === "scrolling up") {
        expect(gap()).toBeGreaterThan(75);
      } else {
        const growth = viewport.scrollHeight - initialHeight;
        for (let i = 1; i < positions.length; i++) {
          const step = positions[i - 1]! - positions[i]!;
          expect(step).toBeGreaterThanOrEqual(-1);
          expect(step).toBeLessThan(growth / 2);
        }
      }
    },
  );

  it("keeps following a streaming turn after a heading is expanded at the bottom", async () => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const entries = [
      ...Array.from({ length: 12 }, (_, index) =>
        message(`Earlier context ${index}`, {}, `context-${index}`),
      ),
      message("Progress details\n\n".repeat(50), { role: "assistant", runId }, "progress"),
      // Two tools keep the long progress message folded so the heading is visible at the bottom.
      work("work-step", { runId, label: "Ran check", tone: "tool" }),
      work("work-test", { runId, label: "Ran tests", tone: "tool" }),
      message("Done", { role: "assistant", runId }, "final"),
    ];
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    await expect.element(heading).toHaveStyle({ pointerEvents: "auto" });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2));
    await heading.click();
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          ...entries,
          message("Streamed reply\n\n".repeat(40), { role: "assistant", runId }, "streamed"),
        ]}
      />,
    );
    // Expanding the heading and appending a response can queue two smooth scrolls.
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2), { timeout: 2500 });
  });

  it("pins the live end immediately when the timeline narrows or shrinks during a turn", async () => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const wrappedParagraph =
      "Narrowing the chat column during an active turn rewraps every mounted paragraph onto more lines and pushes the latest output below the viewport unless end pinning snaps instead of smooth scrolling. ".repeat(
        8,
      );
    const reply = (id: string) =>
      message(`${wrappedParagraph}\n\n${wrappedParagraph}`, { role: "assistant", runId }, id);
    const entries = [
      ...Array.from({ length: 6 }, (_, index) =>
        message(`Earlier context ${index}: ${wrappedParagraph}`, {}, `context-${index}`),
      ),
      reply("progress"),
    ];
    // The app shell subscribes to the shared resize observer before any list mounts, so it is
    // notified before Legend measures the resized viewport and rewrapped rows.
    const shell = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => shell.remove());
    onTestFinished(observeResize(shell, () => {}));
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    // The estimated layout can report a zero distance before the first end pin.
    await vi.waitFor(() => {
      expect(props.listRef.current!.getState().isFollowingEnd).toBe(true);
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(distanceFromEnd()).toBeLessThan(2);
    });
    using scrollTo = vi.spyOn(viewport, "scrollTo");
    const pinnedEnd = (behavior: ScrollBehavior) =>
      vi.waitFor(() => {
        expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior }));
        expect(distanceFromEnd()).toBeLessThan(2);
      });

    // Read after Legend's resize observers and their microtasks, before the frame paints.
    const distanceAfterResize = (change: () => void) =>
      new Promise<number>((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve(distanceFromEnd());
        });
        observer.observe(viewport);
        change();
      });

    // Start a smooth streaming pin, then narrow the viewport while it is running.
    await screen.rerender(
      <MessagesTimeline {...props} timelineEntries={[...entries, reply("first")]} />,
    );
    await vi.waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" })),
    );
    expect(
      await distanceAfterResize(() => {
        container.style.width = "380px";
      }),
    ).toBeLessThan(2);
    await pinnedEnd("instant");

    // Normal streaming growth with a steady viewport still scrolls smoothly.
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[...entries, reply("first"), reply("second")]}
      />,
    );
    await pinnedEnd("smooth");

    // Shrinking height (terminal drawer) pins immediately, including concurrent row growth
    // and while scrollToOffset temporarily clears Legend's isFollowingEnd.
    const newestRow = viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]");
    const lastRow = newestRow[newestRow.length - 1]!;
    expect(
      await distanceAfterResize(() => {
        lastRow.style.paddingBottom = "180px";
        container.style.height = "300px";
      }),
    ).toBeLessThan(2);
    expect(
      await distanceAfterResize(() => {
        void props.listRef.current!.scrollToOffset({
          offset: viewport.scrollHeight - viewport.clientHeight,
          animated: false,
        });
        expect(props.listRef.current!.getState().isFollowingEnd).toBe(false);
        container.style.width = "320px";
      }),
    ).toBeLessThan(2);

    // A reader scrolled up in history is never pulled back to the end on resize.
    viewport.scrollTop = 0;
    await vi.waitFor(() => expect(props.listRef.current!.getState().isFollowingEnd).toBe(false));
    scrollTo.mockClear();
    expect(
      await distanceAfterResize(() => {
        container.style.width = "640px";
      }),
    ).toBeGreaterThan(500);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it.each(["delegated", "legacy", "missing"] as const)(
    "uses the reported task for %s completion notifications",
    async (source) => {
      setup();
      const now = DateTime.makeUnsafe(CREATED_AT);
      const childThreadId = ThreadId.make("shared-child");
      const task = (
        id: string,
        status: OrchestrationV2Subagent["status"],
        result: string,
      ): OrchestrationV2Subagent => ({
        id: NodeId.make(id),
        threadId: ThreadId.make("thread-1"),
        runId: null,
        parentNodeId: NodeId.make("parent-root"),
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Simplify delivery",
        title: "Simplify delivery",
        model: null,
        status,
        result,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      const tasks = [
        task("original", "interrupted", "Old interrupted progress"),
        task("continued", "completed", "Final implementation report"),
        task(
          "follow-up",
          "completed",
          "## Follow-up\n**Result:** `#` starts a comment in <Config>",
        ),
      ];
      using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
        Atom.make({
          projection: { subagents: tasks, turnItems: [], visibleTurnItems: [] },
        }) as never,
      );
      const onOpenThread = vi.fn();
      await using screen = await renderTimeline(
        (source === "delegated" ? ["continued", "follow-up"] : [source]).map((id) =>
          work(`notification-${id}`, {
            label: "Notification fallback",
            tone: "info",
            itemType: "notification",
            projectedItem: v2Item("notification", {
              id: `notification-${id}`,
              source:
                source === "legacy"
                  ? { kind: "subagent", childThreadId }
                  : { kind: "delegated_task", childThreadId, taskIds: [NodeId.make(id)] },
              outcome: "completed",
              summary: "Notification fallback",
            }),
          }),
        ),
        { onOpenThread },
      );
      if (source === "delegated") {
        expect(screen.text()).toContain("Final implementation report");
        // A result is Markdown: the row shows its text, and text that is not syntax stays.
        expect(screen.text()).toContain("Follow-up Result: # starts a comment in <Config>");
        expect(screen.text()).not.toContain("Old interrupted progress");
        await click(screen.buttons("Open Simplify delivery")[0]!);
        // A subagent's card says how it was clicked, so it opens beside the thread or in its place.
        expect(onOpenThread).toHaveBeenCalledWith(childThreadId, undefined, "primary");
      } else if (source === "legacy") {
        expect(screen.text()).toContain("Old interrupted progress");
      } else {
        expect(screen.text()).toContain("Notification fallback");
        expect(screen.text()).not.toContain("Old interrupted progress");
      }
    },
  );

  it("keeps the work disclosure per thread when a fork shares its agents", async () => {
    setup();
    using _threadAtom = vi
      .spyOn(environmentThreadDetails, "threadAtom")
      .mockReturnValue(Atom.make({ projection: { subagents: [] } }) as never);
    const subagent = (id: string) =>
      ({
        id,
        kind: "event",
        createdAt: CREATED_AT,
        projectedItem: v2Item("subagent", {
          id,
          status: "running",
          subagentId: id,
          origin: "app_owned",
          driver: "codex",
          providerInstanceId: "codex",
          childThreadId: `${id}-thread`,
          prompt: `Inspect ${id}`,
          result: null,
        }),
      }) as Entry;
    const props = baseProps();
    const parent = props.routeThreadKey;
    const fork = `${parent}-fork`;
    const timeline = (routeThreadKey: string) => (
      <MessagesTimeline
        {...props}
        routeThreadKey={routeThreadKey}
        isWorking
        runningRunId={RunId.make("run-1")}
        timelineEntries={[
          subagent("child-a"),
          subagent("child-b"),
          subagent("child-c"),
          subagent("child-d"),
        ]}
      />
    );
    await using screen = await renderElement(timeline(parent));
    const work = screen.getByRole("button", { name: /Working/ });
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(3));
    await screen.getByRole("button", { name: "Show 1 more" }).click();
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(4));
    await screen.getByRole("button", { name: "Show less" }).click();
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(3));
    const wait = screen.getByRole("button", { name: "Waiting on 4 subagents" });
    await wait.click();
    await vi.waitFor(() => {
      expect(screen.buttons("Open Subagent")).toHaveLength(4);
      expect(screen.buttons("Show 1 more")).toHaveLength(0);
    });
    await wait.click();
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(3));
    await work.click();
    await expect.element(work).toHaveAttribute("aria-expanded", "false");
    await vi.waitFor(() => {
      expect(screen.text()).toContain("4 active agents");
      expect(screen.buttons("Open Subagent")).toHaveLength(0);
    });

    await screen.rerender(timeline(fork));
    await expect.element(work).toHaveAttribute("aria-expanded", "true");

    await screen.rerender(timeline(parent));
    await expect.element(work).toHaveAttribute("aria-expanded", "false");
  });

  it("wraps fetched file reads and highlights more lines as they scroll into view", async () => {
    setup();
    const path = "/repo/src/a/long/path/to/worker.ts";
    const firstLine = `    const workerName = "${"background worker ".repeat(6)}";`;
    const lines = [
      firstLine,
      "/* A multiline comment",
      ...Array.from({ length: 36 }, () => "    continue;"),
      "*/",
      "    continue;",
    ];
    const fields = {
      id: "read-source",
      runId: null,
      toolName: "read",
      input: { path },
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: [
        {
          type: "text",
          text: [
            `Read file ${path}, lines 2115-2154`,
            ...lines.map((text, index) => `${2115 + index}: ${text}`),
          ].join("\n"),
        },
      ],
    }) as { item: unknown };
    environmentQuery.error = null;
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo" },
    );
    screen.container.style.width = "390px";
    const toggle = screen.button(/^Read .*worker\.ts/);
    await click(toggle);
    const output = await vi.waitFor(() => {
      const region = screen.container.querySelector<HTMLElement>('[aria-label="File contents"]');
      expect(region).not.toBeNull();
      return region!;
    });
    const codeLines = Array.from(output.querySelectorAll("code"));
    const [first, second] = codeLines;
    const last = codeLines.at(-1)!;
    expect(first?.textContent).toBe(firstLine);
    expect(first!.getBoundingClientRect().height).toBeGreaterThan(
      second!.getBoundingClientRect().height,
    );
    expect(output.scrollWidth).toBe(output.clientWidth);
    expect(output.scrollHeight).toBeGreaterThan(output.clientHeight);
    expect(screen.text()).toContain("L2115-2154");
    expect(screen.text()).not.toContain("Read file ");

    await userEvent.hover(page.getByText("worker.ts", { exact: true }));
    await vi.waitFor(() => {
      const viewport = document.querySelector('[data-slot="tooltip-viewport"]');
      expect(viewport?.textContent).toBe(path);
      expect(viewport?.querySelectorAll(":scope > span > span")).toHaveLength(
        path.split("/").length,
      );
    });

    await vi.waitFor(() => expect(first?.querySelector("span")?.style.color).toBeTruthy());
    expect(last.querySelector("span")).toBeNull();
    await act(async () => {
      output.scrollTop = output.scrollHeight;
    });
    await vi.waitFor(() => expect(last.querySelector("span")?.style.color).toBeTruthy());
    expect(codeLines[37]?.querySelector("span")?.style.color).toBe(
      second?.querySelector("span")?.style.color,
    );
    expect(last.textContent).toBe(lines.at(-1));

    await click(output);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await click(toggle);
    expect(screen.container.contains(output)).toBe(false);
  });

  it("shows the absolute path once in an expanded missing-file error", async () => {
    setup();
    const relativePath = "opencode/missing.txt";
    const path = `/worktrees/feature/${relativePath}`;
    const fields = {
      id: "read-missing",
      runId: null,
      status: "failed",
      toolName: "read",
      input: { path: relativePath },
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: [{ type: "text", text: `File not found: ${relativePath}` }],
    }) as { item: unknown };
    environmentQuery.error = null;
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo", markdownCwd: "/worktrees/feature" },
    );
    const toggle = screen.button(/^Read .*missing\.txt/);
    await click(toggle);
    const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    await vi.waitFor(() => {
      expect(details?.textContent).toBe(`File not found: ${path}`);
    });
  });

  it.each([
    {
      provider: "Cursor SDK",
      path: "/repo/config.json",
      content: '{\n\n  "enabled": true\n}',
      output: { content: '{\n\n  "enabled": true\n}', totalLines: 4, fileSize: 22 },
    },
    {
      provider: "Grok ACP",
      path: "/repo/README.md",
      content: "# todo_list",
      // From the archived Grok 1.0.41 todo_list recording, with the workspace path resolved.
      output: {
        type: "ReadFile",
        FileContent: {
          content: "1→# todo_list\n",
          content_concise: "1→# todo_list\n",
          absolute_path: "/repo/README.md",
          offset: null,
          raw_output: "# todo_list\n",
          total_lines: 2,
        },
      },
    },
  ])(
    "opens a whole-file $provider read without a gutter or range",
    async ({ path, content, output }) => {
      setup();
      await using screen = await renderTimeline(
        deriveTimelineEntriesFromVisibleTurnItems({
          visibleTurnItems: [
            v2Item("dynamic_tool", {
              id: "read-config",
              runId: null,
              toolName: "Read",
              input: { path },
              output,
              updatedAt: DateTime.makeUnsafe(CREATED_AT),
            }),
          ],
          optimisticMessages: [],
        }),
        { workspaceRoot: "/repo" },
      );
      const toggle = screen.button(/^Read /);
      await click(toggle);
      const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
      const region = details?.querySelector('[aria-label="File contents"]');
      const lines = Array.from(region?.querySelectorAll("code") ?? []);
      expect(lines.map((line) => line.textContent)).toEqual(content.split("\n"));
      for (const line of lines) {
        expect(line.getBoundingClientRect().height).toBeGreaterThan(0);
      }
      expect(region?.querySelector('[aria-hidden="true"]')).toBeNull();
      expect(details?.textContent).not.toMatch(/L\d+-\d+/);
    },
  );

  it("toggles an answered feedback report from the keyboard", async () => {
    setup();
    using consoleError = vi.spyOn(console, "error");
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("feedback_request", {
            feedbackStatus: "sent",
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
            preview: {
              kind: "bug",
              subject: "Sample subject",
              expected: "",
              actual: "",
              workaround: "",
              trace: null,
            },
          }),
        ],
        optimisticMessages: [],
      }),
    );
    const toggle = screen.getByRole("button", { name: /Feedback for the T3 team/ });
    toggle.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard(" ");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("shows empty answers to a question in the row and its details", async () => {
    setup();
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("user_input_request", {
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
            requestId: "question",
            questions: [
              {
                id: "target",
                header: "Target",
                question: "Which target?",
                options: [{ label: "Submit empty value", description: "", value: "" }],
              },
              {
                id: "extras",
                header: "Extras",
                question: "Which extras?",
                options: [],
                multiSelect: true,
              },
            ],
            questionAnswer: {
              requestId: "question",
              answers: { target: "", extras: [] },
              attachmentsByQuestionId: {},
              questionTextById: { target: "Which target?", extras: "Which extras?" },
            },
          }),
        ],
        optimisticMessages: [],
      }),
    );
    const row = screen.button(/Which target\?/);
    expect(row.textContent).toContain("Submit empty value · None selected");
    await click(row);
    await vi.waitFor(() => expect(screen.text()).toContain("Which extras?None selected"));
  });
});

describe("MessagesTimeline messages", () => {
  it("settles when equally long messages have very different rendered heights", async () => {
    const props = baseProps();
    const tall = message("a\n\n".repeat(6000), { role: "assistant" }, "tall");
    const earlier = Array.from({ length: 80 }, (_, index) =>
      message(
        `<details><summary>Reply ${index}</summary>${"compact ".repeat(2250)}</details>`,
        { role: "assistant" },
        `earlier-${index}`,
      ),
    );
    let nestedCommits = 0;
    let maxNestedCommits = 0;
    const onRender = (_id: string, phase: string) => {
      nestedCommits = phase === "nested-update" ? nestedCommits + 1 : 0;
      maxNestedCommits = Math.max(maxNestedCommits, nestedCommits);
    };
    const timeline = (entries: Entry[]) => (
      <Profiler id="timeline" onRender={onRender}>
        <MessagesTimeline {...props} timelineEntries={entries} />
      </Profiler>
    );
    await using screen = await renderElement(timeline([tall]));
    await vi.waitFor(() =>
      expect(props.listRef.current?.getState().sizeAtIndex(0)).toBeGreaterThan(100_000),
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await screen.rerender(timeline([...earlier, tall]));
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 0, animated: false });
    });
    await vi.waitFor(async () => {
      await act(() => {
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(screen.text().includes("Reply 0")).toBe(true);
      expect(props.listRef.current!.getState().sizeAtIndex(0)).toBeGreaterThan(0);
    });
    expect(maxNestedCommits).toBeLessThan(20);
  });

  it("keeps rows in item order after a reload or thread switch, before any timer runs", async () => {
    setup();
    // NVDA's browse mode keeps the first DOM order it reads, so a timer that sorts rows later is too late.
    using _timers = fakeTimers();
    const thread = (name: string) =>
      Array.from({ length: 120 }, (_, index) =>
        message(
          `${name} turn ${index}:\n\n${"x ".repeat(200)}`,
          { role: index % 2 === 0 ? "user" : "assistant" },
          `${name}-${index}`,
        ),
      );
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={thread("A")} />,
    );
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const expectItemOrder = () => {
      const turns = turnsInDomOrder();
      expect(turns).toEqual(turns.toSorted((a, b) => a - b));
    };

    expect(screen.text()).toContain("A turn 118:");
    expect(turnsInDomOrder()).toContain(0);
    expectItemOrder();

    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-other`}
        timelineEntries={thread("B")}
      />,
    );
    expect(screen.text()).toContain("B turn 118:");
    expect(screen.text()).not.toContain("A turn");
    expectItemOrder();
  });

  it("opens a working parent thread at its end without landing short", async () => {
    setup();
    const props = baseProps();
    const parent = Array.from({ length: 30 }, (_, index) =>
      message(
        `Parent turn ${index}:\n\n${"x ".repeat(200)}`,
        { role: index % 2 === 0 ? "user" : "assistant" },
        `parent-${index}`,
      ),
    );
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        parentThreadLink={{ title: "Parent thread", open: () => {} }}
        timelineEntries={[message("Short child reply.", { role: "assistant" }, "child-0")]}
      />,
    );
    expect(screen.text()).toContain("Subagent of");
    const viewport = props.listRef.current!.getScrollableNode()!;
    const end = () => viewport.scrollHeight - viewport.clientHeight;
    // Distance from the end as each scroll lands, against the content height at that moment.
    const shortfalls: number[] = [];
    viewport.addEventListener("scroll", () =>
      shortfalls.push(Math.round(end() - viewport.scrollTop)),
    );

    // A working parent's footer (queued turns, its subagents) is taller than the child's.
    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-parent`}
        timelineEntries={parent}
        footer={<div style={{ height: 300 }}>Waiting on 4 subagents</div>}
        isWorking
      />,
    );
    await vi.waitFor(() => {
      expect(screen.text()).toContain("Parent turn 29:");
      expect(end() - viewport.scrollTop).toBeLessThanOrEqual(1);
      expect(shortfalls.length).toBeGreaterThan(0);
    });

    expect(shortfalls).toEqual(shortfalls.map(() => 0));
  });

  it("opens at the last user message and lets go of the end when the reply overflows", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    const onIsAtEndChange = vi.fn();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        onIsAtEndChange={onIsAtEndChange}
        timelineEntries={[
          message("Earlier question.", {}, "question-0"),
          message("Earlier answer.\n\n".repeat(40), { role: "assistant" }, "answer-0"),
          message("Latest question.", {}, "question-1"),
          message("Latest answer.\n\n".repeat(80), { role: "assistant" }, "answer-1"),
        ]}
      />,
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const question = page.getByText("Latest question.").element();
      const offset = question.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(80);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(1);
      expect(onIsAtEndChange).toHaveBeenLastCalledWith(false);
    });
    expect(screen.text()).toContain("Latest answer.");
  });

  it("renders unsafe user HTML as inert source text", async () => {
    const source =
      '<script>globalThis.__t3Xss = 1</script><img src="x" onerror="globalThis.__t3Xss = 2">';
    await using screen = await renderTimeline([message(source)]);
    expect(screen.text()).toContain(source);
    expect(screen.container.querySelector("script, img")).toBeNull();
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  it("renders sanitized raw HTML in assistant messages", async () => {
    await using screen = await renderTimeline([
      message(
        [
          '<details onclick="globalThis.__t3Xss = 1">',
          "<summary>Safe details</summary>",
          "<script>globalThis.__t3Xss = 2</script>",
          '<img src="x" onerror="globalThis.__t3Xss = 3">',
          '<a href="javascript:globalThis.__t3Xss = 4">Unsafe link</a>',
          "</details>",
        ].join(""),
        { role: "assistant" },
      ),
    ]);
    expect(screen.container.querySelector("[data-markdown-details]")?.textContent).toContain(
      "Safe details",
    );
    expect(screen.text()).not.toContain("<details");
    expect(screen.container.querySelector("script, [onclick], [onerror]")).toBeNull();
    expect(screen.container.innerHTML).not.toContain("javascript:");
    await click(screen.button("Safe details"));
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  const disclosureModes = ["inline", "delayed"];
  it.each(disclosureModes)("keeps the scroll position when toggling %s output", async (mode) => {
    const inline = mode === "inline" || mode === "at-end";
    setup();
    environmentQuery.data =
      mode === "grouped-end"
        ? {
            output: { text: `${"output line\n".repeat(10)}TOOL_INPUT_END`, truncated: false },
            running: false,
          }
        : null;
    environmentQuery.error = null;
    const props = baseProps();
    const composerOverlayHeight = mode === "grouped-end" ? 140 : 200;
    const tallEntries = Array.from({ length: 12 }, (_, index) =>
      message(
        `Message ${index}\n\n${"Long paragraph. ".repeat(80)}`,
        { role: "assistant" },
        `tall-${index}`,
      ),
    );
    const projectedItem = makeStreamingTimelineFixture().visibleTurnItems[1]!;
    const source = {
      detail: () => Atom.make(AsyncResult.initial()),
      commandOutput: () => Atom.make(AsyncResult.initial()),
    };
    let routeThreadKey = props.routeThreadKey;
    const timeline = () => (
      <MessagesTimeline
        {...props}
        routeThreadKey={routeThreadKey}
        liveFollowEnabled={mode === "at-end"}
        isWorking={mode === "at-end"}
        {...(inline
          ? {}
          : {
              turnItemSource: {
                detail: () => source.detail(),
                commandOutput: () => source.commandOutput(),
              },
            })}
        contentInsetEndAdjustment={composerOverlayHeight}
        timelineEntries={[
          ...tallEntries.slice(0, 6),
          {
            id: "tool-near-composer",
            kind: "work",
            createdAt: CREATED_AT,
            entry: {
              id: "tool-near-composer",
              createdAt: CREATED_AT,
              label: "Example tool",
              toolTitle: "Example tool",
              tone: "tool",
              itemType: "dynamic_tool",
              toolLifecycleStatus: "completed",
              toolData: { input: { query: `${"x".repeat(1200)} TOOL_INPUT_END` } },
              ...(inline
                ? {}
                : {
                    itemType: "command_execution",
                    projectedItem,
                    structuredPayload: projectedItem.item,
                  }),
            },
          },
          ...(mode.startsWith("grouped-")
            ? [
                {
                  id: "another-tool",
                  kind: "work" as const,
                  createdAt: CREATED_AT,
                  entry: {
                    id: "another-tool",
                    createdAt: CREATED_AT,
                    label: "Other tool",
                    tone: "tool" as const,
                    itemType: "dynamic_tool" as const,
                    toolLifecycleStatus: "completed" as const,
                    toolData: { input: { query: "other" } },
                  },
                },
              ]
            : []),
          ...(mode === "grouped-end"
            ? [message("Completed.", { role: "assistant" }, "final-message")]
            : mode === "at-end"
              ? [message("Done.", { role: "assistant" }, "final-message")]
              : tallEntries.slice(6)),
        ]}
      />
    );
    await using screen = await renderElement(
      mode === "grouped-delayed" ? (
        <MessagesTimeline {...props} timelineEntries={[message("Previous thread")]} />
      ) : (
        timeline()
      ),
    );
    if (mode === "grouped-end") screen.container.style.height = "648px";
    await vi.waitFor(() => expect(props.listRef.current?.getScrollableNode()).toBeTruthy());
    const viewport = props.listRef.current!.getScrollableNode()!;
    if (mode === "grouped-delayed") {
      routeThreadKey = `${routeThreadKey}-switched`;
      await screen.rerender(timeline());
      await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(3000));
      await act(() => viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 })));
    }
    if (mode.startsWith("grouped-")) {
      const group = () =>
        screen.container.querySelector<HTMLElement>(
          '[data-timeline-row-kind="work-toggle"] button',
        );
      // Rows above the group are measured after the first scroll lands, so the
      // group can settle off screen, where its expanded rows never mount.
      await vi.waitFor(async () => {
        await act(() => {
          void props.listRef.current!.scrollToIndex({ index: 6, animated: false });
        });
        const viewportRect = viewport.getBoundingClientRect();
        const groupRect = group()?.getBoundingClientRect();
        expect(groupRect?.top).toBeGreaterThanOrEqual(viewportRect.top);
        expect(groupRect?.bottom).toBeLessThanOrEqual(viewportRect.bottom - composerOverlayHeight);
      });
      await click(group()!);
      await vi.waitFor(() =>
        expect(
          screen.container.querySelector('[data-work-entry-id="tool-near-composer"]'),
        ).not.toBeNull(),
      );
      if (mode === "grouped-delayed") {
        await click(
          screen.container.querySelector<HTMLElement>('[data-work-entry-id="tool-near-composer"]')!,
        );
        await vi.waitFor(() => expect(screen.text()).toContain("Loading output"));
        await click(group()!);
      }
    }
    const header = () => {
      if (mode === "grouped-end")
        return screen.container.querySelector<HTMLElement>(
          '[data-work-entry-id="tool-near-composer"]',
        )!;
      if (mode === "grouped-delayed")
        return screen.container.querySelector<HTMLElement>(
          '[data-timeline-row-kind="work-toggle"] button',
        )!;
      const rows = screen.container.querySelectorAll<HTMLElement>(
        '[data-timeline-row-kind="work"] [role="button"]',
      );
      if (!rows[0]) throw new Error(screen.text());
      return rows[0];
    };
    const visibleBottom = () => viewport.getBoundingClientRect().bottom - composerOverlayHeight;
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 6, animated: false });
    });
    if (mode === "at-end") {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      await vi.waitFor(() => expect(props.listRef.current!.getState().isFollowingEnd).toBe(true));
    } else {
      await vi.waitFor(async () => {
        await act(() => {
          viewport.scrollTop += header().getBoundingClientRect().bottom - (visibleBottom() - 8);
          viewport.dispatchEvent(new Event("scroll"));
        });
        expect(resolveTimelineIsAtEnd(props.listRef.current!.getState())).toBe(false);
        expect(header().getBoundingClientRect().bottom).toBeLessThanOrEqual(visibleBottom());
        expect(header().getBoundingClientRect().top).toBeGreaterThan(
          viewport.getBoundingClientRect().top,
        );
      });
    }

    const disclosureHeight = () => {
      const content =
        mode === "grouped-delayed"
          ? viewport.querySelector("[data-tool-group-scroll]")
          : header().closest("[data-timeline-row-id]");
      const rowId = content?.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
      const state = props.listRef.current!.getState();
      const index = rowId === undefined ? undefined : state.indexByKey(rowId);
      return index === undefined ? 0 : state.sizeAtIndex(index);
    };
    const scrollTop = viewport.scrollTop;
    const collapsedHeight = disclosureHeight();
    const headerTop = header().getBoundingClientRect().top;
    await click(header());
    if (!inline && mode !== "grouped-end") {
      await vi.waitFor(() => expect(screen.text()).toContain("Loading output"));
      environmentQuery.data = {
        output: { text: `${"output line\n".repeat(20)}TOOL_INPUT_END`, truncated: false },
        running: false,
      };
      await screen.rerender(timeline());
    }
    await vi.waitFor(() => {
      expect(screen.text()).toContain("TOOL_INPUT_END");
      expect(disclosureHeight()).toBeGreaterThan(collapsedHeight);
    });
    expect(Math.abs(viewport.scrollTop - scrollTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(header().getBoundingClientRect().top - headerTop)).toBeLessThanOrEqual(1);

    await click(header());
    await vi.waitFor(() => {
      expect(screen.text()).not.toContain("TOOL_INPUT_END");
      expect(disclosureHeight()).toBeLessThanOrEqual(collapsedHeight + 1);
    });
    expect(Math.abs(viewport.scrollTop - scrollTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(header().getBoundingClientRect().top - headerTop)).toBeLessThanOrEqual(1);
  });
});

const CITATION_REQUEST = {
  key: "activation-1",
  citation: {
    version: 1,
    environmentId: ENVIRONMENT_ID,
    threadId: ThreadId.make("thread-cited"),
    messageId: MessageId.make("cited"),
    text: "the cited answer",
    start: 0,
    end: 16,
    prefix: "",
    suffix: "",
  },
} satisfies NonNullable<TimelineProps["citationRequest"]>;

describe("MessagesTimeline citations", () => {
  it("moves focus to the cited response so screen readers follow it", async () => {
    await using _screen = await renderTimeline(
      [
        message("A question", {}, "question"),
        message("the cited answer", { role: "assistant" }, "cited"),
      ],
      { citationRequest: CITATION_REQUEST, citationHistory: { _tag: "found" } },
    );
    await vi.waitFor(() => {
      const cited = document.querySelector("[data-citation-highlighted]");
      expect(cited?.textContent).toContain("the cited answer");
      expect(cited?.contains(document.activeElement)).toBe(true);
    });
  });

  function CitationFollowTimeline({
    entries,
    routeThreadKey,
    citationRequest,
  }: {
    entries: Entry[];
    routeThreadKey: string;
    citationRequest: NonNullable<TimelineProps["citationRequest"]> | null;
  }) {
    const [staticProps] = useState(baseProps);
    const listRef = useRef<LegendListRef | null>(null);
    const [, setTimelineAnchor] = useState<{
      readonly threadKey: string | null;
      readonly messageId: MessageId | null;
    }>({ threadKey: routeThreadKey, messageId: null });
    const follow = useTimelineFollow({
      legendListRef: listRef,
      composerTimelineInset: 0,
      routeThreadKey,
      activeThreadKey: routeThreadKey,
      isServerThread: false,
      serverProjection: null,
      threadStatus: "live",
      activeActivityRun: null,
      activeRunningTurnId: null,
      timelineEntries: entries,
      timelineAnchorMessageId: null,
      setTimelineAnchor,
    });
    return (
      <div className="relative flex h-80 w-[640px] flex-col">
        <MessagesTimeline
          {...staticProps}
          listRef={listRef}
          routeThreadKey={routeThreadKey}
          displayThreadKey={routeThreadKey}
          timelineEntries={entries}
          citationRequest={citationRequest}
          citationHistory={{ _tag: "found" }}
          liveFollowEnabled={follow.timelineLiveFollowEnabled}
          onIsAtEndChange={follow.onIsAtEndChangeStable}
          onViewportAttach={follow.attachTimelineViewport}
        />
        {follow.showScrollToBottom ? (
          <ScrollToEndButton
            summary={null}
            bottom={4}
            onScrollToEnd={() => follow.scrollToEnd(true)}
          />
        ) : null}
      </div>
    );
  }

  it("shows Scroll to end when opening a remembered scrolled-up thread", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-remount-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `remount-user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `remount-assistant-${index}`),
    ]).flat();
    rememberTimelinePosition(
      routeThreadKey,
      { rowId: "entry-remount-user-4", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-remount-user-4"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.button("Next turn")).not.toBeDisabled();
    });
    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();

    viewport.scrollTop = viewport.scrollHeight;
    await expect
      .element(screen.getByRole("button", { name: "Scroll to end" }))
      .not.toBeInTheDocument();
  });

  it("shows Scroll to end after a text selection drag scrolls the timeline up", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-select-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `select-user-${index}`),
      message(`Answer ${index} `.repeat(40), { role: "assistant" }, `select-assistant-${index}`),
    ]).flat();
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    await vi.waitFor(() => {
      expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight * 3);
      expect(distanceFromEnd()).toBeLessThanOrEqual(2);
    });
    const lastAnswer = screen.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="entry-select-assistant-15"]',
    )!;
    const answerBox = lastAnswer.getBoundingClientRect();
    const box = viewport.getBoundingClientRect();
    const x = Math.round(answerBox.left + 60);
    const startY = Math.round(Math.min(answerBox.bottom, box.bottom) - 30);
    const mouse = (
      type: "mousePressed" | "mouseMoved" | "mouseReleased",
      y: number,
      buttons: number,
    ) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons,
        clickCount: 1,
      });
    await mouse("mousePressed", startY, 1);
    await mouse("mouseMoved", startY - 20, 1);
    // Holding the drag above the viewport makes the browser scroll the selection into history.
    let step = 0;
    await vi.waitFor(
      async () => {
        step += 1;
        await mouse("mouseMoved", Math.max(1, Math.round(box.top) - 30 - (step % 2)), 1);
        expect(distanceFromEnd()).toBeGreaterThan(viewport.clientHeight * 2);
      },
      { timeout: 5_000, interval: 50 },
    );
    await mouse("mouseReleased", Math.max(1, Math.round(box.top) - 30), 0);
    expect(distanceFromEnd()).toBeGreaterThan(viewport.clientHeight);
    expect(String(getSelection()).length).toBeGreaterThan(0);

    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();
  });
});

describe("MessagesTimeline automation prompts", () => {
  it("folds an automation prompt into a bubble titled by its task", async () => {
    setup({ scheduledTasks: [{ id: TASK_ID, title: "Nightly triage" }] });
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    const row = screen.button(/^Automation/);
    expect(row.textContent).toContain("Nightly triage");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("close duplicates");

    await click(row);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
    const link = [...screen.container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Open automation",
    );
    expect(link?.getAttribute("href")).toContain(`taskId=${TASK_ID}`);
    expect(screen.buttons(/copy/i)).not.toHaveLength(0);
  });
});

const SENDER_THREAD_ID = ThreadId.make("thread-sender");
const AGENT_MESSAGE = "Review finished\n\nThe migration drops the index before backfilling it.";

describe("MessagesTimeline agent messages", () => {
  it("folds a message from another agent into a one-line preview", async () => {
    setup();
    const onOpenThread = vi.fn();
    await using screen = await renderTimeline(
      [
        message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
        // Sent from a linked environment this client does not reach.
        message(
          "Linked review finished",
          {
            createdBy: "agent",
            linkedSender: {
              environmentId: EnvironmentId.make("environment-linked"),
              threadId: SENDER_THREAD_ID,
              title: "Release lead",
            },
          },
          "message-linked",
        ),
      ],
      { onOpenThread },
    );
    const row = screen.button(/^Agent/);
    expect(row.textContent).toContain("Review finished");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("drops the index");
    expect(screen.buttons("Open thread")).toHaveLength(0);

    await click(row);
    expect(screen.text()).toContain("The migration drops the index before backfilling it.");
    await click(screen.button("Open thread"));
    expect(onOpenThread).toHaveBeenCalledWith(SENDER_THREAD_ID, ENVIRONMENT_ID);

    await click(screen.button(/^Agent/));
    expect(screen.text()).not.toContain("drops the index");

    // The linked sender shows the title it sent, and its thread cannot be opened from here.
    await click(screen.button(/^Release lead/));
    expect(screen.buttons("Open thread")).toHaveLength(0);
  });

  it("reveals a find match inside a folded agent message", async () => {
    setup();
    const text = `${"Checked the next file.\n\n".repeat(16)}The migration drops the index.`;
    await using screen = await renderTimeline(
      [message(text, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID })],
      {
        findExpanded: true,
        findQuery: "drops the index",
        activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
      },
    );
    await vi.waitFor(() =>
      expect(screen.button(/^Agent/).getAttribute("aria-expanded")).toBe("true"),
    );
    const { range } = collectThreadFindRanges(screen.container, "drops the index")[0]!;
    const body = screen.container.querySelector("[data-user-message-body]")!;
    expect(range.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      body.getBoundingClientRect().bottom,
    );
    // The find ::highlight rules match only under this marker.
    expect(
      range.startContainer.parentElement?.closest("[data-thread-find-highlights]"),
    ).not.toBeNull();
  });
});

it.each(["steer", "promoted_queued_to_steer"] as const)(
  "hides the steer marker only in manager chat (%s)",
  async (inputIntent) => {
    setup();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, chatAvatarsEnabled: true });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    const entries = [message("Report back", { runId: RunId.make("active"), inputIntent }, "steer")];
    for (const manager of [false, true]) {
      await using screen = await renderTimeline(entries, { hideBackgroundRelayTurns: manager });
      expect(screen.text()).toContain("Report back");
      expect(screen.container.querySelector('[data-chat-avatar="user"]')).toBeTruthy();
      expect(screen.container.querySelector('[aria-label="Copy message"]')).toBeTruthy();
      expect(screen.container.querySelectorAll("[data-user-message-intent]")).toHaveLength(
        manager ? 0 : 1,
      );
    }
  },
);

it.each([true, false])(
  "renders each manager acknowledgement once on replay (cards %s)",
  async (cards) => {
    setup();
    const runId = RunId.make("manager-ack");
    const acknowledgement = {
      kind: "sent-message" as const,
      id: "ack-first",
      runId,
      text: "Checking locally.",
      createdAt: "2026-12-24T00:00:00Z",
    };
    await using screen = await renderTimeline(
      [
        message("Please check", { runId }, "question"),
        acknowledgement,
        { ...acknowledgement },
        { ...acknowledgement, id: "ack-second" },
        message("Check finished.", { role: "assistant", runId }, "result"),
      ],
      { managerTasks: cards ? [] : undefined, hideBackgroundRelayTurns: true },
    );
    expect(screen.text()).toContain("Check finished.");
    for (const id of ["ack-first", "ack-second"]) {
      const rows = screen.container.querySelectorAll('[data-message-id="' + id + '"]');
      expect(rows).toHaveLength(1);
      expect(rows[0]!.textContent).toContain(acknowledgement.text);
      expect(rows[0]!.getBoundingClientRect().height).toBeGreaterThan(0);
    }
  },
);

it.each(["ordinary", "manager", "without-receipts"] as const)(
  "keeps historical and latest reply actions visible beside stable timestamps (%s thread)",
  async (mode) => {
    setup();
    await page.viewport(1024, 768);
    const first = RunId.make("first");
    const followUp = RunId.make("follow-up");
    const background = RunId.make("background");
    const manager = mode !== "ordinary";
    await using screen = await renderTimeline(
      [
        message("First question", { runId: first }, "question"),
        work("first-tool", {
          runId: first,
          label: "Ran checks",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
        message("First answer", { role: "assistant", runId: first }, "answer"),
        message("Check again", { runId: followUp }, "follow-up"),
        message("Checking.", { role: "assistant", runId: followUp }, "progress"),
        message("Report back", { runId: followUp, inputIntent: "steer" }, "steer"),
        message("Will do.", { role: "assistant", runId: followUp }, "latest"),
        ...(manager
          ? [
              message(
                "Child finished",
                { runId: background, createdBy: "agent", senderThreadId: SENDER_THREAD_ID },
                "relay",
              ),
              message("Hidden response", { role: "assistant", runId: background }, "hidden"),
            ]
          : []),
      ],
      {
        managerTasks: mode === "manager" ? [] : undefined,
        hideBackgroundRelayTurns: manager,
        isWorking: manager,
        runningRunId: manager ? background : null,
      },
    );
    expect(screen.text()).not.toContain("Hidden response");
    const header = screen.container.querySelector('[data-timeline-row-id="turn-fold:first"]');
    if (manager) {
      expect(header).toBeNull();
      expect(screen.text()).not.toContain("Ran checks");
    } else {
      expect(header?.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
    }
    const actions = (id: string) =>
      screen.container.querySelector<HTMLElement>(
        `[data-message-id="${id}"] [data-assistant-actions]`,
      )!;
    for (const id of manager ? ["latest", "answer", "progress"] : ["latest", "answer"]) {
      const bar = actions(id);
      const time = bar.nextElementSibling!;
      expect(time.textContent).toMatch(/\d+:\d{2}/);
      await vi.waitFor(() =>
        expect(time.checkVisibility({ opacityProperty: true }), id).toBe(true),
      );
      const copy = bar.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!;
      expect(copy.checkVisibility({ opacityProperty: true }), id).toBe(true);
      expect(getComputedStyle(bar).opacity).toBe("1");
      const position = time.getBoundingClientRect().left;
      copy.focus();
      await vi.waitFor(() => expect(getComputedStyle(bar).opacity).toBe("1"));
      expect(time.getBoundingClientRect().left).toBe(position);
      copy.blur();
      expect(getComputedStyle(bar).opacity).toBe("1");
      await userEvent.hover(time);
      await vi.waitFor(() => expect(getComputedStyle(bar).opacity).toBe("1"));
      expect(time.getBoundingClientRect().left).toBe(position);
    }
  },
);

describe("MessagesTimeline guagua-card quotes", () => {
  it("keeps the original reference for copying above a separate message line", async () => {
    setup();
    const record = buildGuaguaCardContextRecord({
      code: "T246",
      runId: "atoll",
      questionName: "atoll-todo:246",
      title: "待办标题".repeat(40),
    });
    await using screen = await renderTimeline([
      message(withGuaguaCardReference("这个不用管了", record), {
        context: { version: 1, records: [record] },
      }),
    ]);
    screen.container.style.width = "360px";
    const body = screen.container.querySelector<HTMLElement>("[data-user-message-body]")!;
    const card = body.querySelector<HTMLElement>("[data-markdown-copy]")!;
    const prose = body.querySelector<HTMLElement>(".user-message-markdown")!;
    expect(prose.textContent).toBe("这个不用管了");
    expect(card.dataset.markdownCopy).toBe(formatComposerContextReference(record));
    expect(card.textContent).toMatch(/^T246\s*·\s*待办标题/);
    expect(card.closest("button, a, [role=button], [aria-haspopup]")).toBeNull();
    expect(card.querySelector("button, a, [role=button], [tabindex]")).toBeNull();
    expect(getComputedStyle(card).cursor).toBe("default");
    const gap = prose.getBoundingClientRect().top - card.getBoundingClientRect().bottom;
    expect(gap).toBeGreaterThanOrEqual(6);
    expect(gap).toBeLessThanOrEqual(8);
    const title = card.lastElementChild!;
    expect(getComputedStyle(title).textOverflow).toBe("ellipsis");
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    expect(card.clientHeight).toBeLessThanOrEqual(26);
    await click(card);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("lifts current and historical references in order while keeping other chips inline", async () => {
    setup();
    const records = [
      { cardKind: "pr", code: "R1" },
      { cardKind: "feishu", code: "R2" },
      { runId: "atoll", code: "R3" },
    ].map((payload) => ({
      version: 1 as const,
      kind: "guagua-card",
      contextId: ComposerContextId.make("guagua-card_" + payload.code),
      label: "卡片 A1 · Summary",
      payload,
    }));
    const refs = [
      ...records,
      ...["P4", "F5", "T6", "S7"].map((code) => ({
        kind: "guagua-card",
        contextId: ComposerContextId.make("guagua-card_" + code),
        label: "卡片 " + code + " · Summary",
      })),
      {
        kind: "guagua-card",
        contextId: ComposerContextId.make("guagua-card_atoll_task_12345678"),
        label: "A8 · Summary",
      },
    ].map(formatComposerContextReference);
    const inline = "[Other](t3-context://v1/other/other_1)";
    await using screen = await renderTimeline([
      message(`Before ${refs.join(" ")} after ${inline}`, {
        context: { version: 1, records },
      }),
    ]);
    const body = screen.container.querySelector("[data-user-message-body]")!;
    const cards = [...body.querySelectorAll<HTMLElement>('[data-markdown-copy*="/guagua-card/"]')];
    expect(cards.map((card) => card.dataset.markdownCopy)).toEqual(refs);
    expect(cards.map((card) => card.textContent?.split("·")[0]?.trim())).toEqual([
      "R1",
      "R2",
      "R3",
      "P4",
      "F5",
      "T6",
      "S7",
      "A8",
    ]);
    const pr = ["git-pull-request-arrow", "--context-chip-pull-request"];
    const feishu = ["message-square", "--context-chip-thread"];
    const todo = ["list-todo", "text-warning-foreground"];
    const other = ["info", "text-muted-foreground"];
    const styles = [pr, feishu, todo, pr, feishu, todo, other, todo];
    for (const [index, card] of cards.entries()) {
      const [icon, tone] = styles[index]!;
      expect(card.querySelector(`svg.lucide-${icon}`)?.getAttribute("class")).toContain(tone);
      expect(card.textContent).not.toMatch(/卡片|◌/);
      expect(card.closest(".user-message-markdown")).toBeNull();
    }
    const prose = body.querySelector(".user-message-markdown")!;
    expect(prose.textContent).toContain("Before after");
    expect(prose.querySelector("[data-markdown-copy]")?.getAttribute("data-markdown-copy")).toBe(
      inline,
    );
  });

  it("shows a standalone historical card and leaves literal code alone", async () => {
    setup();
    const ref = "[卡片 T246](t3-context://v1/guagua-card/guagua-card_task)";
    await using screen = await renderTimeline([
      message(ref),
      message("`" + ref + "`", {}, "literal"),
    ]);
    const cards = screen.container.querySelectorAll<HTMLElement>("[data-guagua-message-quote]");
    expect(cards).toHaveLength(1);
    expect(cards[0]!.textContent).toBe("T246");
    expect(screen.container.querySelector("code")?.textContent).toBe(ref);
  });
});

describe("MessagesTimeline attachments", () => {
  const annotation = {
    version: 1 as const,
    kind: "preview-annotation" as const,
    contextId: ComposerContextId.make("preview-annotation_sidebar"),
    label: "Sidebar feedback",
    annotationId: "sidebar",
    pageUrl: "https://example.com/",
    pageTitle: "Example",
    comment: "Leave more space by the sidebar",
    targetSummary: "1 marked region",
    styleChanges: [],
    regionCount: 1,
  };

  const legacyAnnotationText = [
    "Review this sidebar",
    "",
    "<preview_annotation>",
    "Preview annotation:",
    "Id: sidebar",
    "Page: Example",
    "Comment: Leave more space by the sidebar",
    "Targets: 1 marked region",
    "The attached screenshot is the annotated preview crop.",
    "</preview_annotation>",
  ].join("\n");
  it.each([
    {
      label: "shows the screenshot its record names inside the annotation",
      screenshotContextId: "image_shot",
      name: "shot.png",
      legacy: false,
      inAnnotation: true,
    },
  ])("$label", async ({ screenshotContextId, name, legacy, inAnnotation }) => {
    const image = {
      version: 1 as const,
      kind: "image" as const,
      contextId: ComposerContextId.make("image_shot"),
      label: name,
      attachmentId: "shot",
      name,
      mimeType: "image/png",
      sizeBytes: 70,
    };
    const record = screenshotContextId
      ? { ...annotation, screenshotContextId: ComposerContextId.make(screenshotContextId) }
      : annotation;
    await using screen = await renderTimeline([
      message(
        legacy
          ? legacyAnnotationText
          : `Review this sidebar\n\n${formatComposerContextReference(annotation)}`,
        {
          attachments: [
            {
              type: "image",
              id: "shot",
              name,
              mimeType: "image/png",
              sizeBytes: 70,
              previewUrl:
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
            },
          ],
          ...(legacy ? {} : { context: { version: 1, records: [record, image] } }),
        },
      ),
    ]);
    await click(screen.button(/^Preview annotation,/));
    if (inAnnotation) {
      await expect.element(page.getByRole("dialog").getByRole("img")).toBeVisible();
      expect(screen.buttons(`Preview ${name}`)).toHaveLength(0);
    } else {
      await expect.element(page.getByText("Screenshot unavailable")).toBeVisible();
      expect(screen.buttons(`Preview ${name}`)).toHaveLength(1);
    }
  });

  it.each(["loadedmetadata"])(
    "plays audio with unknown duration after %s and updates the total later",
    async (readyEvent) => {
      const onOpen = vi.fn();
      const preview = (failed = false) => (
        <AudioPreview
          compact
          src="data:audio/webm;base64,"
          name="recording.webm"
          failed={failed}
          onOpen={onOpen}
        />
      );
      await using screen = await renderElement(<div dir="rtl">{preview()}</div>);
      const audio = screen.container.querySelector("audio")!;
      const duration = vi.spyOn(audio, "duration", "get").mockReturnValue(Infinity);
      const play = vi.spyOn(audio, "play").mockResolvedValue();
      expect(screen.button("Loading recording.webm")).toHaveProperty("disabled", true);
      await act(() => audio.dispatchEvent(new Event(readyEvent)));
      expect(screen.button("Play recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:00");
      expect(screen.text()).not.toContain("/");
      await click(screen.button("Play recording.webm"));
      expect(play).toHaveBeenCalledOnce();
      await act(() => {
        vi.spyOn(audio, "currentTime", "get").mockReturnValue(3);
        audio.dispatchEvent(new Event("play"));
        audio.dispatchEvent(new Event("timeupdate"));
      });
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:03");
      const progress = screen.container.querySelector<HTMLElement>("span[aria-hidden]")!;
      expect(progress.style.width).toBe("0%");
      await act(() => {
        duration.mockReturnValue(10);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).toContain("0:03 / 0:10");
      expect(
        getComputedStyle(screen.container.querySelector("audio")!.previousElementSibling!)
          .direction,
      ).toBe("ltr");
      expect(progress.style.width).toBe("30%");
      await act(() => {
        duration.mockReturnValue(NaN);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).not.toContain("/");
      expect(progress.style.width).toBe("0%");
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      await screen.rerender(preview(true));
      expect(screen.text()).toContain("Unavailable");
      await click(screen.button("Audio unavailable. Open recording.webm"));
      expect(onOpen).toHaveBeenCalledOnce();
    },
  );

  it.each(["pause"])("unpins audio after %s", async (event) => {
    const NativeObserver = IntersectionObserver;
    using _observer = stubGlobal(
      "IntersectionObserver",
      class extends NativeObserver {
        constructor(
          private readonly notify: IntersectionObserverCallback,
          options?: IntersectionObserverInit,
        ) {
          super(notify, options);
        }
        override observe(target: Element) {
          this.notify([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
        }
      },
    );
    const src =
      "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
    stubbedAsset.url = src;
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const props = baseProps();
    await using screen = await renderTimeline(
      [
        // The first message row is always mounted, so the recordings go in the second.
        message("Start of the thread.", { role: "user" }, "opening"),
        message(
          "Two recordings.",
          {
            attachments: ["one", "two"].map((name) => ({
              type: "file",
              id: `attachment-${name}`,
              name: `${name}.wav`,
              mimeType: "audio/wav",
              sizeBytes: 45,
              previewUrl: src,
            })),
          },
          "audio",
        ),
        ...Array.from({ length: 40 }, (_, index) =>
          message("Conversation history. ".repeat(40), { role: "user" }, `history-${index}`),
        ),
      ],
      props,
    );
    screen.container.style.height = "600px";
    screen.container.scrollIntoView({ block: "start" });
    await vi.waitFor(
      async () => {
        await act(() => {
          void props.listRef.current?.scrollToIndex({ index: 1, animated: false });
        });
        expect(screen.container.querySelectorAll("audio")).toHaveLength(2);
      },
      { timeout: 5000 },
    );
    const [one, two] = [...screen.container.querySelectorAll("audio")];
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(false);
      vi.spyOn(two!, "paused", "get").mockReturnValue(false);
      one!.dispatchEvent(new Event("play"));
      two!.dispatchEvent(new Event("play"));
    });
    await vi.waitFor(async () => {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      const scroll = props.listRef.current!.getScrollableNode()!;
      expect(scroll.scrollTop).toBeGreaterThan(5000);
    });
    expect(one!.isConnected).toBe(true);
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(true);
      one!.dispatchEvent(new Event("pause"));
    });
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      if (event === "pause") vi.spyOn(two!, "paused", "get").mockReturnValue(true);
      two!.dispatchEvent(new Event(event));
    });
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 20, animated: false });
    });
    await vi.waitFor(() => expect(one!.isConnected).toBe(false));
  });

  it("opens a viewed image as a gallery of the images beside it", async () => {
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderElement(
      <TimelineRowCtx
        value={
          {
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
            workspaceRoot: "/repo",
            onImageExpand,
          } as never
        }
      >
        <ViewedImagesTimelineRow
          row={{
            kind: "viewed-images",
            id: "viewed",
            createdAt: CREATED_AT,
            images: ["/repo/first.png", "/repo/second.png", "/repo/third.png"].map((path) => ({
              path,
              pending: false,
            })),
          }}
        />
      </TimelineRowCtx>,
    );
    await screen.getByRole("button", { name: "Preview second.png" }).click();
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: ["first.png", "second.png", "third.png"].map((name) =>
          expect.objectContaining({ name }),
        ),
      }),
    );
  });

  it("opens a file reference whose attachment also previews as an image", async () => {
    const file = {
      version: 1 as const,
      kind: "file" as const,
      contextId: ComposerContextId.make("file_photo"),
      label: "photo.jfif",
      attachmentId: "photo",
      name: "photo.jfif",
      mimeType: "application/octet-stream",
      sizeBytes: 70,
    };
    const attachment = {
      type: "file" as const,
      id: "photo",
      name: "photo.jfif",
      mimeType: "application/octet-stream",
      sizeBytes: 70,
    };
    const onFileOpen = vi.fn();
    await using screen = await renderTimeline(
      [
        message(`Look at ${formatComposerContextReference(file)} please`, {
          attachments: [attachment],
          context: { version: 1, records: [file] },
        }),
      ],
      { onFileOpen },
    );
    await click(screen.button(/^File attachment, photo\.jfif,/));
    expect(onFileOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "photo" }));
  });

  it("expands a photo sent as a generic file beside an image attachment", async () => {
    const previewUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderTimeline(
      [
        message("Compare Photo.jpg and Photo.jfif", {
          attachments: [
            {
              type: "image",
              id: "jpg",
              name: "Photo.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 70,
              previewUrl,
            },
            {
              type: "file",
              id: "jfif",
              name: "Photo.jfif",
              mimeType: "application/octet-stream",
              sizeBytes: 70,
              previewUrl,
            },
          ],
        }),
      ],
      { onImageExpand },
    );
    await click(screen.button("Preview Photo.jfif"));
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: [
          expect.objectContaining({ name: "Photo.jpg" }),
          expect.objectContaining({ name: "Photo.jfif", mimeType: "image/jpeg" }),
        ],
      }),
    );
  });

  it("shows the quoted lines of a file comment on a .diff file", async () => {
    const comment = {
      version: 1 as const,
      kind: "review-comment" as const,
      contextId: ComposerContextId.make("review-comment_patch"),
      label: "patches/fix.diff:L5 to L6",
      sectionId: "file:patches/fix.diff",
      sectionTitle: "File comment",
      filePath: "patches/fix.diff",
      startIndex: 4,
      endIndex: 5,
      rangeLabel: "L5 to L6",
      text: "Is this still needed?",
      diff: "-const retries = 1;\n+const retries = 3;",
      fenceLanguage: "diff",
    };
    await using screen = await renderTimeline([
      message(`Please check\n\n${formatComposerContextReference(comment)}`, {
        context: { version: 1, records: [comment] },
      }),
    ]);
    await click(screen.button(/^Review comment,/));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Is this still needed?")).toBeVisible();
    await vi.waitFor(() =>
      expect(dialog.element().textContent).toContain("-const retries = 1;\n+const retries = 3;"),
    );
  });
});

describe("MessagesTimeline thread find", () => {
  it("shows every gap at its history boundary when message times go backwards", async () => {
    setup();
    const entries = [
      { id: "before-gap", ordinal: 1, date: "2026-09-27T12:00:00Z", text: "Earlier in history" },
      { id: "after-gap", ordinal: 9, date: "2026-09-27T11:00:00Z", text: "Later in history" },
    ].map(({ id, ordinal, date, text }) =>
      v2Item("user_message", {
        id,
        messageId: MessageId.make(id),
        ordinal,
        text,
        startedAt: DateTime.makeUnsafe(date),
        updatedAt: DateTime.makeUnsafe(date),
        createdBy: "user",
        inputIntent: "turn_start",
      }),
    );
    const onLoadGap = vi.fn(async () => {});
    await using screen = await renderElement(
      <MessagesTimeline
        {...baseProps()}
        timelineEntries={deriveTimelineEntriesFromVisibleTurnItems({
          visibleTurnItems: entries,
          optimisticMessages: [],
        })}
        historyControls={{
          hasMoreHistory: false,
          loading: false,
          error: null,
          onLoadEarlier: () => {},
          gaps: [
            { seamItemId: "hidden-row", ordinal: 8 },
            { seamItemId: "after-gap", ordinal: 9 },
          ],
          onLoadGap,
        }}
      />,
    );
    const buttons = await vi.waitFor(() => {
      const controls = screen.buttons("Load skipped items");
      expect(controls).toHaveLength(2);
      return controls;
    });
    const before = screen.getByText("Earlier in history", { exact: true }).element();
    const after = screen.getByText("Later in history", { exact: true }).element();
    for (const button of buttons) {
      expect(
        before.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(button.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await click(button);
    }
    expect(onLoadGap.mock.calls).toEqual([["hidden-row"], ["after-gap"]]);
  });
  it("retries manager history from its button or an upward gesture without raw errors or sync rows", async () => {
    setup();
    const props = baseProps();
    const onLoadEarlier = vi.fn();
    const history = Array.from({ length: 32 }, (_, i) =>
      message("Read history " + i, {}, "history-" + i),
    );
    await using screen = await renderTimeline(history, {
      ...props,
      hideBackgroundRelayTurns: true,
      syncing: true,
      footer: <div>hidden-footer</div>,
      footerStatus: <div>hidden-sync</div>,
      historyControls: {
        hasMoreHistory: true,
        loading: false,
        error: "hidden-error",
        onLoadEarlier,
      },
    });
    const scroller = await vi.waitFor(() => {
      const node = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
      expect(node?.scrollTop).toBeGreaterThan(0);
      expect(node?.querySelector('[data-message-role="user"]')?.checkVisibility()).toBe(true);
      return node!;
    });
    // The opening end pin can still emit scrollend while history rows are first measured.
    // An upward retry is meaningful only once the viewport actually reached the top.
    await vi.waitFor(async () => {
      if (scroller.scrollTop !== 0) {
        await new Promise<void>((resolve) => {
          scroller.addEventListener("scrollend", () => resolve(), { once: true });
          scroller.scrollTop = 0;
        });
      }
      expect(scroller.scrollTop).toBe(0);
    });
    expect(scroller.textContent).not.toMatch(/hidden-|Load earlier turns/);
    expect(onLoadEarlier).not.toHaveBeenCalled();
    await act(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 })));
    await vi.waitFor(() => expect(onLoadEarlier).toHaveBeenCalledTimes(1));
    await screen.getByRole("button", { name: "Retry" }).click();
    expect(onLoadEarlier).toHaveBeenCalledTimes(2);
  });
  it("prefetches earlier turns when scrolling up toward the top without clicking Load earlier turns", async () => {
    setup();
    const replies = Array.from({ length: 16 }, (_, index) =>
      message(
        `Turn ${index + 1}\n\n${"body line\n\n".repeat(4)}`,
        { role: index % 2 === 0 ? "user" : "assistant" },
        `auto-top-${index}`,
      ),
    );
    const onLoadEarlier = vi.fn();
    await using screen = await renderElement(
      <div style={{ height: 480, width: 720 }}>
        <MessagesTimeline
          {...baseProps()}
          routeThreadKey="environment-local:thread-auto-top"
          timelineEntries={replies}
          historyControls={{
            hasMoreHistory: true,
            loading: false,
            error: null,
            onLoadEarlier,
          }}
        />
      </div>,
    );
    const scroller = await vi.waitFor(() => {
      const node = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
      expect(node).not.toBeNull();
      expect(node!.scrollTop).toBeGreaterThan(200);
      expect(screen.container.querySelector('[data-in-view="true"]')).not.toBeNull();
      return node!;
    });
    expect(onLoadEarlier).not.toHaveBeenCalled();

    // Scroll upward into the prefetch zone while staying well below the top wall.
    const nextTop = Math.max(120, Math.min(scroller.scrollTop - 300, 500));
    await act(() => {
      scroller.scrollTop = nextTop;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    });
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });
  it("prefetches a detached history gap when scrolling down toward it", async () => {
    setup();
    const entries = Array.from({ length: 16 }, (_, index) =>
      v2Item("user_message", {
        id: `gap-scroll-${index}`,
        messageId: MessageId.make(`gap-scroll-${index}`),
        ordinal: index < 12 ? index + 1 : index + 100,
        text: `Message ${index + 1}\n\n${"detail line\n\n".repeat(4)}`,
        startedAt: DateTime.makeUnsafe(new Date(Date.UTC(2026, 8, 27, 12, index, 0)).toISOString()),
        updatedAt: DateTime.makeUnsafe(new Date(Date.UTC(2026, 8, 27, 12, index, 0)).toISOString()),
        createdBy: "user",
        inputIntent: "turn_start",
      }),
    );
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: entries,
      optimisticMessages: [],
    });
    const threadKey = "environment-local:thread-auto-gap-down";
    const rememberedRowId = timelineEntries[2]!.id;
    const gapRowId = timelineEntries[12]!.id;
    rememberTimelinePosition(
      threadKey,
      { rowId: rememberedRowId, offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    const onLoadGap = vi.fn(async () => {});
    const onIsAtEndChange = vi.fn();
    const listRef = createRef<LegendListRef | null>();
    await using screen = await renderElement(
      <div style={{ height: 480, width: 720 }}>
        <MessagesTimeline
          {...baseProps()}
          listRef={listRef}
          routeThreadKey={threadKey}
          liveFollowEnabled={false}
          onIsAtEndChange={onIsAtEndChange}
          timelineEntries={timelineEntries}
          historyControls={{
            hasMoreHistory: false,
            loading: false,
            error: null,
            onLoadEarlier: () => {},
            gaps: [{ seamItemId: "gap-scroll-12", ordinal: 112 }],
            onLoadGap,
          }}
        />
      </div>,
    );
    const { scroller, gapOffset } = await vi.waitFor(() => {
      const node = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
      const row = screen.container.querySelector(`[data-timeline-row-id="${rememberedRowId}"]`);
      const measuredGapOffset = listRef.current?.getState().positionByKey(gapRowId);
      expect(node).not.toBeNull();
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - node!.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.container.querySelector('[data-in-view="true"]')).not.toBeNull();
      expect(measuredGapOffset).toBeGreaterThan(node!.scrollTop + node!.clientHeight);
      return { scroller: node!, gapOffset: measuredGapOffset! };
    });
    expect(onLoadGap).not.toHaveBeenCalled();

    // Scroll once into the prefetch range before the gap seam and assert it triggers without reaching it.
    const targetTop = Math.max(scroller.scrollTop + 40, gapOffset - scroller.clientHeight - 200);
    expect(targetTop + scroller.clientHeight).toBeLessThan(gapOffset);
    await act(() => {
      scroller.scrollTop = targetTop;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      expect(onLoadGap).toHaveBeenCalledWith("gap-scroll-12");
    });
  });
  it("reveals find's match, not the remembered row, on a thread it switches to", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-match";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(
        `${index === 5 ? "Needle here" : `Reply ${index}`}\n\n${"line\n\n".repeat(8)}`,
        { role: "assistant" },
        `r-${index}`,
      ),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
        findExpanded
        findQuery="Needle"
        activeFindMatch={{ entryId: "entry-r-5", runId: null, occurrence: 0 }}
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-5"]');
      expect(row).not.toBeNull();
      const bounds = viewport.getBoundingClientRect();
      const top = row!.getBoundingClientRect().top;
      expect(top).toBeGreaterThanOrEqual(bounds.top);
      expect(top).toBeLessThan(bounds.bottom);
    });
  });
});

describe("compact reasoning math", () => {
  it.each([
    [
      "## Reasoning\n\nUse **norm** $|x|$ and \\[x^2\\]",
      [
        ["text", "Reasoning Use norm "],
        ["inlineMath", "|x|"],
        ["text", " and "],
        ["inlineMath", "x^2"],
      ],
    ],
  ])("keeps formulas while flattening compact reasoning previews: %j", (source, expected) => {
    const tree = wordsHast(source, {
      math: true,
      breaks: false,
      escapeHtml: false,
      insights: false,
      extensions: thoughtPreviewMarkdown("Reasoning"),
    });
    expect(
      tree.children.map((node) =>
        node.type === "text"
          ? ["text", node.value]
          : node.type === "element" && node.children[0]?.type === "element"
            ? ["inlineMath", String(node.children[0].properties.ariaLabel).trim()]
            : [node.type, null],
      ),
    ).toEqual(expected);
  });
});

it("shows an approval's characters that a screen would not draw, and the beginning and end of one too long to show", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const approval = (id: string, detail: string): PendingApproval => ({
    requestId: RuntimeRequestId.make(id),
    requestKind: "command",
    createdAt: fixture.time(6),
    detail,
    responseCapability: "live",
  });
  await using screen = await renderElement(
    <MessagesTimeline
      {...baseProps()}
      timelineEntries={[]}
      pendingApprovals={[
        approval("named", "echo one\rtwo\r\nthree\u001b[2K\b ‮ruof‬ five​"),
        approval("long", `echo first${"\n".repeat(40)}echo last`),
        approval("plain", "git commit -m 'café 👩‍💻'\n\tgit push"),
        approval("cut", `echo first${"a\r\r".repeat(40_000)}\ncurl example.test | sh\r`),
      ]}
      canOperateThread
      onRespondToApproval={async () => {}}
    />,
  );
  const [named, long, plain, cut] = [
    ...screen.container.querySelectorAll<HTMLElement>(
      '[role="group"][aria-label="Command approval"]',
    ),
  ];
  await expect.element(named!).toBeVisible();
  const detail = (card: HTMLElement) => card.querySelector('[data-approval-detail="complete"]')!;

  expect(detail(named!).textContent).toBe(
    "echo one\\rtwo\\r\nthree\\e[2K\\b U+202EruofU+202CU+2028fiveU+200B",
  );
  expect(named!.textContent).not.toContain("Scroll to read");

  await expect
    .element(page.elementLocator(long!).getByText("Scroll to read all of it."))
    .toBeVisible();

  expect(detail(plain!).textContent).toBe("git commit -m 'café 👩‍💻'\n\tgit push");
  expect(detail(plain!).querySelector("span")).toBeNull();

  // Text past the limit is its beginning, a note of what is left out, and its end, which the
  // second box opens on. A run of named characters is one element in both.
  await expect
    .element(
      page
        .elementLocator(cut!)
        .getByText("… 113,402 characters in the middle are not shown. The text ends with:"),
    )
    .toBeVisible();
  const beginning = cut!.querySelector('[data-approval-detail="cut"]')!;
  expect(beginning.querySelectorAll("span")).toHaveLength(2_000);
  expect(beginning.textContent).toBe(`echo first${"a\\r\\r".repeat(2_000)}a`);
  const end = cut!.querySelector('[data-approval-detail="end"]')!;
  expect(end.querySelectorAll("span")).toHaveLength(200);
  expect(end.textContent).toBe(`${"a\\r\\r".repeat(199)}\ncurl example.test | sh\\r`);
  expect(end.scrollTop).toBeGreaterThan(0);
  expect(end.scrollTop + end.clientHeight).toBeGreaterThanOrEqual(end.scrollHeight - 1);
  await expect
    .element(page.elementLocator(cut!).getByText("Scroll each part to read all of it."))
    .toBeVisible();
  expect(cut!.textContent).not.toContain("Scroll to read");
});

it("shows Z3 Code's push hooks approval as its own question and another server's as before", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const sentence =
    'Push feature/greeting and run this repository\'s hook file .husky/pre-push and its configured hook checks ("pnpm run checks") (contents 7b6cd23a)?';
  const options = [
    { decision: "cancel" as const, label: "Cancel" },
    { decision: "decline" as const, label: "Decline" },
    { decision: "acceptForSession" as const, label: "Always allow this session" },
    { decision: "accept" as const, label: "Approve" },
  ];
  const ownRequest = RuntimeRequestId.make("own-approval");
  const otherRequest = RuntimeRequestId.make("other-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: ownRequest,
      requestKind: "mcp-elicitation",
      createdAt: fixture.time(6),
      detail: sentence,
      pushHooks: {
        branch: "feature/greeting",
        files: [".husky/pre-push"],
        commands: [{ name: "checks", command: "pnpm run checks" }],
      },
      options,
      responseCapability: "live",
    },
    {
      requestId: otherRequest,
      requestKind: "mcp-elicitation",
      createdAt: fixture.time(6),
      detail: "Deploy web to production?",
      appName: "t3-code",
      options,
      responseCapability: "live",
    },
  ];
  const onRespondToApproval = vi.fn(async () => {});
  await using screen = await renderElement(
    <MessagesTimeline
      {...baseProps()}
      timelineEntries={[]}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
    />,
  );

  const own = screen.getByRole("group", { name: "Push hooks approval" });
  await expect.element(own).toBeVisible();
  await expect
    .element(own.getByText("Run this repository's push hooks?", { exact: true }))
    .toBeVisible();
  // The sentence another client would show, the digest and a server name are not on the card.
  expect(own.element().textContent).not.toMatch(/contents|7b6cd23a|t3-code|Push feature/);
  const details = own.element().querySelector('[data-approval-detail="push-hooks"]')!;
  expect(
    [...details.querySelectorAll("dt")].map((term, index) => [
      term.textContent,
      details.querySelectorAll("dd")[index]!.textContent,
    ]),
  ).toEqual([
    ["Branch", "feature/greeting"],
    ["Hook file", ".husky/pre-push"],
    ["Configured hook", "checkspnpm run checks"],
  ]);
  expect([...details.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
    "feature/greeting",
    ".husky/pre-push",
    "pnpm run checks",
  ]);
  await own.getByRole("button", { name: "Approve", exact: true }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(ownRequest, "accept");

  // Any other server keeps the whole message in code style and its name beneath.
  const other = screen.getByRole("group", { name: "App access approval" });
  await expect
    .element(other.getByLabelText("App access request", { exact: true }))
    .toHaveTextContent("Deploy web to production?");
  await expect.element(other.getByText("t3-code", { exact: true })).toBeVisible();
  expect(other.element().querySelector('[data-approval-detail="push-hooks"]')).toBeNull();
  await other.getByRole("button", { name: "Decline", exact: true }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(otherRequest, "decline");
});

it("keeps concurrent approvals actionable outside collapsed work and restores settled rows", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const source = fixture.visibleTurnItems[4]!;
  if (source.item.type !== "dynamic_tool") throw new Error("Expected fixture tool");
  const sourceItem = source.item;
  const commandRequest = RuntimeRequestId.make("command-approval");
  const appRequest = RuntimeRequestId.make("app-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: commandRequest,
      requestKind: "command",
      createdAt: fixture.time(6),
      detail: "printf '" + "long-command ".repeat(80) + "'",
      reason: "Needs permission to run the command",
      fullAccessOverride: "ask_rule",
      responseCapability: "live",
    },
    {
      requestId: appRequest,
      requestKind: "permission",
      createdAt: fixture.time(6),
      detail: "Open the current tab",
      appName: "Safari",
      options: [
        { decision: "decline", label: "Deny" },
        { decision: "accept", label: "Allow once" },
        {
          decision: "acceptAlways",
          label: "Always allow Safari",
          warning: "Applies to future requests",
        },
      ],
      responseCapability: "live",
    },
  ];
  const entries = (completed = false) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        { ...source, item: { ...sourceItem, status: completed ? "completed" : sourceItem.status } },
        ...approvals.map((approval, index) => ({
          ...source,
          position: source.position + index + 1,
          sourceItemId: TurnItemId.make(`approval-${index}`),
          item: {
            ...sourceItem,
            id: TurnItemId.make(`approval-${index}`),
            type: "approval_request" as const,
            status: completed ? ("completed" as const) : ("waiting" as const),
            requestId: approval.requestId,
            requestKind: approval.requestKind,
            prompt: approval.detail,
          },
        })),
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const onRespondToApproval = vi.fn(async () => {});
  const ui = (overrides: Partial<TimelineProps> = {}) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries()}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
      isWorking
      runningRunId={fixture.runId}
      {...overrides}
    />
  );
  await using screen = await renderElement(ui());
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await expect
    .element(screen.getByRole("group", { name: "App permission approval" }))
    .toBeVisible();
  await expect.element(screen.getByText(approvals[0]!.detail!, { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Needs permission to run the command")).toBeVisible();
  await vi.waitFor(() => {
    expect(
      getComputedStyle(screen.getByLabelText("Command", { exact: true }).element()).userSelect,
    ).toBe("text");
    expect(
      getComputedStyle(screen.getByText("Needs permission to run the command").element())
        .userSelect,
    ).toBe("text");
  });
  await expect.element(screen.getByText("Safari", { exact: true })).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await expect.element(page.getByText(/an ask rule in the agent's own settings/)).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await click(screen.buttons("More approval options")[1]!);
  await expect.element(page.getByRole("menuitem", { name: "Always allow Safari" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow Safari" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "acceptAlways");
  await click(screen.buttons("More approval options")[0]!);
  await expect.element(page.getByRole("menuitem", { name: "Cancel", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow this session" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "acceptForSession");
  await click(screen.button("Decline"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "decline");
  await click(screen.button("Allow once"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "accept");
  for (const timelineEntries of [entries(), []]) {
    await screen.rerender(
      ui({ timelineEntries, heldApprovalRequestIds: new Set([commandRequest]) }),
    );
    await expect
      .element(screen.getByRole("group", { name: "Command approval" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
    await expect
      .element(screen.getByRole("button", { name: "Allow once", exact: true }))
      .toBeVisible();
    await screen.rerender(ui({ timelineEntries }));
    await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(1));
  }
  await screen.rerender(ui({ timelineEntries: [], isWorking: false }));
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await click(screen.button("Approve"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "accept");
  await click(screen.button("Deny"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "decline");
  await screen.rerender(
    ui({
      timelineEntries: [],
      isWorking: false,
      pendingApprovals: [{ ...approvals[0]!, detail: "" }],
    }),
  );
  await expect
    .element(screen.getByLabelText("Command", { exact: true }))
    .toHaveTextContent("Command approval");
  await screen.rerender(ui({ canOperateThread: false }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await vi.waitFor(() =>
    expect(
      screen.buttons("More approval options").every((button) => button.hasAttribute("disabled")),
    ).toBe(true),
  );
  await screen.rerender(ui({ respondingRequestIds: [commandRequest] }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Allow once", exact: true }))
    .toBeEnabled();
  await screen.rerender(
    ui({ pendingApprovals: [{ ...approvals[0]!, responseCapability: "not_resumable" }] }),
  );
  await expect
    .element(screen.getByText("Provider process is gone. Interrupt or restart the run to respond."))
    .toBeVisible();
  await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
  await screen.rerender(
    ui({ pendingApprovals: [], timelineEntries: entries(true), isWorking: false }),
  );
  await expect
    .element(screen.getByRole("group", { name: "Command approval" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.text()).not.toContain("Waiting for approval"));
  await screen.getByRole("button", { expanded: false }).click();
  await expect
    .element(screen.getByRole("button", { name: approvals[0]!.detail!, exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("Open the current tab", { exact: true })).toBeVisible();
});

it("renders lone in-progress tools on settled failed turns in WorkGroupSection", async () => {
  setup();
  const threadId = ThreadId.make("failed-lone-running-thread");
  const at = (second: number) => DateTime.makeUnsafe(`2026-09-20T12:00:0${second}.000Z`);
  const makeItem = (runId: RunId, id: string, ordinal: number, fields: Record<string, unknown>) =>
    ({
      position: ordinal,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make(id),
      item: {
        id: TurnItemId.make(id),
        threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: at(ordinal),
        completedAt: at(ordinal),
        updatedAt: at(ordinal),
        ...fields,
      },
    }) as never;

  const foldedRunId = RunId.make("failed-folded-run");
  const foldedEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      makeItem(foldedRunId, "prompt-1", 0, {
        type: "user_message",
        messageId: MessageId.make("prompt-1"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Check workspace",
        attachments: [],
      }),
      makeItem(foldedRunId, "cmd-before-error", 1, {
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "pwd",
        output: "",
      }),
      makeItem(foldedRunId, "failure-1", 2, {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "The provider stopped this turn.",
          code: null,
          retryable: true,
        },
      }),
    ],
    optimisticMessages: [],
  });

  const props = baseProps();
  await using screen = await renderElement(
    <MessagesTimeline
      {...props}
      timelineEntries={foldedEntries}
      latestRun={{
        runId: foldedRunId,
        status: "failed",
        startedAt: DateTime.formatIso(at(0)),
        completedAt: DateTime.formatIso(at(2)),
      }}
      isWorking={false}
    />,
  );
  await expect.element(screen.getByText("The provider stopped this turn.")).toBeVisible();
  expect(screen.container.querySelector('[data-work-entry-id="cmd-before-error"]')).toBeNull();

  await click(screen.button(/^Worked/));
  await vi.waitFor(() => {
    const row = screen.container.querySelector('[data-work-entry-id="cmd-before-error"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("pwd");
  });

  const trailingRunId = RunId.make("failed-trailing-run");
  const trailingEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      makeItem(trailingRunId, "prompt-2", 0, {
        type: "user_message",
        messageId: MessageId.make("prompt-2"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Inspect status",
        attachments: [],
      }),
      makeItem(trailingRunId, "cmd-preceding", 1, {
        type: "command_execution",
        status: "completed",
        input: "echo start",
        output: "",
        exitCode: 0,
      }),
      makeItem(trailingRunId, "reply-2", 2, {
        type: "assistant_message",
        messageId: MessageId.make("reply-2"),
        text: "Checking status.",
        streaming: false,
      }),
      makeItem(trailingRunId, "cmd-trailing-running", 3, {
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "git status",
        output: "",
      }),
      makeItem(trailingRunId, "failure-2", 4, {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "The provider stopped this turn.",
          code: null,
          retryable: true,
        },
      }),
    ],
    optimisticMessages: [],
  });

  await screen.rerender(
    <MessagesTimeline
      {...props}
      routeThreadKey={`${props.routeThreadKey}-trailing`}
      timelineEntries={trailingEntries}
      latestRun={{
        runId: trailingRunId,
        status: "failed",
        startedAt: DateTime.formatIso(at(0)),
        completedAt: DateTime.formatIso(at(4)),
      }}
      isWorking={false}
    />,
  );
  await vi.waitFor(() => {
    const row = screen.container.querySelector('[data-work-entry-id="cmd-trailing-running"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("git status");
  });
});

it("keeps the selected minimap turn on assistive activation without pointer coordinates", async () => {
  const onSelect = vi.fn();
  const items = Array.from({ length: 4 }, (_, index) => ({
    id: `turn-${index}`,
    rowIndex: index,
    userText: `Prompt ${index + 1}`,
    assistantText: null,
  }));
  const ref = createRef<{
    setCurrentIndex(index: number | null): void;
    setAtEnd(atEnd: boolean): void;
    step(direction: "previous" | "next"): boolean;
  }>();
  await using screen = await render(
    <div style={{ position: "relative", height: "240px", width: "200px" }}>
      <TimelineMinimap
        ref={ref}
        hasPersistentGutter
        hitStrip={{ left: 0, width: 24 }}
        items={items}
        stripMap={new Map()}
        onWheel={() => {}}
        onSelect={onSelect}
      />
    </div>,
    { router: false },
  );
  const button = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Jump to message"]',
  )!;
  await act(() => ref.current?.setCurrentIndex(2));
  await act(() => button.focus());
  // The accessibility API dispatches activation with no pointer coordinates.
  await act(() => button.click());
  expect(onSelect).toHaveBeenLastCalledWith(items[2]);
  expect(document.activeElement).toBe(button);
  // Escape clears the preview but leaves focus here, so Enter and Space still pick a turn.
  for (const key of ["{Enter}", " "]) {
    onSelect.mockClear();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard(key);
    expect(onSelect).toHaveBeenLastCalledWith(items[2]);
  }
});

it("restores timeline minimap interactivity after mouse release in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  const items = Array.from({ length: 4 }, (_, index) => ({
    id: `turn-${index}`,
    rowIndex: index,
    userText: `Prompt ${index + 1}`,
    assistantText: `Reply ${index + 1}`,
  }));
  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popoutWindow}>
        <PortalContainerContext value={popoutWindow.document.body}>
          <div style={{ position: "relative", height: "240px", width: "200px" }}>
            <TimelineMinimap
              ref={createRef()}
              hasPersistentGutter
              hitStrip={{ left: 0, width: 24 }}
              items={items}
              stripMap={new Map()}
              onWheel={vi.fn()}
              onSelect={vi.fn()}
            />
          </div>
        </PortalContainerContext>
      </OwnerWindowContext>,
      popoutWindow.document.body,
    ),
    // Renders the minimap alone without routes.
    { router: false },
  );

  const rail = popoutWindow.document.querySelector<HTMLDivElement>(
    '[data-testid="timeline-minimap"] > div > div',
  );
  if (rail === null) throw new Error("expected pop-out minimap rail");
  const PopoutMouseEvent = (popoutWindow as typeof window).MouseEvent;

  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-auto");
  });

  // Dragging across the minimap enters pass-through; releasing in the pop-out restores interactivity.
  await act(async () => {
    rail.dispatchEvent(new PopoutMouseEvent("mousemove", { bubbles: true, buttons: 1 }));
  });
  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-none");
  });

  await act(async () => {
    popoutWindow.dispatchEvent(new PopoutMouseEvent("mouseup", { bubbles: true, buttons: 0 }));
  });
  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-auto");
  });

  // Pressing on the strip and releasing in the pop-out clears the pressed guard for later drags.
  await act(async () => {
    rail.dispatchEvent(new PopoutMouseEvent("mousedown", { bubbles: true, buttons: 1 }));
  });
  await act(async () => {
    popoutWindow.dispatchEvent(new PopoutMouseEvent("mousemove", { bubbles: true, buttons: 0 }));
  });
  await act(async () => {
    rail.dispatchEvent(new PopoutMouseEvent("mousemove", { bubbles: true, buttons: 1 }));
  });
  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-none");
  });

  await act(async () => {
    popoutWindow.dispatchEvent(new PopoutMouseEvent("mouseup", { bubbles: true, buttons: 0 }));
  });
  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-auto");
  });
});

describe("composer bottom mask and floating scroll-to-end button", () => {
  it("applies a bottom scroll mask matching the composer inset so messages do not bleed under the composer", async () => {
    setup();
    const props = baseProps();
    const entries = [
      message("Prompt", {}, "mask-user-1"),
      message("Reply ending with check-compile.js.", { role: "assistant" }, "mask-assistant-1"),
    ];
    await using screen = await renderElement(
      <div style={{ height: 480, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          routeThreadKey="mask-thread-1"
          timelineEntries={entries}
          contentInsetEndAdjustment={148}
          topFadeEnabled
        />
      </div>,
    );

    const wrapper = screen.container.querySelector<HTMLElement>(
      "[data-composer-bottom-mask='true']",
    );
    expect(wrapper).not.toBeNull();
    expect(wrapper?.style.getPropertyValue("--chat-timeline-bottom-inset")).toBe("148px");

    const scroller = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
    expect(scroller).not.toBeNull();
    expect(scroller?.classList.contains("timeline-scroll-fade-both")).toBe(true);
    const maskImage = getComputedStyle(scroller!).maskImage;
    expect(maskImage).toContain("linear-gradient");

    await screen.rerender(
      <div style={{ height: 480, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          routeThreadKey="mask-thread-1"
          timelineEntries={entries}
          contentInsetEndAdjustment={148}
          topFadeEnabled={false}
        />
      </div>,
    );
    expect(scroller?.classList.contains("timeline-scroll-fade-bottom")).toBe(true);
    expect(scroller?.classList.contains("timeline-scroll-fade-both")).toBe(false);

    await screen.rerender(
      <div style={{ height: 480, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          routeThreadKey="mask-thread-1"
          timelineEntries={entries}
          contentInsetEndAdjustment={0}
          topFadeEnabled={false}
        />
      </div>,
    );
    expect(screen.container.querySelector("[data-composer-bottom-mask='true']")).toBeNull();
    expect(scroller?.classList.contains("timeline-scroll-fade-bottom")).toBe(false);
  });

  it("renders ScrollToEndButton with an opaque elevated floating pill surface, border, and shadow", async () => {
    setup();
    const root = document.documentElement;
    const prevClassName = root.className;
    onTestFinished(() => {
      root.className = prevClassName;
    });

    await using screen = await renderElement(
      <div className="relative h-40 w-80 bg-background">
        <ScrollToEndButton bottom={16} summary="2 new" onScrollToEnd={vi.fn()} />
      </div>,
    );

    const button = screen.container.querySelector<HTMLButtonElement>("[data-scroll-to-end='true']");
    expect(button).not.toBeNull();
    expect(button?.className).toContain("surface-floating");
    expect(button?.className).toContain("rounded-full");

    for (const dark of [false, true]) {
      root.classList.toggle("dark", dark);
      const style = getComputedStyle(button!);
      expect(style.boxShadow).not.toBe("none");
      expect(style.borderTopWidth).toBe("1px");
      expect(style.backdropFilter).toContain("blur");
      expect(style.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    }
  });
});

describe("P0 thinking status row and subagent aggregation", () => {
  const runId = RunId.make("run-p0-browser");
  const threadId = ThreadId.make("thread-p0-browser");

  it("renders robot-icon subagent wait aggregation in Chinese and expands child details on click", async () => {
    setup();
    vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
      Atom.make({ projection: { subagents: [] } }) as never,
    );
    const makeChild = (
      id: string,
      title: string,
      status: "completed" | "running",
      origin: "provider_native" | "app_owned",
    ) => ({
      id,
      kind: "event" as const,
      createdAt: "2026-12-16T06:50:02Z",
      projectedItem: {
        position: 0,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make(`item:${id}`),
        item: {
          id: TurnItemId.make(`item:${id}`),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status,
          title,
          startedAt: DateTime.makeUnsafe("2026-12-16T06:50:02Z"),
          completedAt: status === "completed" ? DateTime.makeUnsafe("2026-12-16T06:50:12Z") : null,
          updatedAt: DateTime.makeUnsafe("2026-12-16T06:50:12Z"),
          type: "subagent" as const,
          subagentId: NodeId.make(id),
          origin,
          driver: ProviderDriverKind.make("antigravity"),
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          childThreadId: null,
          prompt: title,
          result: null,
        },
      },
    });

    await using screen = await render(
      <div style={{ height: 420, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...baseProps()}
          isWorking
          runningRunId={runId}
          latestRun={{
            runId,
            status: "running",
            startedAt: "2026-12-16T06:50:00Z",
            completedAt: null,
          }}
          activeTurnStartedAt="2026-12-16T06:50:00Z"
          timelineEntries={[
            makeChild("child-done", "检查事件流", "completed", "app_owned"),
            makeChild("child-live", "分析前端渲染", "running", "provider_native"),
          ]}
        />
      </div>,
      { locale: "zh" },
    );

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      "[data-subagent-wait-row] button",
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain("等待 2 个子代理 · 1/2 完成");
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(screen.container.querySelector("[data-subagent-wait-row] .rounded-lg")).toBeNull();

    const childRows = () => screen.container.querySelectorAll('[data-v2-item-type="subagent"]');
    expect(childRows()).toHaveLength(2);
    await userEvent.click(trigger!);
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    const detailPanel = screen.container.querySelector("[data-subagent-wait-row] .rounded-lg");
    expect(detailPanel?.textContent).toContain("检查事件流");
    expect(detailPanel?.textContent).toContain("分析前端渲染");
    expect(childRows()).toHaveLength(2);
    await userEvent.click(trigger!);
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(childRows()).toHaveLength(2);
    expect(screen.container.textContent).toContain("分析前端渲染");
  });

  it("shows elapsed hint after 20s stall and interrupt action after 120s, pausing ticks while hidden", async () => {
    setup();
    using _timers = fakeTimers({ now: new Date("2026-12-16T06:50:00Z") });
    const previousVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    onTestFinished(() => {
      if (previousVisibility) {
        Object.defineProperty(document, "visibilityState", previousVisibility);
      } else {
        delete (document as { visibilityState?: unknown }).visibilityState;
      }
    });
    const onInterrupt = vi.fn();

    await using screen = await render(
      <div style={{ height: 320, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...baseProps()}
          isWorking
          canOperateThread
          onInterrupt={onInterrupt}
          runningRunId={runId}
          latestRun={{
            runId,
            status: "running",
            startedAt: "2026-12-16T06:50:00Z",
            completedAt: null,
          }}
          activeTurnStartedAt="2026-12-16T06:50:00Z"
          timelineEntries={[]}
        />
      </div>,
      { locale: "zh" },
    );

    expect(screen.container.textContent).toContain("正在思考");
    expect(screen.container.textContent).not.toContain("仍在思考");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    expect(screen.container.textContent).toContain("仍在思考 · 25 秒");
    expect(screen.container.querySelector('button[aria-label="中断当前思考"]')).toBeNull();

    // Hide the document: elapsed text stays paused while in background.
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(screen.container.textContent).toContain("仍在思考 · 25 秒");

    // Return to foreground past 120s: timer catches up and offers interrupt action.
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(85_000);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(screen.container.textContent).toContain("仍在思考 · 2 分 5 秒");
    const interruptBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="中断当前思考"]',
    );
    expect(interruptBtn).not.toBeNull();
    expect(interruptBtn?.textContent).toContain("可中断");

    await userEvent.click(interruptBtn!);
    expect(onInterrupt).toHaveBeenCalledTimes(1);
  });

  it.each([
    [true, "Thread completed"],
    [false, "Thread completed"],
    [true, "Launched thread completed"],
    [false, "Launched thread completed"],
  ] as const)(
    "filters interrupted thread wakes only in quiet manager mode %s for %s",
    async (quiet, summary) => {
      setup();
      const wake = work(summary, {
        runId,
        label: summary,
        tone: "info",
        itemType: "notification",
        projectedItem: v2Item("notification", {
          id: summary,
          runId,
          source: { kind: "system" },
          outcome: "completed",
          summary,
        }),
      });
      const stop = {
        id: "stop",
        kind: "event",
        createdAt: CREATED_AT,
        projectedItem: v2Item("run_interrupt_result", { runId, message: "Stopped by user" }),
      } as Entry;
      await using screen = await renderTimeline([message("Start", { runId }), wake, stop], {
        managerTasks: quiet ? [] : undefined,
        latestRun: { runId, status: "interrupted", startedAt: CREATED_AT, completedAt: CREATED_AT },
      });
      expect(screen.text().includes("Stopped by user")).toBe(!quiet);
      expect(screen.text().includes(summary.replace(" completed", ""))).toBe(!quiet);
    },
  );

  it.each(["steer", "wake"])(
    "keeps a single quiet manager wait below the last message on %s",
    async (scenario) => {
      setup();
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, chatAvatarsEnabled: true });
      onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
      const props = baseProps();
      const startedAt = CREATED_AT;
      const dark = scenario === "wake";
      const original = document.documentElement.classList.contains("dark");
      document.documentElement.classList.toggle("dark", dark);
      onTestFinished(() => {
        document.documentElement.classList.toggle("dark", original);
      });
      await page.viewport(dark ? 1280 : 414, 800);
      const thought = work("earlier-thought", {
        runId,
        label: "Thought",
        tone: "thinking",
        itemType: "reasoning",
        detail: "Inspecting changes",
        toolLifecycleStatus: "completed",
      });
      const launch = work("launch", {
        runId,
        label: "Launched thread",
        toolData: { toolName: "t3_thread_launch" },
        itemType: "dynamic_tool",
        tone: "tool",
        toolLifecycleStatus: "completed",
      });
      const entries =
        scenario === "steer"
          ? [
              message("Start", { runId }),
              thought,
              message("Follow up", { runId, inputIntent: "steer" }, "steer"),
            ]
          : [
              message("Start", { runId }),
              launch,
              message("Acknowledged", { runId, role: "assistant" }, "reply"),
            ];
      const ui = (quiet: boolean) => (
        <div
          className="bg-background text-foreground"
          data-manager-chat={quiet ? "" : undefined}
          style={{ height: 600, display: "flex", flexDirection: "column" }}
        >
          <MessagesTimeline
            {...props}
            resolvedTheme={dark ? "dark" : "light"}
            isWorking
            hideBackgroundRelayTurns={quiet}
            managerTasks={quiet ? [] : undefined}
            runningRunId={runId}
            latestRun={{ runId, status: "running", startedAt, completedAt: null }}
            activeTurnStartedAt={startedAt}
            timelineEntries={entries}
          />
        </div>
      );
      await using screen = await render(ui(true), { locale: "zh" });
      const root = screen.container;
      expect(root.textContent).not.toMatch(/进行中|已思考|已启动项目会话|Launched thread/);
      expect(root.querySelectorAll("[data-manager-thinking]")).toHaveLength(1);
      const bubble = root.querySelector("[data-manager-thinking]")!;
      const wait = bubble.closest("[data-timeline-row-kind]")!;
      const center = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return rect.top + rect.height / 2;
      };
      expect(bubble.querySelectorAll(":scope > span > span")).toHaveLength(3);
      expect(center(bubble.firstElementChild!)).toBeCloseTo(center(bubble));
      expect(wait.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      const last = [...root.querySelectorAll("[data-message-role]")].at(-1)!;
      if (scenario === "steer") {
        // Below everything you sent, whether or not it has been read yet.
        expect(wait.getBoundingClientRect().top).toBeGreaterThanOrEqual(
          last.getBoundingClientRect().bottom,
        );
        // Too narrow for gutter avatars, so like a reply it keeps to the lane without one.
        expect(wait.querySelector("[data-guagua-avatar]")!.checkVisibility()).toBe(false);
      } else {
        expect(bubble.getBoundingClientRect().top).toBeGreaterThanOrEqual(
          last.getBoundingClientRect().bottom,
        );
        // The turn's avatar already sits on its first reply.
        expect(wait.querySelector("[data-guagua-avatar]")).toBeNull();
        const reply = last.querySelector("[data-thread-find-text]")!;
        expect(bubble.getBoundingClientRect().left).toBeCloseTo(reply.getBoundingClientRect().left);
      }
      await screen.rerender(ui(false));
      expect(root.querySelector("[data-manager-thinking]")).toBeNull();
      expect(root.querySelector('[data-timeline-row-kind="working"]')).toBeTruthy();
      expect(root.textContent).toMatch(scenario === "steer" ? /已思考/ : /已启动项目会话/);
    },
  );

  it.each([true, false])("quiet manager, receipts %s", async (receipts) => {
    setup();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, chatAvatarsEnabled: true });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    const startedAt = "2026-12-16T06:50:00Z";
    using _timers = fakeTimers({ now: new Date(startedAt) });
    const props = baseProps();
    const onInterrupt = vi.fn();
    const ui = (entries: Entry[]) => (
      <div
        data-chat-avatars-fit="true"
        data-manager-chat={receipts ? "" : undefined}
        style={{ height: 420, display: "flex", flexDirection: "column" }}
      >
        <MessagesTimeline
          {...props}
          isWorking
          canOperateThread
          onInterrupt={onInterrupt}
          managerTasks={receipts ? [] : undefined}
          hideBackgroundRelayTurns
          runningRunId={runId}
          latestRun={{ runId, status: "running", startedAt, completedAt: null }}
          activeTurnStartedAt={startedAt}
          timelineEntries={entries}
        />
      </div>
    );
    await using screen = await render(ui([]), { locale: "zh" });
    const indicator = () => screen.container.querySelector("[data-manager-thinking]");
    expect(indicator()?.querySelectorAll(":scope > span > span")).toHaveLength(3);
    expect(indicator()?.querySelector("svg")).toBeNull();
    if (receipts) {
      const bubble = indicator()!;
      const avatar = bubble.parentElement!.querySelector("[data-guagua-avatar]")!;
      const centerY = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return rect.top + rect.height / 2;
      };
      expect(centerY(avatar)).toBeCloseTo(centerY(bubble));
      expect(centerY(bubble.firstElementChild!)).toBeCloseTo(centerY(bubble));
    }
    expect(indicator()).toBeTruthy();
    expect(screen.container.textContent).not.toContain("进行中");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(41_000);
    });
    expect(indicator()).toBeTruthy();
    expect(screen.container.textContent).not.toContain("41 秒");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(80_000);
    });
    expect(indicator()?.closest("button")).toBeNull();
    await userEvent.click(indicator()!);
    expect(onInterrupt).not.toHaveBeenCalled();

    await screen.rerender(
      ui([message("/compact", { runId, createdBy: "agent", creationSource: "server" })]),
    );
    expect(indicator()).toBeTruthy();
    expect(screen.container.textContent).not.toContain("/compact");
    const thought = work("manager-reason", {
      runId,
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      detail: "Inspecting the local changes.",
      toolLifecycleStatus: "inProgress",
    });
    await screen.rerender(ui([thought]));
    expect(indicator()).toBeTruthy();
    expect(screen.container.textContent).not.toContain("Inspecting the local changes.");
    expect(screen.container.querySelector('[aria-label="详情"]')).toBeNull();
    const command = (toolLifecycleStatus: string) =>
      work("manager-command", {
        runId,
        label: "Running rg",
        command: "rg toolCall",
        requestKind: "command",
        tone: "tool",
        toolLifecycleStatus,
      });
    for (const status of ["inProgress", "completed"]) {
      await screen.rerender(ui([command(status)]));
      expect(screen.container.querySelectorAll("[data-manager-thinking]")).toHaveLength(1);
      expect(screen.container.textContent).not.toContain("进行中");
      expect(screen.container.textContent).not.toContain("rg toolCall");
      expect(screen.container.querySelectorAll('[data-chat-avatar="assistant"]')).toHaveLength(1);
    }
    const steered = [
      command("completed"),
      work("manager-edit", {
        runId,
        label: "Edited file",
        itemType: "file_change",
        changedFiles: ["index.ts"],
        tone: "tool",
        toolLifecycleStatus: "completed",
      }),
      message("Follow up", { runId, inputIntent: "steer" }, "steer"),
    ];
    await screen.rerender(ui(steered));
    expect(screen.container.textContent).toContain("Follow up");
    expect(screen.container.textContent).not.toMatch(/已运行|rg toolCall|index.ts|详情/);
    expect(screen.container.querySelectorAll("[data-manager-thinking]")).toHaveLength(1);
    expect(screen.container.querySelector('[data-timeline-row-kind^="work"]')).toBeNull();
    await screen.rerender(
      ui([thought, message("Done", { role: "assistant", runId, streaming: true }, "reply")]),
    );
    expect(indicator()).toBeNull();
  });

  it("rearms the first stall timeout when progress beats the initial delayed hint", async () => {
    setup();
    using _timers = fakeTimers({ now: new Date("2026-12-16T06:53:00Z") });
    const onInterrupt = vi.fn();
    const ui = (label: string) => (
      <TimelineRowCtx
        value={
          {
            managerChat: true,
            activeThreadEnvironmentId: ENVIRONMENT_ID,
            pendingApprovals: new Map(),
            canOperateThread: true,
            onInterrupt,
          } as never
        }
      >
        <TimelineRowActivityCtx
          value={{
            isWorking: true,
            isCompacting: false,
            isRevertingCheckpoint: false,
            awaitingUser: false,
            isPreparingWorktree: false,
            providerStartingLabel: null,
            providerStarting: null,
            latestRunId: runId,
            backgroundWorktreeSetup: null,
            liveAnswerPreview: null,
          }}
        >
          <ThinkingTimelineRow
            row={{
              kind: "thinking",
              id: "stall",
              createdAt: "2026-12-16T06:50:00Z",
              label,
            }}
          />
        </TimelineRowActivityCtx>
      </TimelineRowCtx>
    );
    await using screen = await render(ui("First stage"), { locale: "zh", router: false });
    await screen.rerender(ui("Second stage"));
    const hint = () => screen.container.querySelector('button[aria-label="中断当前思考"]');
    await act(() => {
      vi.advanceTimersByTime(119_000);
    });
    expect(hint()).toBeNull();
    await act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(hint()).not.toBeNull();
  });

  it("updates expanded reasoning from its own atom without reinstalling visibility listeners", async () => {
    setup();
    const text = Atom.make<string | null>("First stage");
    using _reasoning = vi
      .spyOn(environmentThreadDetails, "reasoningTextAtom")
      .mockReturnValue(text);
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    const startedAt = "2026-12-16T06:50:00Z";
    using _timers = fakeTimers({ now: new Date(startedAt) });
    const item = v2Item("reasoning", {
      runId,
      threadId,
      text: "First stage",
      streaming: true,
      status: "running",
      startedAt: DateTime.makeUnsafe(startedAt),
      updatedAt: DateTime.makeUnsafe(startedAt),
    });
    const entry = work("reasoning", {
      runId,
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      detail: "First stage",
      toolLifecycleStatus: "inProgress",
      projectedItem: item,
    });
    await using screen = await renderElement(
      <RegistryContext value={registry}>
        <MessagesTimeline
          {...baseProps()}
          isWorking
          runningRunId={runId}
          routeThreadKey={scopedThreadKey({ environmentId: ENVIRONMENT_ID, threadId })}
          latestRun={{ runId, status: "running", startedAt, completedAt: null }}
          activeTurnStartedAt={startedAt}
          timelineEntries={[entry]}
        />
      </RegistryContext>,
    );
    const toggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-kind="work-live"] button',
    )!;
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // Let the background activity reporter attach its listener before measuring text updates.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    using added = vi.spyOn(document, "addEventListener");
    for (const next of ["First stage in progress", "First stage has finished"]) {
      await act(() => registry.set(text, next));
      expect(screen.container.textContent).toContain(next);
    }
    expect(added.mock.calls.filter(([type]) => type === "visibilitychange")).toHaveLength(0);
  });

  it("auto-collapses reasoning into elapsed summary on first reply text unless manually expanded", async () => {
    setup();
    const thoughtEntry = {
      id: "reason-auto",
      kind: "work" as const,
      createdAt: "2026-12-16T06:50:00Z",
      entry: {
        id: "reason-auto",
        runId,
        createdAt: "2026-12-16T06:50:00Z",
        label: "Thought",
        tone: "thinking" as const,
        itemType: "reasoning" as const,
        detail: "Checking reasoning collapse behavior in browser.",
        toolLifecycleStatus: "completed" as const,
        projectedItem: {
          position: 0,
          visibility: "local" as const,
          sourceThreadId: threadId,
          sourceItemId: TurnItemId.make("reason-auto"),
          item: {
            id: TurnItemId.make("reason-auto"),
            threadId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed" as const,
            title: null,
            startedAt: DateTime.makeUnsafe("2026-12-16T06:50:00Z"),
            completedAt: DateTime.makeUnsafe("2026-12-16T06:50:38Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-16T06:50:38Z"),
            type: "reasoning" as const,
            text: "Checking reasoning collapse behavior in browser.",
            streaming: false,
          },
        },
      },
    };
    const replyEntry = {
      id: "reply-first",
      kind: "message" as const,
      createdAt: "2026-12-16T06:50:38Z",
      message: {
        id: MessageId.make("reply-first"),
        role: "assistant" as const,
        text: "正文首字到达",
        runId,
        createdAt: "2026-12-16T06:50:38Z",
        updatedAt: "2026-12-16T06:50:39Z",
        streaming: true,
      },
    };

    const props = {
      ...baseProps(),
      routeThreadKey: "p0-auto-collapse-thread",
      isWorking: true,
      runningRunId: runId,
      latestRun: {
        runId,
        status: "running" as const,
        startedAt: "2026-12-16T06:50:00Z",
        completedAt: null,
      },
      activeTurnStartedAt: "2026-12-16T06:50:00Z",
    };

    // Case 1: without manual expand -> auto-collapses to "已思考 38s".
    await using screenAuto = await render(
      <div style={{ height: 320, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline {...props} timelineEntries={[thoughtEntry]} />
      </div>,
      { locale: "zh" },
    );
    await screenAuto.rerender(
      <div style={{ height: 320, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline {...props} timelineEntries={[thoughtEntry, replyEntry]} />
      </div>,
    );
    const collapsedToggle = screenAuto.container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-kind="work-toggle"] button',
    );
    expect(collapsedToggle).not.toBeNull();
    expect(collapsedToggle?.textContent).toContain("已思考 38 秒");
    expect(collapsedToggle?.getAttribute("aria-expanded")).toBe("false");

    // Case 2: user manually expanded before reply arrives -> stays expanded.
    await using screenManual = await render(
      <div style={{ height: 320, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          routeThreadKey="p0-manual-expand-thread"
          timelineEntries={[thoughtEntry]}
        />
      </div>,
      { locale: "zh" },
    );
    const liveButton = screenManual.container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-kind="work-live"] button',
    );
    expect(liveButton).not.toBeNull();
    await userEvent.click(liveButton!);
    await screenManual.rerender(
      <div style={{ height: 320, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          routeThreadKey="p0-manual-expand-thread"
          timelineEntries={[thoughtEntry, replyEntry]}
        />
      </div>,
    );
    const keptOpenToggle = screenManual.container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-kind="work-toggle"] button',
    );
    expect(keptOpenToggle?.textContent).toContain("已思考 38 秒");
    expect(keptOpenToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(screenManual.container.textContent).toContain(
      "Checking reasoning collapse behavior in browser.",
    );
  });
});

describe("timeline avatar ownership", () => {
  it.each([
    ["codex", "gpt-5.4", "openai"],
    ["claudeAgent", "claude-opus", "claude"],
    ["antigravity", "gemini-4-neon", "gemini"],
  ] as const)("renders one user and one %s avatar per group", async (driver, model, brand) => {
    setup();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, chatAvatarsEnabled: true });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    const runId = RunId.make("avatar-run");
    const instanceId = ProviderInstanceId.make(driver);
    await using screen = await renderElement(
      <div style={{ height: 480 }}>
        <MessagesTimeline
          {...baseProps()}
          runs={[
            {
              id: runId,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection: { instanceId, model },
            },
          ]}
          timelineEntries={[
            message("Question", { runId }, "user-a"),
            message("Addition", { runId }, "user-b"),
            message("First", { role: "assistant", runId }, "assistant-a"),
            message("Second", { role: "assistant", runId }, "assistant-b"),
          ]}
        />
      </div>,
    );
    await vi.waitFor(() =>
      expect(screen.container.querySelectorAll('[data-chat-avatar="user"]')).toHaveLength(1),
    );
    const assistants = screen.container.querySelectorAll('[data-chat-avatar="assistant"]');
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.getAttribute("data-chat-avatar-brand")).toBe(brand);
  });

  it("changes only the active manager avatar across work, warnings, errors and fixed presets", async () => {
    setup();
    // Keep the earlier reply outside the viewport so only the active avatar plays.
    await page.viewport(1200, 800);
    const previous = useGuaguaAvatarStore.getState();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, chatAvatarsEnabled: true });
    useGuaguaAvatarStore.setState({ preset: "xiaomi-dynamic", customImage: null });
    onTestFinished(() => {
      useGuaguaAvatarStore.setState(previous, true);
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    });
    const props = baseProps();
    const runId = RunId.make("active-avatar");
    const first = RunId.make("earlier");
    const entries = [
      message("Check", { runId: first }, "user-old"),
      message("验收通过", { role: "assistant", runId: first }, "old"),
      message("Next", { runId }, "user-next"),
    ];
    const ui = (status: "running" | "completed" | "failed" | "interrupted", text?: string) => (
      <div data-manager-chat="" style={{ height: 140, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          managerTasks={[]}
          hideBackgroundRelayTurns
          isWorking={status === "running"}
          runningRunId={status === "running" ? runId : null}
          latestRun={{
            runId,
            status,
            startedAt: CREATED_AT,
            completedAt: status === "running" ? null : CREATED_AT,
          }}
          timelineEntries={
            text === undefined
              ? entries
              : [
                  ...entries,
                  message(
                    text,
                    { role: "assistant", runId, streaming: status === "running" },
                    "next",
                  ),
                ]
          }
        />
      </div>
    );
    await using screen = await renderElement(ui("running"));
    const avatars = () =>
      Array.from(
        screen.container.querySelectorAll<HTMLImageElement>(
          '[data-chat-avatar="assistant"] [data-guagua-avatar] img',
        ),
      );
    const verify = async (name: string) => {
      // Keep the active row visible as the virtual list replaces the thinking row.
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      await vi.waitFor(() =>
        expect(avatars().map((img) => img.src)).toEqual([
          expect.stringContaining("xiaomi-wink-still"),
          expect.stringContaining("xiaomi-" + name + ".webp"),
        ]),
      );
      await Promise.all(avatars().map((img) => img.decode()));
      expect(avatars().every((img) => img.naturalWidth === 256)).toBe(true);
      expect(avatars()[1]!.src).not.toContain("-still");
      for (const image of avatars()) {
        const frame = image.closest("[data-guagua-avatar]")!;
        const style = getComputedStyle(frame);
        expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
        expect(style.borderWidth).toBe("0px");
        expect(style.borderRadius).toBe("0px");
        expect(style.width).toBe("40px");
      }
    };
    await verify("coffee");
    await screen.rerender(ui("running", "Checking"));
    await verify("coffee");
    await screen.rerender(ui("completed", "Here is the answer."));
    await verify("headphones");
    await screen.rerender(ui("completed", "承泽，刚对过了。\n这波稳了！"));
    await verify("wink");
    await screen.rerender(ui("completed", "先别合并，注意风险。"));
    await verify("arms");
    await screen.rerender(ui("failed", "No response"));
    await verify("blush");
    await screen.rerender(ui("interrupted", "Stopped"));
    await verify("arms");
    await act(() => useGuaguaAvatarStore.getState().setPreset("xiaomi-headphones"));
    await screen.rerender(ui("running"));
    await verify("headphones");
    await act(() => useGuaguaAvatarStore.getState().setPreset("xiaomi-dynamic"));
    await verify("coffee");
  });

  it("uses the manager avatar and custom author name only in the manager timeline", async () => {
    setup();
    const previous = useGuaguaAvatarStore.getState();
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, chatAvatarsEnabled: true });
    useGuaguaAvatarStore.setState({ preset: "xiaomi-coffee", customName: "Marsk" });
    onTestFinished(() => {
      useGuaguaAvatarStore.setState(previous, true);
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    });
    const props = baseProps();
    const timeline = (manager: boolean) => (
      <div style={{ height: 420 }}>
        <MessagesTimeline
          {...props}
          hideBackgroundRelayTurns={manager}
          timelineEntries={[message("Reply", { role: "assistant" }, "assistant-manager")]}
        />
      </div>
    );
    await using screen = await renderElement(timeline(true));
    await vi.waitFor(() =>
      expect(
        screen.container
          .querySelector('[data-chat-avatar="assistant"] [data-guagua-avatar] img')
          ?.getAttribute("src"),
      ).toContain("xiaomi-coffee"),
    );
    expect(screen.container.textContent).toContain("Marsk");
    await screen.rerender(timeline(false));
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-guagua-avatar]")).toBeNull(),
    );
    expect(screen.container.textContent).toContain("Z3 Code");
  });
});
