import {
  AuthOrchestrationReadScope,
  ComposerContextId,
  MessageId,
  NodeId,
  TurnItemId,
  RuntimeRequestId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  ProjectId,
  PlanId,
  RunId,
  ProviderInstanceId,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2PlanArtifact,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { getThemeSnapshot, setAppearanceMode } from "~/hooks/useTheme";
import { HTML_RENDER_ESCAPE_SCRIPT, injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import stylesheet from "~/index.css?inline";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { useGuaguaRailStore } from "~/backgroundRelayStore";
import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { readLastDesktopThread } from "~/lastDesktopThread";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  assistantItem,
  dispatchedCommands,
  dropConnection,
  emitThreadEvent,
  emitThreadShell,
  hasThreadSubscriber,
  installFakeEnvironment,
  rejectPendingCommand,
  runningRun,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

vi.mock(import("~/lastDesktopThread"), { spy: true });

it("starts the desktop router at the saved thread from a bare landing", () => {
  const saved = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("desktop-startup-thread"));
  vi.mocked(readLastDesktopThread).mockReturnValue(saved);
  using _restore = { [Symbol.dispose]: () => vi.mocked(readLastDesktopThread).mockRestore() };
  const history = createMemoryHistory({ initialEntries: ["/"] });
  getRouter(history);
  expect(history.location.pathname).toBe(`/${saved.environmentId}/${saved.threadId}`);
});
it.each(["keep", "reselect"] as const)(
  "sends a restored draft with explicit fallback enabled (%s)",
  async (action) => {
    const source = {
      instanceId: ProviderInstanceId.make(CODEX_PROVIDER.instanceId),
      model: "gpt-5.4",
    };
    const backup = { instanceId: CLAUDE_PROVIDER.instanceId, model: "claude-opus-4-6" };
    using _environment = installFakeEnvironment([], {
      providers: [
        {
          ...CODEX_PROVIDER,
          usageLimits: {
            checkedAt: "2026-01-01T00:00:00Z",
            windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 100 }],
          },
        },
        CLAUDE_PROVIDER,
      ],
      settings: {
        defaultModelSelection: source,
        fallbackModelSelections: [backup],
        fallbackOnExplicitSelection: true,
      },
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make(`draft-restored-${action}`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-restored-${action}`),
      });
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await page.getByRole("button", { name: "Switch back to GPT-5.4" }).click();
    if (action === "reselect") {
      const store = useComposerDraftStore.getState();
      await act(async () =>
        store.setModelSelection(draftId, { ...source, model: "gpt-5.5" }, { explicit: true }),
      );
      await act(async () => store.setModelSelection(draftId, source, { explicit: true }));
    }
    await userEvent.click(page.getByTestId("composer-editor"));
    await userEvent.keyboard("Send{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    launch.release();
    if (action === "reselect") {
      expect(launch.calls[0]).toMatchObject({
        modelSelection: backup,
        initialFallback: { from: source, to: backup },
      });
      expect(launch.calls[0]).not.toHaveProperty("initialMessage.allowFallback");
      return;
    }
    expect(launch.calls[0]).toMatchObject({
      modelSelection: source,
      modelSelectionExplicit: true,
      initialMessage: { allowFallback: false },
    });
    expect(launch.calls[0]).not.toHaveProperty("initialFallback");
  },
);

it("a new draft does not load its reserved thread before the server lists it", async () => {
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  // The shell snapshot has arrived once the sidebar lists the project, so the connection is up.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _refs = answerRpc(WS_METHODS.vcsListRefs, () =>
    Effect.succeed({
      refs: [],
      isRepo: true,
      hasPrimaryRemote: false,
      nextCursor: null,
      totalCount: 0,
    }),
  );
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    );
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    const router = getRouter(
      createMemoryHistory({
        initialEntries: [kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`],
      }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it.each([
  { title: "小米粥", silent: true },
  { title: "瘦肉粥", silent: false },
])("keeps the pinned manager reply current across switches ($title)", async ({ title, silent }) => {
  await page.viewport(1400, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("dot-badge");
  const history = threadWithHistory(silent ? "company-badge" : "home-badge", 2);
  const current = history.runs.at(-1)!;
  const running = { ...current, status: "running" as const, completedAt: null };
  const manager = {
    ...history,
    projectId,
    pinned: true as const,
    title,
    items: history.items.slice(0, -1),
    runs: [history.runs[0]!, running],
    shellRun: { status: "running" as const, activeRunId: current.id, latestRunCompletedAt: null },
  };
  const other = threadWithHistory(history.id + "-other", 1);
  using _environment = installFakeEnvironment([manager, other], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: {
      projectId,
      threadId: manager.id,
      ...(silent ? { silentReceipts: true as const } : {}),
    },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const route = (id: ThreadId) => `/${ENVIRONMENT_ID}/${id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [route(manager.id)] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const entry = () => document.querySelector<HTMLButtonElement>("[data-guagua-sidebar-entry]")!;
  const waiting = () =>
    document.querySelector('[data-manager-chat] [data-timeline-row-kind="thinking"]');
  const badge = () => entry().querySelector("[data-guagua-unread-badge]");
  const leave = async () => {
    await router.navigate({ to: route(other.id) });
    await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
  };
  await vi.waitFor(() => expect(waiting()).toBeTruthy());
  expect(badge()).toBeNull();
  await leave();
  expect(hasThreadSubscriber(manager.id)).toBe(true);
  await page.elementLocator(entry()).click();
  await vi.waitFor(() => expect(waiting()).toBeTruthy());
  await vi.waitFor(() => expect(hasThreadSubscriber(other.id)).toBe(false));
  await leave();

  const completedAt = DateTime.makeUnsafe("2026-03-17T19:12:38.000Z");
  const answer = assistantItem(
    manager.id,
    current.id,
    history.id + "-final",
    3,
    "Latest final reply.",
  );
  const completed = {
    ...manager,
    shellRun: {
      status: "completed" as const,
      activeRunId: null,
      latestRunCompletedAt: completedAt,
    },
  };
  await act(() => emitThreadShell(completed));
  await vi.waitFor(() => expect(badge()?.textContent).toBe("1"));
  await act(() => emitThreadEvent(manager.id, { type: "turn-item.updated", payload: answer }));
  await act(() =>
    emitThreadEvent(manager.id, { type: "run.updated", payload: { ...current, completedAt } }),
  );
  expect(badge()?.textContent).toBe("1");

  // With no fresh subscription response, only the stream held while away can supply the reply.
  // Detect a transient stale thinking row even if it disappears before the next assertion.
  {
    using _pause = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () => Stream.never);
    let stale = false;
    const observer = new MutationObserver(() => {
      if (waiting()) stale = true;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    using _stop = { [Symbol.dispose]: () => observer.disconnect() };
    await page.elementLocator(entry()).click();
    const reply = page.getByText(answer.text);
    await expect.element(reply).toBeVisible();
    await vi.waitFor(() => {
      const el = reply.element();
      const r = el.getBoundingClientRect();
      expect(el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(
        true,
      );
    });
    expect(stale).toBe(false);
    expect(waiting()).toBeNull();
  }
  await act(() => emitThreadShell(completed, completedAt));
  await vi.waitFor(() => expect(badge()).toBeNull());
  await leave();
  await vi.waitFor(() => expect(hasThreadSubscriber(manager.id)).toBe(false));
});

it.each([
  { title: "小米粥", silent: true },
  { title: "瘦肉粥", silent: false },
])("hides task progress only for the identified manager ($title)", async ({ title, silent }) => {
  await page.viewport(1280, 800);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("dot-progress");
  const chat = (id: string, name: string) => {
    const history = threadWithHistory(id, 1);
    const run = runningRun(history.id, id + "-live", 2, id + "-prompt");
    const plan = {
      id: PlanId.make(history.id + "-plan"),
      threadId: history.id,
      runId: run.id,
      nodeId: NodeId.make(history.id + "-node"),
      kind: "todo_list",
      status: "active",
      steps: [
        { id: "one", text: "Filter conversations", status: "running" },
        { id: "two", text: "Check results", status: "pending" },
        { id: "three", text: "Report", status: "pending" },
      ],
    } satisfies OrchestrationV2PlanArtifact;
    return {
      ...history,
      title: name,
      projectId,
      pinned: true as const,
      runs: [...history.runs, run],
      plans: [plan],
    };
  };
  const manager = chat(silent ? "company-manager" : "home-manager", title);
  const ordinary = chat("ordinary-progress", title);
  const dot = chat("dot-progress", "大米粥");
  using _environment = installFakeEnvironment([manager, ordinary, dot], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: {
      projectId,
      threadId: manager.id,
      ...(silent ? { silentReceipts: true as const } : {}),
    },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const route = (thread: typeof manager) => `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [route(ordinary)] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  const progress = page.getByRole("button", { name: /Step 1\/3.*Filter conversations/ });
  const open = async (thread: typeof manager) => {
    await router.navigate({ to: route(thread) });
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  };
  await expect.element(progress).toBeVisible();
  await open(manager);
  const detail = environmentThreadDetails.quietThreadAtom(
    scopeThreadRef(ENVIRONMENT_ID, manager.id),
  );
  expect(appAtomRegistry.get(detail)?.projection.plans).toEqual(manager.plans);
  expect(progress.query()).toBeNull();
  await editor.click();
  await insertText("Keep this draft");
  await open(dot);
  await expect.element(progress).toBeVisible();
  await open(manager);
  await expect.element(editor).toHaveTextContent("Keep this draft");
  expect(progress.query()).toBeNull();
  await open(ordinary);
  await expect.element(progress).toBeVisible();
});

it("shows live task progress above the composer and removes it when every step completes", async () => {
  await page.viewport(1280, 800);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const history = threadWithHistory("task-progress", 1);
  const run = runningRun(history.id, "task-progress-run", 2, "task-progress-user");
  using _environment = installFakeEnvironment([{ ...history, runs: [...history.runs, run] }]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${history.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for task-progress.")).toBeVisible();

  const plan = {
    id: PlanId.make("task-progress-plan"),
    threadId: history.id,
    runId: run.id,
    nodeId: NodeId.make("task-progress-node"),
    kind: "todo_list",
    status: "active",
    steps: [
      { id: "one", text: "Review", status: "completed" },
      { id: "two", text: "Check recovery after reconnect", status: "running" },
      { id: "three", text: "Report", status: "pending" },
      { id: "four", text: "Verify logs", status: "pending" },
      { id: "five", text: "Check retries", status: "pending" },
      { id: "six", text: "Run unit tests", status: "pending" },
      { id: "seven", text: "Inspect diff", status: "pending" },
      { id: "eight", text: "Publish summary", status: "pending" },
    ],
  } satisfies OrchestrationV2PlanArtifact;
  await act(() => emitThreadEvent(history.id, { type: "plan.updated", payload: plan }));
  const progress = page.getByRole("button", { name: /Step 2\/8.*Check recovery after reconnect/ });
  await expect.element(progress).toHaveAttribute("aria-expanded", "false");
  await expect.element(progress.getByText("Check reco...")).toBeVisible();
  const indicator = progress.element().querySelector("span[aria-hidden=true]")!;
  expect(getComputedStyle(indicator).animationIterationCount).toBe("infinite");
  await progress.click();
  const popup = page.getByRole("dialog", { name: "Task steps" });
  await expect.element(popup.getByText("Check recovery after reconnect")).toBeVisible();
  expect(getComputedStyle(popup.getByText("Review").element()).textDecorationLine).toBe(
    "line-through",
  );
  const stepList = popup.element().querySelector<HTMLElement>("ol")!;
  const popoverViewport = popup
    .element()
    .querySelector<HTMLElement>('[data-slot="popover-viewport"]')!;
  expect(stepList.scrollHeight).toBeGreaterThan(stepList.clientHeight);
  expect(popoverViewport.scrollHeight).toBeLessThanOrEqual(popoverViewport.clientHeight);

  await act(() =>
    emitThreadEvent(history.id, { type: "run.updated", payload: { ...run, status: "waiting" } }),
  );
  await expect.element(progress.getByText("Blocked")).toBeVisible();
  expect(getComputedStyle(indicator).animationName).toBe("none");
  await act(() =>
    emitThreadEvent(history.id, { type: "run.updated", payload: { ...run, status: "failed" } }),
  );
  await expect.element(progress.getByText("Ended unexpectedly")).toBeVisible();
  await act(async () => {
    await emitThreadEvent(history.id, { type: "run.updated", payload: run });
    await emitThreadEvent(history.id, {
      type: "plan.updated",
      payload: {
        ...plan,
        steps: plan.steps.map((step) => ({
          ...step,
          status: step.id === "three" ? "running" : "completed",
        })),
      },
    });
  });
  const nextProgress = page.getByRole("button", { name: /Step 3.*Report/ });
  await expect.element(nextProgress).toHaveAttribute("aria-expanded", "true");
  await act(() =>
    emitThreadEvent(history.id, {
      type: "plan.updated",
      payload: { ...plan, steps: plan.steps.map((step) => ({ ...step, status: "completed" })) },
    }),
  );
  await expect.element(nextProgress).not.toBeInTheDocument();
  await expect.element(popup).not.toBeInTheDocument();
});
it("a mounted thread view lets go of the thread structures it has replaced", async () => {
  // Items are shared with the fixture, so a reopen's snapshot also carries the earlier updates.
  const history = threadWithHistory("updated", 3);
  const items = [...history.items];
  const updated = { ...history, items };
  const other = threadWithHistory("other", 3);
  using _environment = installFakeEnvironment([updated, other]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const open = async (threadId: ThreadId, text: string) => {
    await act(() =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId },
      }),
    );
    await expect.element(page.getByText(text).first()).toBeVisible();
  };
  const structureAtom = environmentThreadDetails.quietThreadAtom(
    scopeThreadRef(ENVIRONMENT_ID, updated.id),
  );

  // Each round, a new answer arrives while the thread is shown, then the user switches away.
  const shown: Array<WeakRef<object>> = [];
  await open(other.id, "Answer 2 for other.");
  for (let round = 0; round < 6; round++) {
    await open(updated.id, round === 0 ? "Answer 2 for updated." : `Update ${round - 1}.`);
    const update = assistantItem(
      updated.id,
      RunId.make("updated-run-2"),
      `updated-update-${round}`,
      6 + round,
      `Update ${round}.`,
    );
    items.push(update);
    await act(() => emitThreadEvent(updated.id, { type: "turn-item.updated", payload: update }));
    await expect.element(page.getByText(`Update ${round}.`)).toBeVisible();
    shown.push(new WeakRef(appAtomRegistry.get(structureAtom)!.projection));
    await open(other.id, "Answer 2 for other.");
  }
  // The thread keeps its latest structure, and the timeline may remember the one before it.
  // Pending work can hold an old structure briefly on a slow machine, so collect until it settles.
  await vi.waitFor(async () => {
    await cdp().send("HeapProfiler.collectGarbage");
    const kept = shown
      .slice(0, -2)
      .flatMap((structure, round) => (structure.deref() ? [round] : []));
    expect(kept).toEqual([]);
  });
});

it("a shortcut conditioned on rightPanelOpen sees the thread's open right panel", async () => {
  await page.viewport(1280, 800);
  const thread = threadWithHistory("thread-panel-shortcut", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const composer = page.getByTestId("composer-editor");
  const toggle = page.getByRole("button", { name: "Toggle right panel", exact: true });
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await page.getByRole("button", { name: /^Files/ }).click();
  await composer.click();
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-slot="menu-popup"]:is([data-open],[data-ending-style])'),
    ).toBeNull();
  });
  await userEvent.keyboard(
    isMacPlatform(navigator.platform) ? "{Meta>}t{/Meta}" : "{Control>}t{/Control}",
  );
  await expect.element(page.getByRole("menuitem", { name: /Files/ })).toBeVisible();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[aria-label="GPT-5.4"]');
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  // Dispatch Escape inside the picker, after it has taken focus from its trigger.
  await vi.waitFor(() =>
    expect(popout.activeElement?.closest("[data-chat-composer-floating-layer]")).toBeTruthy(),
  );
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies the Markdown selected in a thread pop-out", async () => {
  const thread = threadWithHistory("copy-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);
});

it("accepts a suggested prompt when clicking the Tab hint", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-desktop-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run the checks");
});

it("clears the suggested prompt on send before the next run arrives", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-send-suggestion", 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    settings: { promptSuggestionsEnabled: true },
  });
  let closed = false;
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId: thread.runs[0]!.id, text: "Run the checks" }).pipe(
      Stream.concat(Stream.never),
      Stream.ensuring(
        Effect.sync(() => {
          closed = true;
        }),
      ),
    ),
  );
  await page.viewport(1280, 800);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const hint = page.getByRole("button", { name: "Use suggested prompt" });
  await expect.element(hint).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Another question");
  await expect.element(hint).not.toBeInTheDocument();
  await vi.waitFor(() => expect(closed).toBe(true));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(dispatchedCommands().length).toBeGreaterThan(0));
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));
  await expect.element(hint).not.toBeInTheDocument();
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opens the pinned Marsk chat without a task strip or message dwell markers", async () => {
  const projectId = ProjectId.make("z3-dot");
  const thread = {
    ...threadWithHistory("marsk-main", 2),
    projectId,
    title: "总管",
    pinned: true as const,
  };
  using _environment = installFakeEnvironment([thread], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    acceptCommands: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-guagua-sidebar-entry]")).not.toBeNull(),
  );
  expect(
    document.querySelector("[data-manager-tasks], [data-unread-end], [data-thread-visit-end]"),
  ).toBeNull();
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [deletedPath] }));
  await router.load();
  const leftDeletedThread = new Promise<string>((resolve) => {
    const unsubscribe = router.history.subscribe(() => {
      if (router.history.location.pathname === deletedPath) return;
      unsubscribe();
      resolve(router.history.location.pathname);
    });
  });
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  expect(await leftDeletedThread).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "Z3 Code · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${delegated.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

it("a sent message keeps its prompt in the saved draft until its file finishes uploading", async () => {
  const thread = threadWithHistory("thread-56383", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  const files = new DataTransfer();
  files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.element(page.getByText("build.log").first()).toBeVisible();

  await userEvent.click(editor);
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Sending…").first()).toBeVisible();

  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  expect(readComposerDraftPrompt(threadRef)).toBe("");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("commits a prefetched sidebar thread with its messages and preserves the outgoing draft", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("fast-alpha", 1);
  const beta = threadWithHistory("fast-beta", 12);
  const projectId = ProjectId.make("fast-manager");
  const manager = { ...threadWithHistory("fast-manager", 2), projectId, pinned: true as const };
  using _environment = installFakeEnvironment([alpha, beta, manager], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${alpha.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await insertText("keep my draft");
  await expect.element(editor).toHaveTextContent("keep my draft");

  const row = (id: ThreadId) =>
    document.querySelector<HTMLElement>(
      id === manager.id
        ? "[data-guagua-sidebar-entry]"
        : `[role="button"][data-sidebar-row="${scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, id))}"]`,
    )!;
  const blank: string[] = [];
  const observer = new MutationObserver(() => {
    if (document.querySelector("[data-timeline-loading]"))
      blank.push(router.state.location.pathname);
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-timeline-loading"],
  });
  using _stop = { [Symbol.dispose]: () => observer.disconnect() };
  for (const thread of [beta, manager, alpha]) {
    // No hover dwell. A click can follow pointerdown before the socket has responded.
    const target = row(thread.id);
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    target.click();
    target.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse" }));
    await vi.waitFor(() => expect(row(thread.id).getAttribute("aria-current")).toBe("page"));
    await expect
      .element(page.getByText(`Answer ${thread.runs.length - 1} for ${thread.id}.`))
      .toBeVisible();
    if (thread !== alpha) await expect.element(editor).not.toHaveTextContent("keep my draft");
  }
  expect(blank).toEqual([]);
  await expect.element(editor).toHaveTextContent("keep my draft");
});

it("does not trap sidebar navigation when a prefetched thread has no snapshot", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("slow-alpha", 1);
  const beta = threadWithHistory("slow-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${alpha.id}.`)).toBeVisible();
  using _pause = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () => Stream.never);
  const key = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const row = page.elementLocator(
    document.querySelector<HTMLElement>(`[role="button"][data-sidebar-row="${key}"]`)!,
  );
  await row.click();
  await expect.element(row).toHaveAttribute("aria-current", "page");
  expect(document.querySelector("[data-timeline-loading]")).not.toBeNull();
  expect(document.querySelector(".messages-timeline-scroll")?.textContent).not.toContain(alpha.id);
});

it.each(["thread", "settings"] as const)(
  "drops a pending cold click when a later %s navigation wins",
  async (destination) => {
    await page.viewport(1400, 900);
    const alpha = threadWithHistory(`rapid-a-${destination}`, 1);
    const beta = threadWithHistory(`rapid-b-${destination}`, 1);
    const gamma = threadWithHistory(`rapid-c-${destination}`, 1);
    using _environment = installFakeEnvironment([alpha, beta, gamma]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const route = (thread: ThreadId) => `/${ENVIRONMENT_ID}/${thread}`;
    const history = createMemoryHistory({ initialEntries: [route(alpha.id)] });
    const router = getRouter(history);
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect.element(page.getByText(`Answer 0 for ${alpha.id}.`)).toBeVisible();
    const click = (thread: ThreadId) => {
      const key = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread));
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${key}"]`,
      )!;
      row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
      row.click();
    };
    const paths: string[] = [];
    const unsubscribe = history.subscribe(({ location }) => paths.push(location.pathname));
    using _unsubscribe = { [Symbol.dispose]: unsubscribe };
    // Neither cold target replies. The second click must own its full wait and only
    // the winning navigation may enter history, even if the first wait expires.
    using _pause = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () => Stream.never);
    click(beta.id);
    if (destination === "settings") {
      await router.navigate({ to: "/settings/general" });
      await expect.element(page.getByRole("dialog").first()).toBeVisible();
      expect(router.state.location.pathname).toBe("/settings/general");
    } else {
      click(gamma.id);
      await vi.waitFor(() => expect(router.state.location.pathname).toBe(route(gamma.id)));
    }
    expect(paths).not.toContain(route(beta.id));
  },
);

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${beta.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

it.each([
  { title: "小米粥", silent: true },
  { title: "瘦肉粥", silent: false },
])(
  "opens manager receipt details in the existing side pane ($title)",
  async ({ title, silent }) => {
    await page.viewport(1640, 960);
    const style = document.createElement("style");
    style.textContent = stylesheet;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const projectId = ProjectId.make("dot-receipts");
    const history = threadWithHistory(silent ? "company-cards" : "home-cards", 14);
    const first = threadWithHistory("review-live", 1);
    const second = { ...threadWithHistory("review-done", 1), olderSettled: true as const };
    const run = history.runs.at(-1)!;
    const notice = (key: string, ordinal: number, childThreadId?: ThreadId) => {
      const status = ordinal === 28 ? "running" : "completed";
      return {
        ...assistantItem(history.id, run.id, key, ordinal, ""),
        type: "system_notice",
        status,
        message: key + "\nFull evidence for " + key,
        managerCompletionReceipt: {
          source: "launch",
          parentThreadId: history.id,
          parentProjectId: projectId,
          parentRunId: run.id,
          key,
          status,
          ...(childThreadId ? { childThreadId } : {}),
        },
      } satisfies OrchestrationV2TurnItem;
    };
    const manager = {
      ...history,
      title,
      projectId,
      pinned: true as const,
      items: [
        ...history.items,
        notice("Running review", 28, first.id),
        notice("Finished review", 29, second.id),
        notice("No target", 30),
        notice("Missing child", 31, ThreadId.make("missing-child")),
      ],
    };
    const ordinary = {
      ...threadWithHistory("ordinary-cards", 1),
      projectId,
      title,
      pinned: true as const,
    };
    using _environment = installFakeEnvironment([manager, first, second, ordinary], {
      extraProjects: [{ id: projectId, title: "Z3 Dot" }],
      guaguaManagerIdentity: {
        projectId,
        threadId: manager.id,
        ...(silent ? { silentReceipts: true as const } : {}),
      },
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sideThreadOpenTarget: "main",
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const route = `/${ENVIRONMENT_ID}/${manager.id}`;
    const router = getRouter(createMemoryHistory({ initialEntries: [route] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await editor.click();
    await insertText("Preserved draft");
    const main = document.querySelector<HTMLElement>(
      "[data-manager-chat] .messages-timeline-scroll",
    )!;
    const card = (key: string) =>
      [...main.querySelectorAll<HTMLElement>("[data-manager-receipt]")].find((row) =>
        row.textContent?.includes(key),
      )!;
    const click = async (key: string) => {
      await vi.waitFor(() => expect(card(key)?.querySelector("button")).toBeTruthy());
      await page.elementLocator(card(key).querySelector("button")!).click();
    };
    await vi.waitFor(() => expect(card("Running review")).toBeTruthy());
    const draft = editor.element();
    main.scrollTop -= 64;
    const offset = main.scrollTop;
    expect(offset).toBeGreaterThan(0);
    for (const [key, child] of [
      ["Running review", first],
      ["Finished review", second],
      ["Finished review", second],
      ["Running review", first],
    ] as const) {
      await click(key);
      await expect.element(page.getByText(`Answer 0 for ${child.id}.`)).toBeVisible();
      expect(document.querySelector(`[data-side-chat-pane="${child.id}"]`)).toBeTruthy();
      expect(router.state.location.pathname).toBe(route);
      expect(main.textContent).not.toContain("Full evidence");
      expect(draft.isConnected).toBe(true);
      expect(draft.textContent).toBe("Preserved draft");
      expect(main.isConnected).toBe(true);
      await vi.waitFor(() => expect(main.scrollTop).toBeCloseTo(offset, 0));
    }
    const ref = scopeThreadRef(ENVIRONMENT_ID, manager.id);
    const surfaces = useRightPanelStore.getState().byThreadKey[scopedThreadKey(ref)]?.surfaces;
    expect(surfaces?.filter((surface) => surface.kind === "thread")).toHaveLength(2);
    await click("No target");
    await vi.waitFor(() =>
      expect(card("No target").textContent).toContain("Full evidence for No target"),
    );
    await click("No target");
    await click("Missing child");
    await vi.waitFor(() =>
      expect(card("Missing child").textContent).toContain("Full evidence for Missing child"),
    );
    await expect.element(page.getByText("Answer 0 for review-live.")).toBeVisible();
    const pane = document.querySelector(`[data-side-chat-pane="${first.id}"]`)!;
    const updated = assistantItem(
      first.id,
      first.runs[0]!.id,
      `${first.id}-assistant-0`,
      1,
      "Live review update.",
    );
    await act(() => emitThreadEvent(first.id, { type: "turn-item.updated", payload: updated }));
    await expect.element(page.getByText(updated.text)).toBeVisible();
    expect(pane.textContent).toContain(updated.text);
    expect(main.textContent).not.toContain(updated.text);
    expect(router.state.location.pathname).toBe(route);
    expect(draft.textContent).toBe("Preserved draft");
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${ordinary.id}` });
    await expect.element(page.getByText("Answer 0 for ordinary-cards.")).toBeVisible();
    expect(document.querySelector("[data-manager-receipt], [data-side-chat-pane]")).toBeNull();
  },
);

it("keeps the manager timeline allowlisted during tool bursts, steering and replay", async () => {
  await page.viewport(1280, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("dot-quiet");
  const history = threadWithHistory("quiet-manager", 2);
  const run = history.runs[1]!;
  const prompt = history.items[2]!;
  if (prompt.type !== "user_message") throw new Error("Expected a user message");
  const base = (id: string, ordinal: number) => assistantItem(history.id, run.id, id, ordinal, "");
  const command = (ordinal: number) => ({
    ...base("command-" + ordinal, ordinal),
    type: "command_execution" as const,
    input: "echo hidden-input",
    output: "hidden-output",
    exitCode: 0,
  });
  const thread = {
    ...history,
    title: "总管",
    pinned: true as const,
    projectId,
    runs: [history.runs[0]!, { ...run, status: "running" as const, completedAt: null }],
    items: [...history.items.slice(0, 3), command(3), command(4), command(5)],
  };
  using _environment = installFakeEnvironment([thread], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: { projectId, threadId: thread.id, silentReceipts: true },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const list = () =>
    document.querySelector<HTMLElement>("[data-manager-chat] .messages-timeline-scroll")!;
  const send = (payload: OrchestrationV2TurnItem) =>
    act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload }));
  const verify = (waiting: boolean) => {
    const root = list();
    expect(root.querySelectorAll("[data-manager-thinking]")).toHaveLength(waiting ? 1 : 0);
    expect(root.textContent).not.toMatch(/已运行|hidden-|系统提示|执行命令|已思考/);
    for (const row of root.querySelectorAll("[data-timeline-row-id]")) {
      expect(["message", "manager-receipt", "dot", "thinking"]).toContain(
        row.getAttribute("data-timeline-row-kind"),
      );
    }
  };
  await vi.waitFor(() => verify(true));
  await send({
    ...base("task", 6),
    status: "running",
    type: "system_notice",
    message: "[进行中] 整合 APP-18734",
    managerCompletionReceipt: {
      parentThreadId: thread.id,
      parentProjectId: projectId,
      parentRunId: run.id,
      source: "launch",
      key: "task",
      status: "running",
    },
  });
  const dot = {
    ...base("dot:handoff:brief", 7),
    type: "system_notice" as const,
    level: "info" as const,
    message: "Dot 转交 · " + "计划说明".repeat(175) + "\n" + "x".repeat(180) + "全文结束",
  };
  await send(dot);
  await send({ ...base("unrelated", 8), type: "system_notice", message: "系统提示" });
  await send({
    ...prompt,
    id: TurnItemId.make("steer"),
    messageId: MessageId.make("steer"),
    ordinal: 9,
    inputIntent: "steer",
    text: "插话继续",
  });
  await expect.element(page.getByText("插话继续")).toBeVisible();
  await vi.waitFor(() => {
    expect(list().querySelector("[data-manager-receipt=running]")?.textContent).toContain(
      "整合 APP-18734",
    );

    for (const selector of [
      "[data-manager-receipt=running]",
      '[data-timeline-row-kind="dot"]',
      "[data-manager-thinking]",
    ]) {
      expect(list().querySelector(selector)?.checkVisibility()).toBe(true);
    }
    verify(true);
  });
  const delivery = list().querySelector<HTMLElement>('[data-timeline-row-kind="dot"]')!;
  const details = delivery.querySelector("button")!;
  expect(details?.textContent).toBe("详情");
  expect(details.checkVisibility()).toBe(true);
  expect(details.getBoundingClientRect().right).toBeLessThanOrEqual(
    list().getBoundingClientRect().right,
  );
  const summary = delivery.querySelector<HTMLElement>(".truncate")!;
  expect(summary.textContent).toBe(dot.message.split("\n")[0]);
  expect(summary.scrollWidth).toBeGreaterThan(summary.clientWidth);
  expect(getComputedStyle(summary).textOverflow).toBe("ellipsis");
  expect(getComputedStyle(summary).whiteSpace).toBe("nowrap");
  const height = delivery.offsetHeight;
  expect(height).toBe(
    list().querySelector<HTMLElement>('[data-timeline-row-kind="manager-receipt"]')!.offsetHeight,
  );
  expect(delivery.textContent).not.toContain("全文结束");
  await act(() => details.click());
  expect(details.textContent).toBe("收起");
  const body = delivery.querySelector("p")!;
  expect(body.textContent).toBe(dot.message);
  expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth);
  expect(delivery.offsetHeight).toBeGreaterThan(height);
  verify(true);
  await act(() => details.click());
  expect(delivery.offsetHeight).toBe(height);
  expect(delivery.textContent).not.toContain("全文结束");
  await send(command(10));
  await send({
    ...prompt,
    id: TurnItemId.make("queued"),
    messageId: MessageId.make("queued"),
    ordinal: 11,
    inputIntent: "promoted_queued_to_steer",
    text: "排队后插话",
  });
  await expect.element(page.getByText("排队后插话")).toBeVisible();
  verify(true);
  await send(assistantItem(thread.id, run.id, "answer", 12, "已经处理"));
  await act(() => emitThreadEvent(thread.id, { type: "run.updated", payload: run }));
  await send(dot);
  await expect.element(page.getByText("已经处理")).toBeVisible();
  await vi.waitFor(() => {
    verify(false);
    expect(list().querySelectorAll('[data-timeline-row-kind="dot"]')).toHaveLength(1);
    expect(list().querySelectorAll("[data-manager-receipt]")).toHaveLength(1);
  });
});

it.each(["manager", "ordinary", "legacy"] as const)(
  "isolates manager activity and preserves a draft during receipt replay (%s)",
  async (mode) => {
    await page.viewport(1440, 900);
    const style = document.createElement("style");
    style.textContent = stylesheet;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const projectId = ProjectId.make("dot-activity");
    const history = threadWithHistory("activity-" + mode, 18);
    const runId = history.runs.at(-1)!.id;
    const notice = (
      key: string,
      status: "running" | "completed" | "approval_pending",
      message: string,
      ordinal: number,
    ) => ({
      ...assistantItem(history.id, runId, key, ordinal, ""),
      status: status === "approval_pending" ? ("waiting" as const) : status,
      type: "system_notice" as const,
      message,
      managerCompletionReceipt: {
        source: "launch" as const,
        parentThreadId: history.id,
        parentProjectId: projectId,
        parentRunId: runId,
        key,
        status,
        childThreadId: ThreadId.make("child-" + key),
      },
    });
    const result = notice(
      "build",
      "completed",
      "[已完成] 动态开场安装包已上传\n433cad55f5 · https://github.com/example/android/pull/22",
      36,
    );
    const items = history.items.map((item) =>
      item.type === "user_message"
        ? {
            ...item,
            text:
              item.ordinal === 34
                ? "刚才的安装包打好了吗？"
                : item.ordinal === 32
                  ? "远端检查跑完了吗？"
                  : "联验用哪台设备？",
          }
        : item.type === "assistant_message"
          ? {
              ...item,
              text:
                item.ordinal === 35
                  ? "正在上传，传完告诉你。"
                  : item.ordinal !== 33
                    ? "先用 Pixel 6 复现。确认后再切到第二台设备。"
                    : "5 个 PR 都没有失败项，轻量检查已通过。\n\n重型检查还在排队，真机联验已经开始。",
            }
          : item,
    );
    const thread = {
      ...history,
      items,
      projectId,
      title: mode === "ordinary" ? "Coding" : "总管",
      pinned: true as const,
    };
    // A missing, non-pipeline child expires its approval as soon as shells are available.
    const review = {
      ...threadWithHistory("child-review", 1),
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("pending-review"),
        kind: "permission" as const,
        createdAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
      },
    };
    using _environment = installFakeEnvironment([thread, review], {
      threadFind: true,
      extraProjects: [{ id: projectId, title: "Z3 Dot" }],
      guaguaManagerIdentity: {
        projectId,
        threadId: mode === "ordinary" ? ThreadId.make("other") : history.id,
        ...(mode !== "legacy" ? { silentReceipts: true as const } : {}),
      },
    });
    const update = Promise.withResolvers<void>();
    const progress = "保留完整进展和线程跳转入口，包含长标识符 " + "a".repeat(90);
    const todo = {
      group: "working" as const,
      id: "T270",
      title: "【z3-code】验证后台任务切换分组：" + progress,
      status: "正在验证",
      threadId: ThreadId.make("child-build"),
    };
    const subscribeTodos = vi.fn(() =>
      Stream.make({ items: [todo] }).pipe(
        Stream.concat(
          Stream.fromEffect(
            Effect.promise(async () => {
              await update.promise;
              return { items: [{ ...todo, group: "waiting" as const, status: "等待回复" }] };
            }),
          ),
        ),
        Stream.concat(Stream.never),
      ),
    );
    using _todoStream = answerRpc(WS_METHODS.managerTodos, subscribeTodos);
    const workflows = Promise.withResolvers<WorkflowRunsSnapshot>();
    using _workflowStream = answerRpc(WS_METHODS.workflowsSubscribe, () =>
      Stream.fromEffect(Effect.promise(() => workflows.promise)).pipe(Stream.concat(Stream.never)),
    );
    // An earlier pinned chat can keep the previous subscription alive for five minutes.
    appAtomRegistry.refresh(
      serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
    );
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(page.getByText("正在上传，传完告诉你。")).toBeVisible();
    const toggle = document.querySelector<HTMLButtonElement>("[data-manager-activity-toggle]");
    const terminalToggle = document.querySelector('[aria-label="切换终端抽屉"]');
    expect(Boolean(terminalToggle)).toBe(mode === "ordinary");
    if (mode === "ordinary") {
      expect(toggle).toBeNull();
      expect(document.querySelector("[data-manager-chat]")).toBeNull();

      return;
    }
    const bubble = document.querySelector<HTMLElement>(
      "[data-manager-chat] [data-message-role=assistant] [data-thread-find-text]",
    )!;
    expect(bubble).toBeTruthy();
    const bubbleStyle = getComputedStyle(bubble);
    expect(bubbleStyle.borderRadius).toBe("20px");
    expect(bubbleStyle.padding).toBe("11px 15px");
    expect(bubbleStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    const avatar = (role: "assistant" | "user") =>
      document.querySelector<HTMLElement>(`[data-manager-chat] [data-chat-avatar="${role}"]`);
    expect(avatar("assistant")?.querySelector("[data-guagua-avatar]")).toBeTruthy();
    expect(avatar("user")).toBeTruthy();
    if (mode === "legacy") {
      expect(toggle).toBeNull();
      return;
    }
    expect(toggle).toBeTruthy();
    expect(document.querySelector("[data-thread-details-panel=inline]")).toBeNull();
    expect(document.querySelector('[data-manager-activity][aria-label="工作"]')).toBeTruthy();
    expect(document.querySelector("[data-manager-activity] h2")).toBeNull();
    const send = async (payload: typeof result) =>
      act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload }));
    await userEvent.click(editor);
    // Plain conversation, even text that mentions work, cannot synthesize an acknowledgment.
    expect(document.querySelectorAll("[data-manager-receipt]")).toHaveLength(0);
    await send(notice("build", "running", "正在上传安装包\n长任务的详细步骤", 36));
    await vi.waitFor(() =>
      expect(document.querySelector('[data-manager-receipt="running"]')).toBeTruthy(),
    );
    const firstReceipt = document.querySelector("[data-manager-receipt]")!;
    expect(firstReceipt.textContent).toContain("正在上传安装包");
    expect(firstReceipt.textContent).not.toContain("详细步骤");
    expect(firstReceipt.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelectorAll("[data-manager-receipt]")).toHaveLength(1);
    expect(document.querySelector("[data-manager-receipt=completed]")).toBeNull();
    await send(result);
    await send(result);
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-manager-receipt="completed"]')).toHaveLength(1),
    );
    expect(document.querySelectorAll("[data-manager-receipt]")).toHaveLength(1);
    expect(document.querySelector("[data-manager-receipt]")).toBe(firstReceipt);
    expect(document.querySelector('[data-manager-receipt="completed"]')!.textContent).toContain(
      "动态开场安装包已上传",
    );
    const details = document.querySelector<HTMLButtonElement>("[data-manager-receipt] button")!;
    expect(document.querySelector(".messages-timeline-scroll")!.textContent).not.toContain(
      "433cad55f5",
    );
    await act(() => details.click());
    expect(document.querySelector(".messages-timeline-scroll")!.textContent).toContain(
      "433cad55f5",
    );
    await act(() => details.click());
    await send(notice("review", "approval_pending", "真机联验需要确认目标设备", 37));
    await vi.waitFor(() =>
      expect(document.querySelector('[data-manager-receipt="approval_pending"]')).toBeTruthy(),
    );
    expect(subscribeTodos).toHaveBeenCalled();
    const rail = document.querySelector("[data-manager-activity]")!;
    const todos = (group: string) => rail.querySelector('[data-manager-todos="' + group + '"]');
    await vi.waitFor(() => expect(todos("working")?.textContent).toContain("正在验证"));
    expect(todos("decision")).toBeNull();
    expect(todos("waiting")?.querySelector("button")?.textContent).toContain("1 项需你处理");
    expect(todos("waiting")?.querySelectorAll("[data-work-phase=decision]")).toHaveLength(1);
    expect(todos("waiting")?.textContent).toContain("真机联验");
    expect(rail.querySelectorAll("[aria-pressed]")).toHaveLength(0);
    const card = todos("working")!.querySelector("li")!;
    expect(card.textContent).not.toContain("T270");
    expect(card.querySelector("[data-work-project]")?.textContent).toBe("z3-code");
    expect(card.querySelector("[data-work-title]")?.textContent).toBe("验证后台任务切换分组");
    const workHeading = todos("working")!.querySelector("button")!;
    const logToggle = rail.querySelector<HTMLButtonElement>("[data-work-log] > button")!;
    const fontSize = (node: Element) => Number.parseFloat(getComputedStyle(node).fontSize);
    expect(fontSize(workHeading.querySelector("span")!)).toBeGreaterThan(
      fontSize(card.querySelector("[data-work-title]")!),
    );
    expect(logToggle.getBoundingClientRect().width).toBe(workHeading.getBoundingClientRect().width);
    expect(logToggle.getAttribute("aria-expanded")).toBe("false");
    expect(card.textContent).not.toContain(progress);
    await act(() => card.querySelector("button")!.click());
    expect(card.textContent).toContain(progress);
    expect(card.textContent).toContain("引用");
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    await vi.waitFor(() => {
      expect(avatar("assistant")?.checkVisibility()).toBe(true);
      expect(avatar("user")?.checkVisibility()).toBe(true);
      const left = avatar("assistant")!.getBoundingClientRect();
      const right = avatar("user")!.getBoundingClientRect();
      expect(left.width).toBeGreaterThan(0);
      expect(right.width).toBeGreaterThan(0);
      expect(left.right).toBeLessThan(right.left);
    });
    await act(() => update.resolve());
    await vi.waitFor(() =>
      expect(todos("waiting")?.querySelector("button")?.lastElementChild?.textContent).toBe("2"),
    );
    await vi.waitFor(() => expect(todos("working")?.querySelector("li")).toBeNull());
    expect(todos("working")?.querySelector("button")?.textContent).toBe("进行中0");
    const waitToggle = todos("waiting")!.querySelector("button")!;
    expect(waitToggle.textContent).not.toContain("等待回复");
    const headings = [
      todos("working")!.querySelector("button > span")!,
      waitToggle.querySelector("span")!,
      document.querySelector("[data-work-results] > button > span")!,
    ];
    expect(new Set(headings.map((heading) => getComputedStyle(heading).color)).size).toBe(3);
    expect(waitToggle.getAttribute("aria-expanded")).toBe("true");
    expect(todos("waiting")?.querySelectorAll("[data-work-phase]")).toHaveLength(2);
    expect(
      todos("waiting")?.querySelector("[data-work-phase=waiting] [data-work-status]")?.textContent,
    ).toBe("等待中 · 等待回复");
    const showActivity = () =>
      act(() => document.querySelector<HTMLButtonElement>("[data-work-log] > button")!.click());
    await showActivity();
    expect(logToggle.getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => expect(document.querySelectorAll("[data-work-log] li")).toHaveLength(2));
    const scroller = document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    scroller.scrollTop = scroller.scrollHeight;
    await vi.waitFor(() => {
      scroller.scrollTop = scroller.scrollHeight;
      expect(
        document.querySelector("[data-manager-receipt=approval_pending]")!.getBoundingClientRect()
          .bottom,
      ).toBeLessThan(editor.element().getBoundingClientRect().top);
    });

    const completed = Array.from(
      document.querySelectorAll<HTMLElement>("[data-work-log] details"),
    ).find((item) => item.textContent?.includes("动态开场安装包已上传"))!;
    await act(() => completed.querySelector("summary")!.click());
    await vi.waitFor(() => expect(completed.querySelector("button")?.checkVisibility()).toBe(true));
    await act(() => completed.querySelector("summary")!.click());
    await page.viewport(800, 900);
    await vi.waitFor(() =>
      expect(
        document.querySelector("[data-manager-activity]")!.getBoundingClientRect().bottom,
      ).toBeLessThan(editor.element().getBoundingClientRect().top),
    );

    const drawer = document.querySelector<HTMLElement>("[data-manager-activity]")!;
    expect(getComputedStyle(drawer).borderBottomWidth).toBe("1px");
    expect(getComputedStyle(drawer).borderBottomLeftRadius).toBe("12px");
    const backdrop = document.querySelector<HTMLElement>("[data-manager-backdrop]")!;
    const bounds = backdrop.getBoundingClientRect();
    expect(document.elementFromPoint(bounds.left + 12, bounds.top + 80)).toBe(backdrop);
    await act(() => backdrop.click());
    expect(document.querySelector("[data-manager-activity]")).toBeNull();
    await page.viewport(1440, 900);
    await act(() => toggle!.click());
    expect(document.querySelector("[data-manager-activity]")?.textContent).not.toContain(
      "https://github.com/",
    );
    await vi.waitFor(() =>
      expect(document.querySelector('[data-manager-todos="waiting"] li')).toBeTruthy(),
    );
    expect(document.querySelector('[data-manager-todos="waiting"]')?.textContent).toContain(
      "真机联验",
    );
    await act(() => toggle!.click());
    expect(document.querySelector("[data-manager-activity]")).toBeNull();

    await userEvent.click(editor);
    await insertText("先保留这份草稿");
    const focus = document.activeElement;
    expect(editor.element().contains(focus)).toBe(true);
    await new Promise<void>((resolve) => {
      scroller.addEventListener("scrollend", () => resolve(), { once: true });
      scroller.scrollTop = Math.floor(scroller.scrollTop / 2);
    });
    expect(scroller.scrollTop).toBeGreaterThan(0);
    expect(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop).toBeGreaterThan(500);
    // scrollend can precede measurement of the newly mounted history rows.
    // Require stable list geometry before replaying receipts.
    let previousGeometry: number[] | undefined;
    const offset = await vi.waitFor(() => {
      const geometry = [scroller.scrollTop, scroller.scrollHeight];
      const previous = previousGeometry;
      previousGeometry = geometry;
      expect(geometry).toEqual(previous);
      return scroller.scrollTop;
    });
    const streamed = assistantItem(
      history.id,
      runId,
      history.id + "-assistant-17",
      35,
      "正在上传，传完告诉你。另一个问题还在处理。",
      true,
    );
    await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload: streamed }));
    const terminal = notice("review", "completed", "设备已确认", 37);
    await send(terminal);
    await insertText("，继续输入");
    await send(terminal);
    expect(document.activeElement).toBe(focus);
    expect(editor.element().textContent).toContain("先保留这份草稿，继续输入");
    await send(notice("more", "completed", "回归已完成", 38));
    await vi.waitFor(() =>
      expect(
        appAtomRegistry
          .get(environmentThreadDetails.quietThreadAtom(scopeThreadRef(ENVIRONMENT_ID, history.id)))
          ?.projection.visibleTurnItems.at(-1)?.item.id,
      ).toBe("more"),
    );
    expect(document.querySelector("[data-manager-activity]")).toBeNull();
    expect(document.activeElement).toBe(focus);
    expect(editor.element().textContent).toContain("先保留这份草稿");
    expect(scroller.scrollTop).toBeCloseTo(offset, 0);
    scroller.scrollTop = scroller.scrollHeight;
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-manager-receipt="completed"]')).toHaveLength(3),
    );
    await expect.element(page.getByText(streamed.text)).toBeVisible();
    expect(
      Array.from(document.querySelectorAll("[data-manager-receipt]")).filter((row) =>
        row.textContent?.includes("设备已确认"),
      ),
    ).toHaveLength(1);
    expect(document.activeElement).toBe(focus);
    expect(editor.element().textContent).toContain("先保留这份草稿");
    // Keep following the same streaming row when a late receipt changes status at the end.
    const distanceFromEnd = () =>
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    await vi.waitFor(() => {
      scroller.scrollTop = scroller.scrollHeight;
      expect(distanceFromEnd()).toBeLessThan(2);
    });
    await send(notice("refresh", "running", "远端复查", 39));
    await vi.waitFor(() =>
      expect(document.querySelector('[data-manager-receipt="running"]')).toBeTruthy(),
    );
    await act(() =>
      emitThreadEvent(thread.id, {
        type: "run.updated",
        payload: { ...history.runs.at(-1)!, status: "running", completedAt: null },
      }),
    );
    const continued = {
      ...streamed,
      text: streamed.text + "\n\n" + "继续核对设备。\n\n".repeat(10),
    };
    const height = scroller.scrollHeight;
    await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload: continued }));
    await vi.waitFor(() => {
      expect(scroller.scrollHeight).toBeGreaterThan(height + 100);
      expect(distanceFromEnd()).toBeLessThan(2);
    });
    expect(document.activeElement).toBe(focus);
    expect(editor.element().textContent).toContain("先保留这份草稿");
    await act(() =>
      emitThreadEvent(thread.id, {
        type: "run.updated",
        payload: history.runs.at(-1)!,
      }),
    );
    const key = "pipeline";
    const childThreadId = ThreadId.make("pipeline-child");
    const updateStage = async (progress: string, done = false) => {
      const status = done ? ("completed" as const) : ("running" as const);
      const payload = {
        ...assistantItem(history.id, runId, key, 40, ""),
        type: "subagent" as const,
        status,
        title: "修复后台任务",
        subagentId: NodeId.make(key),
        origin: "app_owned" as const,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        childThreadId,
        prompt: "Local changes",
        progress: done ? undefined : progress,
        result: done ? progress : null,
        managerCompletionReceipt: {
          source: "delegate" as const,
          parentThreadId: history.id,
          parentProjectId: projectId,
          parentRunId: runId,
          childThreadId,
          key,
          status,
          followUpOwnership: {
            index: 1,
            round: 1,
            fixing: progress === "修复中",
            runtimeMode: "approval-required" as const,
            interactionMode: "default" as const,
          },
        },
      };
      await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload }));
    };
    const pipelineRow = () =>
      Array.from(document.querySelectorAll("[data-manager-receipt]")).filter((row) =>
        row.textContent?.includes("修复后台任务"),
      );
    await act(() => toggle!.click());
    await showActivity();
    // Temporary research belongs to the same section as numbered tasks.
    const working = () => document.querySelector('[data-manager-todos="working"] > ul');
    await vi.waitFor(() => expect(working()).toBeTruthy());
    expect(working()!.querySelector('[data-work-phase="running"]')).toBeTruthy();
    await vi.waitFor(() => expect(working()?.textContent).toContain("远端复查"));
    await act(() =>
      emitThreadEvent(thread.id, {
        type: "turn-item.updated",
        payload: { ...notice("refresh", "running", "[进行中] 远端复查", 39), status: "cancelled" },
      }),
    );
    await vi.waitFor(() => {
      expect(document.querySelector('[data-manager-receipt="cancelled"]')).toBeTruthy();
      expect(working()?.textContent ?? "").not.toContain("远端复查");
    });
    const activityRows = () =>
      Array.from(document.querySelectorAll("[data-work-log] li summary")).filter((element) =>
        element.textContent?.includes("修复后台任务"),
      );
    await updateStage("编码中");
    await vi.waitFor(() => expect(activityRows()[0]?.textContent).toContain("编码中"));
    const activity = activityRows()[0];
    await vi.waitFor(() => expect(pipelineRow()).toHaveLength(1));
    const row = pipelineRow()[0]!;
    for (const stage of ["复审中", "修复中", "再次复审中"]) {
      await updateStage(stage);
      await vi.waitFor(() => expect(activityRows()[0]?.textContent).toContain(stage));
      expect(activityRows()[0]).toBe(activity);
      expect(pipelineRow()[0]).toBe(row);
      expect(document.activeElement).toBe(focus);
      expect(editor.element().textContent).toContain("先保留这份草稿");
    }
    await updateStage("复审通过", true);
    await updateStage("复审通过", true);
    await vi.waitFor(() => expect(row.getAttribute("data-manager-receipt")).toBe("completed"));
    expect(pipelineRow()).toHaveLength(1);
    await vi.waitFor(() => expect(activityRows()[0]?.textContent).toContain("复审通过"));
    expect(activityRows()).toHaveLength(1);
    await act(() => {
      for (let index = 0; index < 60; index++) {
        const payload = notice(
          "archive-" + index,
          "completed",
          "Archive " + index + "\nfull evidence",
          60 + index,
        );
        emitThreadEvent(thread.id, { type: "turn-item.updated", payload });
      }
    });
    const activityList = document.querySelector("[data-work-log]")!;
    await vi.waitFor(() => expect(activityList.textContent).toContain("Archive "));
    expect(activityList.querySelectorAll("li summary")).toHaveLength(20);
    expect(activityList.textContent).not.toContain("full evidence");
    for (const count of [40, 60, 65]) {
      await act(() =>
        (
          page.getByRole("button", { name: "显示更多", exact: true }).element() as HTMLButtonElement
        ).click(),
      );
      expect(activityList.querySelectorAll("li summary")).toHaveLength(count);
    }
    await act(() => toggle!.click());
    expect(document.activeElement).toBe(focus);
    expect(editor.element().textContent).toContain("先保留这份草稿");
    const at = "2026-12-22T09:00:00.000Z";
    const runIdForDecision = "decision";
    const decision = "选择联验设备";
    await act(() =>
      workflows.resolve({
        workflows: [],
        runs: [
          ...Array.from({ length: 5 }, (_, index) => ({
            runId: "checks-" + index,
            workflow: "guagua-pr-watch",
            version: 1,
            title: "PR #" + index,
            status: "waiting" as const,
            detail: "checks-0",
            result: null,
            pauses: 0,
            retired: false,
            resumesAt: null,
            parentRunId: null,
            parentStep: null,
            tags: [],
            startedAt: at,
            updatedAt: at,
            endedAt: null,
          })),
          {
            runId: runIdForDecision,
            workflow: "guagua-review",
            version: 1,
            title: decision,
            status: "waiting",
            detail: null,
            result: null,
            pauses: 0,
            retired: false,
            resumesAt: null,
            parentRunId: null,
            parentStep: null,
            tags: [],
            startedAt: at,
            updatedAt: at,
            endedAt: null,
          },
        ],
        questions: [
          {
            runId: runIdForDecision,
            name: "device",
            kind: "danger",
            askedAt: at,
            thread: null,
            request: { title: decision, choices: ["Pixel 6", "Pixel 7"] },
          },
        ],
      }),
    );
    const prompt = await vi.waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>("[data-manager-pending]");
      expect(button?.textContent).toContain(decision);
      expect(button?.textContent).toContain("1");
      return button!;
    });
    expect(document.querySelector("[data-manager-activity]")).toBeNull();
    expect(document.activeElement).toBe(focus);
    expect(editor.element().textContent).toContain("先保留这份草稿");
    await userEvent.click(page.elementLocator(prompt));
    expect(document.querySelector('[data-manager-activity][aria-label="工作"]')).toBeTruthy();
    expect(document.querySelector("[data-manager-activity] h2")).toBeNull();
    await expect.element(page.getByRole("button", { name: "Pixel 7" })).toBeVisible();
    expect(document.querySelector("[data-manager-pending]")).toBeNull();
    expect(
      document.querySelector('[data-manager-todos="waiting"] > button')?.textContent,
    ).toContain("需你处理");
    expect(document.querySelector("[data-manager-background]")).toBeNull();
    expect(
      document.querySelectorAll('[data-manager-todos="working"] [data-work-phase=running]'),
    ).toHaveLength(5);
    expect(working()?.textContent).toContain("PR #");
    await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
    await vi.waitFor(() =>
      expect(document.querySelector('[data-thread-find-bar] input[type="search"]')).toHaveFocus(),
    );
    await userEvent.keyboard("{Escape}");
  },
);

it("restores the manager rail and follows a quoted todo send from history", async () => {
  await page.viewport(1440, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("quote-project");
  const draft =
    "就是之前给 Android 组搭的 PR 自动审查工具，" +
    "这里有段很长的说明。".repeat(5) +
    "x".repeat(100) +
    "末尾";
  const history = threadWithHistory("quote-manager", 14);
  const manager = {
    ...history,
    projectId,
    pinned: true as const,
    items: history.items.map((item) =>
      item.type === "assistant_message"
        ? {
            ...item,
            text:
              item.ordinal === 25
                ? "回复如下\n\n```text\n" + draft + "\n```\n\n这是下一段。"
                : item.ordinal === 27
                  ? "收到。"
                  : item.text,
          }
        : item,
    ),
  };
  const other = threadWithHistory("other-chat", 1);
  using _environment = installFakeEnvironment([manager, other], {
    acceptCommands: true,
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
  });
  const todo = {
    group: "decision" as const,
    id: "T260",
    title: "【Z3 Code】恢复服务：确认两个实例",
    status: "等待确认",
    threadId: other.id,
  };
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.make({ items: [todo] }).pipe(Stream.concat(Stream.never)),
  );
  appAtomRegistry.refresh(
    serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    wordWrap: false,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const route = `/${ENVIRONMENT_ID}/${manager.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [route] }));
  await router.load();
  await using app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const quote = page.getByRole("button", { name: "引用", exact: true });
  await expect.element(quote).toBeVisible();
  const rail = () => document.querySelector("[data-manager-activity]");
  const toggle = () =>
    page.elementLocator(document.querySelector("[data-manager-activity-toggle]")!).click();
  const roundTrip = async () => {
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText("Answer 0 for other-chat.")).toBeVisible();
    expect(rail()).toBeNull();
    await router.navigate({ to: route });
    await vi.waitFor(() =>
      expect(document.querySelector("[data-manager-activity-toggle]")).toBeTruthy(),
    );
  };
  await toggle();
  await roundTrip();
  expect(rail()).toBeNull();
  await app.unmount();
  await using closed = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  await vi.waitFor(() =>
    expect(document.querySelector("[data-manager-activity-toggle]")).toBeTruthy(),
  );
  expect(rail()).toBeNull();
  await toggle();
  await roundTrip();
  await expect.element(quote).toBeVisible();
  await closed.unmount();
  await using _remounted = await render(<AppRoot router={router} />, {
    router: false,
    locale: "zh",
  });
  await expect.element(quote).toBeVisible();
  const code = await vi.waitFor(() => {
    const pre = document.querySelector<HTMLElement>("[data-manager-chat] .chat-markdown-shiki pre");
    expect(pre?.textContent?.trimEnd()).toBe(draft);
    return pre!;
  });
  const wide = code.closest<HTMLElement>("[data-thread-find-text]")!;
  const short = page
    .getByText("收到。", { exact: true })
    .element()
    .closest<HTMLElement>("[data-thread-find-text]")!;
  const user = document.querySelector<HTMLElement>(
    "[data-manager-chat] [data-user-message-bubble].bg-message",
  )!;
  expect(code.scrollWidth).toBeLessThanOrEqual(code.clientWidth);
  await expect.element(page.getByText("这是下一段。")).toBeVisible();
  expect(wide.clientWidth).toBeGreaterThan(short.clientWidth);
  for (const node of [short, wide, user]) expect(getComputedStyle(node).borderRadius).toBe("20px");
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await page.getByRole("button", { name: "复制代码", exact: true }).click();
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith(draft));
  await page.getByRole("button", { name: "取消自动换行" }).click();
  expect(code.scrollWidth).toBeGreaterThan(code.clientWidth);
  await page.getByRole("button", { name: "自动换行", exact: true }).click();
  expect(code.scrollWidth).toBeLessThanOrEqual(code.clientWidth);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("请处理");
  await quote.click();
  const banner = () => document.querySelector('[data-composer-banner-id="guagua-card-quote"]');
  await vi.waitFor(() => expect(banner()?.textContent).toContain("Z3 Code · 恢复服务"));
  await expect.element(editor).toHaveFocus();
  expect(document.querySelector('[data-manager-task="T260"]')?.textContent).toContain("T260");
  expect(document.querySelector("[data-manager-chat]")?.textContent).not.toContain("T260");
  expect(banner()?.textContent ?? "").not.toContain("T260");
  await page.getByRole("button", { name: "移除引用卡片" }).click();
  expect(banner()).toBeNull();
  await expect.element(editor).toHaveTextContent("请处理");
  await quote.click();
  await expect.element(editor).toHaveFocus();
  await insertText("这件事");
  const viewport = document.querySelector<HTMLElement>(
    "[data-manager-chat] .messages-timeline-scroll",
  )!;
  const gap = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x: 650,
    y: 380,
    deltaX: 0,
    deltaY: -1200,
  });
  await vi.waitFor(() => expect(gap()).toBeGreaterThan(800));
  await userEvent.keyboard("{Enter}");
  const sent = await vi.waitFor(() => {
    const command = dispatchedCommands().find((item) => item.type === "message.dispatch");
    expect(command).toBeDefined();
    return command!;
  });
  expect(sent.threadId).toBe(manager.id);
  expect(sent.text).toContain("请处理这件事");
  expect(sent.text).not.toContain(todo.id);
  const projected = projectComposerContextForProvider({
    text: sent.text,
    records: sent.context!.records,
  });
  expect(projected).toContain(
    JSON.stringify({ ...todo, title: "恢复服务：确认两个实例", project: "Z3 Code" }),
  );
  await vi.waitFor(() => expect(banner()).toBeNull());
  expect(document.querySelector('[data-manager-task="T260"]')?.textContent).toContain("T260");
  expect(document.querySelector("[data-manager-chat]")?.textContent).not.toContain("T260");
  expect(banner()?.textContent ?? "").not.toContain("T260");
  await vi.waitFor(() => expect(gap()).toBeLessThan(2));
  const run = runningRun(manager.id, "new-reply", 15, sent.messageId);
  await act(() => emitThreadEvent(manager.id, { type: "run.updated", payload: run }));
  const reply = assistantItem(manager.id, run.id, "new-reply-output", 29, "开始处理。", true);
  await act(() => emitThreadEvent(manager.id, { type: "turn-item.updated", payload: reply }));
  await expect.element(page.getByText(reply.text)).toBeVisible();
  const height = viewport.scrollHeight;
  await act(() =>
    emitThreadEvent(manager.id, {
      type: "turn-item.updated",
      payload: { ...reply, text: reply.text + "\n\n继续处理。".repeat(22) },
    }),
  );
  await vi.waitFor(() => {
    expect(viewport.scrollHeight).toBeGreaterThan(height + 300);
    expect(gap()).toBeLessThan(2);
  });
});

it("shows human titles on replayed pipeline receipts without losing stage details", async () => {
  await page.viewport(1440, 900);
  const projectId = ProjectId.make("dot-title");
  const thread = {
    ...threadWithHistory("title-manager", 2),
    projectId,
    title: "总管",
    pinned: true as const,
  };
  const renamed = {
    ...threadWithHistory("renamed-child", 1),
    providerSubagentOf: thread.id,
    projectId,
    title: "更新排队提示",
  };
  using _environment = installFakeEnvironment([thread, renamed], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: { projectId, threadId: thread.id, silentReceipts: true },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const runId = thread.runs.at(-1)!.id;
  const unknown = ThreadId.make("pipeline-child");
  const pipelinePrompt = "@pipeline implement,verify\n" + "仅改排队文案，保留其他行为。".repeat(10);
  const updateStage = async (progress: string, title: string | null, childThreadId = unknown) => {
    const key = "pipeline-" + childThreadId;
    const status = "running" as const;
    const payload = {
      ...assistantItem(thread.id, runId, key, childThreadId === unknown ? 4 : 5, ""),
      type: "subagent" as const,
      status,
      title,
      subagentId: NodeId.make(key),
      origin: "app_owned" as const,
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId,
      prompt: pipelinePrompt,
      progress,
      result: null,
      managerCompletionReceipt: {
        source: "delegate" as const,
        parentThreadId: thread.id,
        parentProjectId: projectId,
        parentRunId: runId,
        childThreadId,
        key,
        status,
        followUpOwnership: {
          index: 1,
          round: 1,
          fixing: progress === "修复中",
          runtimeMode: "approval-required" as const,
          interactionMode: "default" as const,
        },
      },
    };
    await act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload }));
  };
  const receipt = () => document.querySelector('[data-manager-receipt="running"]');
  await updateStage("编码中", pipelinePrompt.slice(0, 69) + "...");
  await vi.waitFor(() => expect(receipt()?.textContent).toContain("进行中 · 后台任务"));
  const row = receipt()!;
  await updateStage("验证中", null);
  await vi.waitFor(() => expect(receipt()?.textContent).toContain("进行中 · 后台任务"));
  await updateStage("验证中", "T403");
  await vi.waitFor(() => expect(receipt()?.textContent).toContain("进行中 · 后台任务"));
  await updateStage("验证中", "T3 Code 侧栏标题");
  await vi.waitFor(() => expect(receipt()?.textContent).toContain("进行中 · T3 Code 侧栏标题"));
  await updateStage("复审中", "Android Master 排队文案");
  await vi.waitFor(() =>
    expect(receipt()?.textContent).toContain("进行中 · Android Master 排队文案"),
  );
  expect(receipt()).toBe(row);
  await act(() => row.querySelector("button")!.click());
  await vi.waitFor(() => expect(row.textContent).toContain("复审中"));
  await updateStage("编码中", pipelinePrompt, renamed.id);
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll('[data-manager-receipt="running"]')].some((entry) =>
        entry.textContent?.includes("进行中 · 更新排队提示"),
      ),
    ).toBe(true),
  );
});

it("keeps chat focus and goal order across two background tasks and replayed outcomes", async () => {
  await page.viewport(1440, 900);
  const projectId = ProjectId.make("dot-concurrent");
  const thread = {
    ...threadWithHistory("parallel-manager", 2),
    projectId,
    title: "总管",
    pinned: true as const,
  };
  const children = [0, 1].map((index) => threadWithHistory("parallel-" + index, 1));
  using _environment = installFakeEnvironment([thread, ...children], {
    extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
    guaguaManagerIdentity: { projectId, threadId: thread.id, silentReceipts: true },
  });
  const items = ["编译", "复审"].map((title, i) => ({
    title,
    id: "T" + (101 + i),
    group: "working" as const,
    status: "进行中",
    threadId: ThreadId.make("parallel-" + i),
  }));
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.make({ items }).pipe(Stream.concat(Stream.never)),
  );
  using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ runs: [], workflows: [], questions: [] }).pipe(Stream.concat(Stream.never)),
  );
  appAtomRegistry.refresh(
    serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  appAtomRegistry.refresh(
    serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await insertText("请继续");
  const focus = document.activeElement;
  expect(editor.element().contains(focus)).toBe(true);
  const runId = thread.runs.at(-1)!.id;
  const update = (index: number, status: "running" | "completed" | "failed") => {
    const task = items[index]!;
    const payload = {
      ...assistantItem(thread.id, runId, task.id, index + 4, ""),
      status,
      type: "system_notice" as const,
      message: task.title,
      managerCompletionReceipt: {
        source: "launch" as const,
        parentThreadId: thread.id,
        parentProjectId: projectId,
        parentRunId: runId,
        key: task.id,
        childThreadId: task.threadId,
        requestedRunId: children[index]!.runs.at(-1)!.id,
        status,
      },
    };
    return act(() => emitThreadEvent(thread.id, { type: "turn-item.updated", payload }));
  };
  const receipts = () => [...document.querySelectorAll("[data-manager-receipt]")];
  const goals = () => [...document.querySelectorAll("[data-work-phase]:not([inert])")];
  await update(0, "running");
  await update(1, "running");
  await vi.waitFor(() => {
    expect(receipts()).toHaveLength(2);
    expect(goals()).toHaveLength(2);
  });
  const initial = receipts();
  await update(1, "failed");
  await insertText("，保留草稿");
  await update(0, "completed");
  await update(1, "failed");
  await update(0, "completed");
  await vi.waitFor(() => {
    expect(receipts().map((row) => row.getAttribute("data-manager-receipt"))).toEqual([
      "completed",
      "failed",
    ]);
    expect(goals()).toHaveLength(2);
    expect(
      goals().find((row) => row.getAttribute("data-work-phase") === "decision")?.textContent,
    ).toContain("复审");
  });
  expect(receipts()[0]).toBe(initial[0]);
  expect(receipts()[1]).toBe(initial[1]);
  expect(document.activeElement).toBe(focus);
  expect(editor.element().textContent).toContain("请继续，保留草稿");
});

it("archives only the confirmed manager todo from expanded details", async () => {
  await page.viewport(1440, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("dot-archive");
  const thread = {
    ...threadWithHistory("archive-manager", 2),
    projectId,
    title: "总管",
    pinned: true as const,
  };
  using _environment = installFakeEnvironment([thread], {
    extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
    guaguaManagerIdentity: { projectId, threadId: thread.id, silentReceipts: true },
  });
  let items = [258, 2580].map((revision) => ({
    group: "working" as const,
    id: "T" + revision,
    revision,
    title: "【Android】核对回归范围 " + revision,
    status: "pending",
    threadId: ThreadId.make("task-" + revision),
  }));
  const calls: string[] = [];
  let stale = true;
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.make({ items }).pipe(Stream.concat(Stream.never)),
  );
  using _archiveTodo = answerRpc(
    WS_METHODS.managerArchiveTodo,
    (input: { id: string; revision: number }) => {
      calls.push(input.id);
      if (stale) {
        stale = false;
        items = items.map((item) =>
          item.id === input.id ? { ...item, revision: 999, title: "Changed task" } : item,
        );
        return Effect.succeed("stale" as const);
      }
      items = items.filter((item) => item.id !== input.id || item.revision !== input.revision);
      return Effect.succeed("archived" as const);
    },
  );
  using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ runs: [], questions: [], workflows: [] }).pipe(Stream.concat(Stream.never)),
  );
  appAtomRegistry.refresh(
    serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  appAtomRegistry.refresh(
    serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const button = (id: string) =>
    document.querySelector<HTMLButtonElement>(
      '[data-work-phase]:not([inert]) [data-archive-todo="' + id + '"]',
    );
  const rows = () => document.querySelectorAll<HTMLElement>("[data-work-phase]:not([inert])");
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  const scroller = document.querySelector<HTMLElement>("[data-manager-activity] > div")!;
  expect(getComputedStyle(scroller).scrollbarWidth).toBe("none");
  expect(getComputedStyle(scroller).overflowY).toBe("auto");
  expect(scroller.querySelector("[data-archive-todo]")).toBeNull();
  const expand = async (row: HTMLElement) =>
    userEvent.click(row.querySelector<HTMLButtonElement>("button[aria-expanded=false]")!);
  await expand(rows()[0]!);
  const click = async (id: string) => userEvent.click(button(id)!);
  expect(button("T258")?.getAttribute("aria-label")).toBe("移出待办");
  await click("T258");
  expect(button("T258")?.textContent).toBe("确认移出");
  expect(calls).toEqual([]);
  await click("T258");
  await vi.waitFor(() => expect(calls).toEqual(["T258"]));
  await vi.waitFor(() => expect(rows()[0]?.textContent).toContain("Changed task"));
  if (!button("T258")) await expand(rows()[0]!);
  await click("T258");
  expect(button("T258")?.textContent).toBe("确认移出");
  await click("T258");
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  const row = rows()[0]!;
  expect(row.textContent).toContain("2580");
  expect(button("T2580")).toBeNull();
  await expand(row);
  expect(button("T2580")?.textContent).toBe("移出待办");
  expect(row.textContent).toContain("引用");
  expect(row.textContent).toContain("打开会话");
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  await click("T2580");
  await click("T2580");
  await vi.waitFor(() => expect(rows()).toHaveLength(0));
  expect(calls).toEqual(["T258", "T258", "T2580"]);
  expect(items).toEqual([]);
});

it("jumps from a bound sidebar chat to each task section and opens the execution beside the manager", async () => {
  await page.viewport(1580, 920);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("dot-jump");
  const manager = {
    ...threadWithHistory("jump-manager", 1),
    projectId,
    title: "总管",
    pinned: true as const,
  };
  const execution = { ...threadWithHistory("execution", 1), title: "验证队列交互" };
  using _environment = installFakeEnvironment([manager, execution], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
  });
  const items = [
    {
      group: "working",
      id: "T452",
      threadId: execution.id,
      title: "【Z3】防止连发截断",
      status: "正在测试",
    },
    { group: "working", id: "T453", threadId: null, title: "【Z3】验证历史", status: "排队中" },
    {
      group: "decision",
      id: "T454",
      threadId: null,
      title: "【Z3】审批安装",
      status: "等待命令审批",
    },
  ];
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.make({ items }).pipe(Stream.concat(Stream.never)),
  );
  using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ runs: [], questions: [], workflows: [] }).pipe(Stream.concat(Stream.never)),
  );
  appAtomRegistry.refresh(
    serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  appAtomRegistry.refresh(
    serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${execution.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const jump = (name: string) =>
    document.querySelector<HTMLButtonElement>(`[data-manager-jump="${name}"]`)!;
  await vi.waitFor(() => expect(jump("working")?.textContent).toBe("1 在跑"));
  expect(jump("decision").textContent).toBe("1 待拍");
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-manager-task="T452"]')?.getAttribute("data-task-phase"),
    ).toBe("running"),
  );
  await userEvent.click(jump("decision"));
  const section = (name: string) => document.querySelector(`[data-manager-todos="${name}"]`);
  await vi.waitFor(() => expect(document.activeElement).toBe(section("waiting")));
  expect(section("waiting")?.textContent).toContain("等待命令审批");
  await userEvent.click(
    document.querySelector<HTMLButtonElement>("[data-manager-activity-toggle]")!,
  );
  await vi.waitFor(() => expect(section("working")).toBeNull());
  await userEvent.click(jump("working"));
  await vi.waitFor(() => expect(document.activeElement).toBe(section("working")));
  const view = document.querySelector<HTMLButtonElement>('[data-work-destination="execution"]')!;
  expect(view.textContent).toContain("查看执行");
  await userEvent.click(view);
  await vi.waitFor(() => expect(document.body.textContent).toContain("execution: question 0"));
  expect(router.state.location.pathname).toContain(manager.id);
});

it("keeps the work panel scannable and restores external waits and outcomes after a remount", async () => {
  await page.viewport(1440, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("dot-work");
  const thread = {
    ...threadWithHistory("panel-manager", 2),
    projectId,
    title: "总管",
    pinned: true as const,
  };
  using _environment = installFakeEnvironment([thread], {
    extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
    guaguaManagerIdentity: { projectId, threadId: thread.id, silentReceipts: true },
  });
  const longProject = "Android-".repeat(10);
  const longTitle = "核对外部评审意见并保留完整说明".repeat(3);
  const longStatus = "等待评审\n" + "x".repeat(120);
  const titles = [
    "【Z3 Code】统一右栏工作面板",
    "【Android】修复输入框选区越界",
    "【Android】验证生图重试",
    "【Bot】自动刷新访问凭据",
    "【Z3 Code】验证后台回执去重",
    `【${longProject}】${longTitle}`,
    "【Bot】恢复权限",
    "【Z3 Code】T3 Code 侧栏标题",
    "【Android】确认测试包",
    "【Android】审核体验修复",
    "【Bot】@pipeline implement,verify\n恢复服务",
  ];
  const items = titles.map((title, index) => ({
    group: index < 5 ? ("working" as const) : ("waiting" as const),
    id: "T" + index,
    title: title + "：保留原始约束" + "x".repeat(160),
    status: index === 4 ? "排队中" : index < 5 ? "正在验证" : index === 5 ? longStatus : "等待评审",
    threadId: null,
  }));
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.make({ items }).pipe(Stream.concat(Stream.never)),
  );
  using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ runs: [], questions: [], workflows: [] }).pipe(Stream.concat(Stream.never)),
  );
  appAtomRegistry.refresh(
    serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  vi.setSystemTime("2026-12-30T12:00:00");
  using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
  const localDate = "2026-12-30";
  using _archive = answerRpc(
    WS_METHODS.projectsReadFile,
    ({ relativePath }: { relativePath: string }) =>
      Effect.succeed({
        relativePath,
        contents:
          relativePath === "memory/DONE_LOG.md"
            ? `- [x] T92 | ${localDate} | 【Z3 Code】修复回执 | 已交付\n- [x] T92 | ${localDate} | 【Z3 Code】修复回执 | 已交付\n- [x] T93 | 2000-01-01 | Last year | Done`
            : "{}",
        byteLength: 120,
        truncated: false,
      }),
  );
  appAtomRegistry.refresh(
    serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const rail = () => document.querySelector<HTMLElement>("[data-manager-activity]")!;
  const wait = () =>
    rail().querySelector<HTMLButtonElement>('[data-manager-todos="waiting"] > button')!;
  const recent = () => rail().querySelector<HTMLButtonElement>("[data-work-results] > button")!;
  await vi.waitFor(() => expect(recent()?.lastElementChild?.textContent).toBe("1"));
  expect(rail().querySelector("[data-manager-radar]")).toBeNull();
  expect(rail().querySelectorAll(":scope > div > section")).toHaveLength(5);
  expect(rail().textContent).not.toContain("Last year");
  await act(() => wait().click());
  await act(() => recent().click());
  await vi.waitFor(() => expect(rail()?.querySelectorAll("[data-work-phase]")).toHaveLength(5));
  expect(rail().querySelectorAll('[data-work-phase="queued"]')).toHaveLength(1);
  expect(wait().textContent).toBe("等待中6");
  expect(wait().textContent).not.toContain(longStatus);
  expect(rail().querySelector("h2, [data-manager-todos=decision]")).toBeNull();
  expect(rail().textContent).not.toContain("未完成");
  const working = rail().querySelector('[data-manager-todos="working"]')!;
  expect(working.querySelector("button")?.textContent).toBe("进行中5");
  expect(working.querySelectorAll("[data-work-phase]")).toHaveLength(5);
  expect(working.nextElementSibling).toBe(wait().parentElement);
  expect(wait().parentElement?.nextElementSibling).toBe(
    rail().querySelector("[data-manager-linear]"),
  );
  expect(wait().lastElementChild?.textContent).toBe("6");
  expect(recent().getAttribute("aria-expanded")).toBe("false");
  expect(wait().getAttribute("aria-expanded")).toBe("false");
  await vi.waitFor(() => expect(recent().textContent).toContain("1"));
  expect(recent().getBoundingClientRect().bottom).toBeLessThan(
    rail().getBoundingClientRect().bottom,
  );
  expect(rail().textContent).not.toContain("保留原始约束");
  await act(() => wait().click());
  await act(() => recent().click());
  expect(rail().querySelectorAll('[data-work-phase="waiting"]')).toHaveLength(6);
  const waitingTitles = [
    ...rail().querySelectorAll('[data-work-phase="waiting"] [data-work-title]'),
  ].map((node) => node.textContent);
  expect(waitingTitles).toContain("后台任务");
  expect(waitingTitles).toContain("确认测试包");
  expect(waitingTitles).toContain("T3 Code 侧栏标题");
  expect(rail().textContent).not.toContain("@pipeline");
  expect(rail().querySelectorAll('[data-work-phase="done"]')).toHaveLength(1);
  expect(recent().lastElementChild?.textContent).toBe("1");
  for (const goal of rail().querySelectorAll("[data-work-phase]")) {
    expect(
      goal.querySelectorAll("[data-work-project], [data-work-title], [data-work-status]"),
    ).toHaveLength(3);
  }
  await app.unmount();
  await using _remount = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  await vi.waitFor(() =>
    expect(rail()?.querySelectorAll('[data-work-phase="waiting"]')).toHaveLength(6),
  );
  await vi.waitFor(() =>
    expect(rail()?.querySelectorAll('[data-work-phase="done"]')).toHaveLength(1),
  );
  await page.viewport(740, 800);
  const card = rail().querySelector('[data-work-phase="waiting"]')!;
  const project = card.querySelector<HTMLElement>("[data-work-project]")!;
  const title = card.querySelector<HTMLElement>("[data-work-title]")!;
  const status = card.querySelector<HTMLElement>("[data-work-status]")!;
  expect(project.textContent).toBe(longProject);
  expect(title.textContent).toBe(longTitle);
  expect(status.textContent).toContain(longStatus);
  expect(title.getBoundingClientRect().top).toBe(project.getBoundingClientRect().top);
  expect(status.getBoundingClientRect().top - title.getBoundingClientRect().bottom).toBe(4);
  await userEvent.hover(project);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(longProject),
  );
  expect(getComputedStyle(project).textOverflow).toBe("ellipsis");
  expect(project.scrollWidth).toBeGreaterThan(project.clientWidth);
  expect(title.clientHeight).toBeGreaterThan(parseFloat(getComputedStyle(title).lineHeight));
  expect(title.scrollHeight).toBeLessThanOrEqual(title.clientHeight);
  expect(getComputedStyle(status).webkitLineClamp).toBe("2");
  expect(status.clientHeight).toBe(2 * parseFloat(getComputedStyle(status).lineHeight));
  expect(status.scrollHeight).toBeGreaterThan(status.clientHeight);
  for (const line of [title, status]) {
    expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth);
  }
  await act(() =>
    rail().querySelector<HTMLButtonElement>('[data-work-phase="running"] button')!.click(),
  );
  expect(rail().textContent).toContain("保留原始约束");
  for (const node of [rail(), ...rail().querySelectorAll<HTMLElement>("[data-work-phase]")]) {
    expect(node.scrollWidth).toBeLessThanOrEqual(node.clientWidth);
  }
});

it("sorts ledger tasks, Feishu and Linear into their own sections and writes each action back", async () => {
  await page.viewport(1440, 1400);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const errors = vi.spyOn(console, "error");
  const choice = "维持旧设计（重开停顶部），回复 QA 确认关闭";
  const projectId = ProjectId.make("dot-ledger");
  const thread = {
    ...threadWithHistory("ledger-manager", 2),
    projectId,
    title: "总管",
    pinned: true as const,
  };
  const child = { ...threadWithHistory("ledger-child", 1), title: "聚合模式重连" };
  using _environment = installFakeEnvironment([thread, child], {
    extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
    guaguaManagerIdentity: { projectId, threadId: thread.id, silentReceipts: true },
  });
  const ledger = {
    overdue: false,
    note: null,
    waitKind: null,
    waitFor: null,
    changedAt: null,
    question: null,
    facts: [],
  };
  const task = (id: string, group: "decision" | "working" | "waiting" | "memo", more: object) => ({
    id,
    group,
    revision: 3,
    title: `【emochi】任务 ${id}`,
    status: null,
    threadId: null,
    ledger: { ...ledger, ...more },
  });
  const waitFor = "等待明早首次真实双消息投递验收。".repeat(9);
  const checked = new Date(2026, 0, 1, 11, 31);
  const frame = (order: string[], orderRevision: number) => ({
    orderRevision,
    items: [
      task("T339", "decision", {
        phase: "question",
        question: {
          id: 7,
          text: "埋点包已出，是否提测？",
          options: [choice, "先不提"],
          recommended: choice,
        },
      }),
      ...order.map((id) =>
        task(id, "working", {
          phase: id === "T3" ? "collect" : id === "T1" ? "running" : "dispatch",
          ...(id === "T1" && {
            waitFor,
            facts: [
              {
                kind: "thread",
                ref: "ledger-running",
                state: "running",
                observedAt: checked.toISOString(),
                stale: false,
                title: null,
                url: null,
              },
            ],
          }),
        }),
      ),
      task("T342", "waiting", {
        phase: "waiting",
        note: "CI 运行中",
        waitFor,
        changedAt: "2026-12-25T11:18:22.808Z",
        facts: [
          {
            kind: "pr",
            ref: "flowgpt/emochi-android#2318",
            state: "review",
            title: "fix",
            url: "https://github.com/FlowGPT/emochi-android/pull/2318",
            observedAt: "2026-12-25T11:18:22.808Z",
            stale: false,
          },
        ],
      }),
      task("T344", "memo", { phase: "memo" }),
    ],
    linear: [
      ["APP-1", true, "bounced"],
      ["APP-2", false, "assigned"],
    ].map(([key, urgent, kind]) => ({
      key,
      urgent,
      kind,
      title: `工单 ${String(key)}`,
      url: "https://linear.app/x/issue/" + String(key),
      status: "In Progress",
      priority: 3,
      detail: "",
      changedAt: "2026-12-25T11:00:00.000Z",
      stale: false,
    })),
  });
  let current = frame(["T1", "T2", "T3"], 0);
  let upcoming = Promise.withResolvers<ReturnType<typeof frame>>();
  const publish = (next: ReturnType<typeof frame>) => {
    const { resolve } = upcoming;
    current = next;
    upcoming = Promise.withResolvers();
    resolve(next);
  };
  async function* frames() {
    yield current;
    for (;;) yield await upcoming.promise;
  }
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.fromAsyncIterable(frames(), (cause) => new Error("frames ended", { cause })),
  );
  const calls: Array<Record<string, unknown>> = [];
  let status = "ok";
  using _update = answerRpc(WS_METHODS.managerUpdateLedger, (input: Record<string, unknown>) => {
    calls.push(input);
    return Effect.succeed(
      input.action === "reorder" && status === "ok"
        ? { status, orderRevision: Number(input.orderRevision) + 1 }
        : { status },
    );
  });
  const message = (index: number, urgency: string) => ({
    runId: "feishu-" + index,
    name: "decide-0",
    kind: "danger",
    askedAt: `2026-12-25T10:0${index}:00.000Z`,
    thread: null,
    request: {
      title: "私聊 · 同事 " + index,
      choices: ["暂不回复"],
      data: {
        guaguaCardKind: "feishu",
        topicKey: "topic-" + index,
        summary: "消息 " + index,
        quote: "原文 " + index,
        urgency,
      },
    },
  });
  using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({
      runs: [],
      workflows: [],
      questions: [message(1, "P1"), message(2, "P1"), message(3, "P1"), message(4, "P0")],
    }).pipe(Stream.concat(Stream.never)),
  );
  appAtomRegistry.refresh(
    serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  appAtomRegistry.refresh(
    serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const rail = () => document.querySelector<HTMLElement>("[data-manager-activity]")!;
  const find = (selector: string) => rail().querySelector<HTMLElement>(selector)!;
  const row = (id: string) =>
    [...rail().querySelectorAll<HTMLElement>("[data-work-phase]:not([inert])")].find(
      (node) => node.querySelector("[data-work-title]")?.textContent === "任务 " + id,
    )!;
  const order = () =>
    [...find('[data-manager-todos="working"]').querySelectorAll("[data-work-title]")].map((node) =>
      node.textContent!.replace("任务 ", ""),
    );
  await vi.waitFor(() => expect(order()).toEqual(["T1", "T2", "T3"]));
  await vi.waitFor(() => expect(rail().querySelectorAll("[data-topic-key]")).toHaveLength(3));

  const waiting = find('[data-manager-todos="waiting"]');
  const radar = find("[data-manager-radar]");
  const linear = find("[data-manager-linear]");
  const toggles = () => [
    ...rail().querySelectorAll<HTMLButtonElement>(":scope > div > section > button"),
  ];
  expect(toggles().map((button) => button.querySelector("span")?.textContent)).toEqual([
    "飞书消息",
    "进行中",
    "等待中",
    "Linear 动态",
    "备忘",
    "已完成",
  ]);
  for (const button of toggles()) {
    const labelStyle = getComputedStyle(button.querySelector("span")!);
    expect(labelStyle.fontSize).toBe("13px");
    expect(labelStyle.fontWeight).toBe("600");
    expect(labelStyle.lineHeight).toBe("18px");
    expect(getComputedStyle(button.lastElementChild!).fontSize).toBe("11px");
  }
  expect(getComputedStyle(find("[data-work-title]")).fontSize).toBe("12px");
  expect(
    rail().querySelector("[data-manager-todos=decision], [data-manager-background]"),
  ).toBeNull();
  expect(waiting.querySelector("button")!.textContent).toContain("2 项需你处理");
  expect(waiting.querySelector("button")!.lastElementChild?.textContent).toBe("3 项 · 1 项有变化");
  expect(waiting.textContent).toContain("原文 4");
  expect(waiting.textContent).toContain("埋点包已出，是否提测？");
  expect(
    [...waiting.querySelectorAll("[data-work-phase]")].map((node) =>
      node.getAttribute("data-work-phase"),
    ),
  ).toEqual(["decision", "waiting"]);
  for (const absent of ["任务 T344", "原文 1", "APP-1"]) {
    expect(waiting.textContent).not.toContain(absent);
  }
  expect(radar.querySelector("button")!.textContent).toBe("飞书消息3");
  expect(radar.querySelectorAll("[data-topic-key]")).toHaveLength(2);
  await act(() => radar.querySelector<HTMLButtonElement>("[data-radar-more]")!.click());
  expect(radar.querySelectorAll("[data-topic-key]")).toHaveLength(3);

  expect(linear.querySelector("button")!.textContent).toBe("Linear 动态2 项 · 1 项紧急");
  expect(linear.querySelectorAll("[data-linear-item]")).toHaveLength(2);
  await act(() => linear.querySelector("button")!.click());
  expect(linear.querySelectorAll("[data-linear-item]")).toHaveLength(0);
  await act(() => linear.querySelector("button")!.click());
  const press = (root: ParentNode, action: string) =>
    act(() =>
      root
        .querySelector<HTMLButtonElement>(`[data-ledger-action="${action}"]:not(:disabled)`)!
        .click(),
    );
  await press(find('[data-linear-item="APP-2"]'), "linear-start");
  await press(find('[data-linear-item="APP-1"]'), "linear-ignore");

  // Keep the live state and check time ahead of long waits, with notes in the details.
  await act(() => waiting.querySelector("button")!.click());
  expect(waiting.querySelector("[data-ledger-action=answer]")).toBeNull();
  await act(() => waiting.querySelector("button")!.click());
  await vi.waitFor(() =>
    expect(waiting.querySelector("button")!.lastElementChild?.textContent).toBe("3"),
  );
  const ledgerStatus = (id: string) =>
    row(id).querySelector("[data-work-status]")!.textContent?.replaceAll("\u00a0", " ");
  const checkHierarchy = (id: string) => {
    const card = row(id);
    const title = card.querySelector<HTMLElement>("[data-work-title]")!.getBoundingClientRect();
    const project = card.querySelector<HTMLElement>("[data-work-project]")!.getBoundingClientRect();
    const status = card.querySelector<HTMLElement>("[data-work-status]")!.getBoundingClientRect();
    expect(title.bottom).toBeLessThanOrEqual(status.top);
    expect(project.bottom).toBeLessThanOrEqual(status.top);
    expect(project.left).toBeGreaterThanOrEqual(title.right);
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
  };
  checkHierarchy("T1");
  checkHierarchy("T339");
  checkHierarchy("T342");
  expect(ledgerStatus("T1")).toMatch(/^正在执行 · 上次核对 .*11:31$/);
  expect(row("T1").textContent).not.toContain("等待明早");
  const runningBox = row("T1")
    .querySelector<HTMLElement>("[data-work-status]")!
    .getBoundingClientRect();
  const view = row("T1")
    .querySelector<HTMLElement>("[data-work-destination]")!
    .getBoundingClientRect();
  expect(view.left).toBeGreaterThanOrEqual(runningBox.right);
  expect(view.top + view.height / 2).toBeCloseTo(runningBox.top + runningBox.height / 2, 0);
  const detail = row("T342").querySelector<HTMLElement>("[data-work-status]")!;
  expect(ledgerStatus("T342")).toMatch(/^等待中 · PR #2318 待审查 · 上次核对 .*\d\d:\d\d · /);
  expect(detail.textContent?.endsWith(waitFor)).toBe(true);
  await userEvent.hover(detail);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      detail.textContent,
    ),
  );
  expect(detail.scrollHeight).toBeGreaterThan(detail.clientHeight);
  expect(detail.clientHeight).toBe(2 * parseFloat(getComputedStyle(detail).lineHeight));
  await act(() => row("T342").querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  expect(row("T342").textContent).toContain("CI 运行中");
  expect(ledgerStatus("T3")).toBe("结果已回，待收口 · 上次核对 --:--");
  expect(ledgerStatus("T2")).toBe("状态未核对 · 上次核对 --:--");

  // An answer takes two presses, and an open question blocks closing the task.
  const option = waiting.querySelector<HTMLButtonElement>('[data-ledger-action="answer"]')!;
  const checkOption = () => {
    const card = row("T339");
    const box = option.getBoundingClientRect();
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    expect(box.right).toBeLessThanOrEqual(card.getBoundingClientRect().right);
    expect(option.scrollWidth).toBeLessThanOrEqual(option.clientWidth);
    expect(box.height).toBeGreaterThan(2 * parseFloat(getComputedStyle(option).lineHeight));
  };
  const card = row("T339");
  const title = card.querySelector<HTMLElement>("[data-work-title]")!.getBoundingClientRect();
  const project = card.querySelector<HTMLElement>("[data-work-project]")!.getBoundingClientRect();
  const quote = [...card.querySelectorAll("button")].find(
    (button) => button.textContent === "引用",
  )!;
  expect(quote.getBoundingClientRect().top).toBeGreaterThanOrEqual(title.bottom);
  expect(project.top).toBeCloseTo(title.top, 0);
  expect(title.left).toBeCloseTo(option.getBoundingClientRect().left, 0);
  expect(project.right).toBeLessThanOrEqual(option.getBoundingClientRect().right);
  expect(option.getAttribute("aria-label")).toBe(`${choice}（推荐）`);
  expect(option.textContent).toBe(`推荐${choice}`);
  checkOption();
  await act(() => option.click());
  expect(option.textContent).toBe(`确认：${choice}`);
  checkOption();
  await act(() => option.click());
  await act(() => row("T339").querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  expect(
    row("T339").querySelector<HTMLButtonElement>('[data-ledger-action="done"]')!.disabled,
  ).toBe(true);

  // Three endings stay three actions.
  await act(() => row("T3").querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  const actions = [...row("T3").querySelectorAll("[data-ledger-action]")];
  expect(actions.map((node) => node.textContent)).toEqual(["完成", "收进备忘", "不做了"]);
  await press(row("T3"), "done");
  await press(row("T3"), "done");
  await act(() => find('[data-manager-todos="memo"] > button').click());
  checkHierarchy("T344");
  await act(() => row("T344").querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  await press(row("T344"), "start");
  await vi.waitFor(() => expect(calls).toHaveLength(5));
  expect(calls).toEqual([
    { action: "linear", key: "APP-2", decision: "start" },
    { action: "linear", key: "APP-1", decision: "ignore" },
    { action: "answer", id: "T339", revision: 3, questionId: 7, choice },
    { action: "done", id: "T3", revision: 3 },
    { action: "start", id: "T344", revision: 3 },
  ]);
  await act(() => row("T3").querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());

  // Dragging the last row to the top, by its number.
  calls.length = 0;
  const grip = (id: string) => row(id).querySelector<HTMLElement>("[data-work-order]")!;
  expect(["T1", "T2", "T3"].map((id) => grip(id).textContent)).toEqual(["1", "2", "3"]);
  row("T2").scrollIntoView({ block: "center" });
  const center = (node: HTMLElement) => {
    const box = node.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + 8 };
  };
  // Raw pointer input bypasses the browser locator's hit testing. Wait until the drawer
  // has scrolled both handles into view before taking the coordinates for the drag.
  const { from, to } = await vi.waitFor(() => {
    const hit = (id: string) => {
      const handle = grip(id);
      const point = center(handle);
      expect(handle.contains(document.elementFromPoint(point.x, point.y))).toBe(true);
      return point;
    };
    return { from: hit("T3"), to: hit("T1") };
  });
  const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", y: number) =>
    cdp().send("Input.dispatchMouseEvent", {
      type,
      x: from.x,
      y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  await mouse("mousePressed", from.y);
  // The first move activates the sensor. Wait for the lifted card before crossing the other rows.
  await mouse("mouseMoved", from.y + (to.y - from.y) * 0.1);
  await vi.waitFor(() => expect(getComputedStyle(row("T3")).zIndex).toBe("10"));
  for (const part of [0.4, 0.7, 1]) await mouse("mouseMoved", from.y + (to.y - from.y) * part);
  await vi.waitFor(() => expect(row("T1").style.transform).not.toBe(""));
  await mouse("mouseMoved", to.y - 2);
  await mouse("mouseReleased", to.y - 2);
  await vi.waitFor(() => expect(order()).toEqual(["T3", "T1", "T2"]));
  expect(calls).toEqual([{ action: "reorder", ids: ["T3", "T1", "T2"], orderRevision: 0 }]);
  await act(() => publish(frame(["T3", "T1", "T2"], 1)));
  await vi.waitFor(() => expect(grip("T3").textContent).toBe("1"));

  // The button and the keyboard move rows too, and a refused order goes back.
  // Right after a drop the drag library still swallows clicks, faster than anyone can press.
  await vi.waitFor(async () => {
    await act(() => row("T2").querySelector<HTMLButtonElement>("[data-work-to-top]")?.click());
    expect(calls[1]).toEqual({ action: "reorder", ids: ["T2", "T3", "T1"], orderRevision: 1 });
  });
  await act(() => publish(frame(["T2", "T3", "T1"], 2)));
  await vi.waitFor(() => expect(order()).toEqual(["T2", "T3", "T1"]));
  status = "stale";
  // Pressing the handle focuses it, as it does for a person.
  await userEvent.click(grip("T2"));
  expect(document.activeElement).toBe(grip("T2"));
  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2]).toEqual({ action: "reorder", ids: ["T3", "T2", "T1"], orderRevision: 2 });
  await expect.element(page.getByText("内容刚被改过，请看刷新后的列表")).toBeVisible();
  await vi.waitFor(() => expect(order()).toEqual(["T2", "T3", "T1"]));

  // A failed delegate names its project, can be ignored, and clears once its thread runs again.
  const fail = (key: string, runId: string) => {
    const run = thread.runs.at(-1)!.id;
    return act(() =>
      emitThreadEvent(thread.id, {
        type: "turn-item.updated",
        payload: {
          ...assistantItem(thread.id, run, key, 8, ""),
          status: "failed",
          type: "system_notice" as const,
          message: "[失败] API Error",
          managerCompletionReceipt: {
            source: "launch" as const,
            parentThreadId: thread.id,
            parentProjectId: projectId,
            parentRunId: run,
            key,
            childThreadId: child.id,
            requestedRunId: RunId.make(runId),
            status: "failed" as const,
          },
        },
      }),
    );
  };
  await fail("lost", "an-older-run");
  await fail("latest", child.runs.at(-1)!.id);
  await vi.waitFor(() => expect(waiting.textContent).toContain("API Error"));
  expect(waiting.querySelectorAll("[data-dismiss-failure]")).toHaveLength(1);
  expect(waiting.textContent).not.toContain("无项目");
  await page.screenshot({ path: "__screenshots__/ledger-rail.png" });
  await act(() => waiting.querySelector<HTMLButtonElement>("[data-dismiss-failure]")!.click());
  await vi.waitFor(() => expect(waiting.querySelector("[data-dismiss-failure]")).toBeNull());

  for (const node of rail().querySelectorAll<HTMLElement>("section, li")) {
    expect(node.scrollWidth).toBeLessThanOrEqual(node.clientWidth + 1);
  }
  // Each manual choice survives a remount, even with a live question.
  for (const button of toggles()) await act(() => button.click());
  const saved = toggles().map((button) => button.ariaExpanded);
  expect(saved).toEqual(["false", "false", "false", "false", "false", "false"]);
  const togglePanel = () =>
    act(() => document.querySelector<HTMLButtonElement>("[data-manager-activity-toggle]")!.click());
  await togglePanel();
  expect(rail()).toBeNull();
  await togglePanel();
  await vi.waitFor(() => expect(toggles().map((button) => button.ariaExpanded)).toEqual(saved));
  expect(rail().querySelector("[data-ledger-action=answer]")).toBeNull();
  await act(() => toggles()[2]!.click());
  expect(rail().querySelector("[data-ledger-action=answer]")).toBeTruthy();
  expect(errors.mock.calls.filter(([text]) => !/act\(/.test(String(text)))).toEqual([]);
  errors.mockRestore();
});

const rectOf = (element: Element) => element.getBoundingClientRect();
const SENT_AT = DateTime.makeUnsafe("2026-03-17T20:44:00.000Z");

type MessengerProvider = "ready" | "missing" | "pending" | "restart" | "text";

function messengerTurn(threadId: ThreadId, name: string, provider: MessengerProvider) {
  const run = runningRun(threadId, `${name}-run-0`, 1, `${name}-user-0`);
  const providerThreadId = ProviderThreadId.make(`${name}-provider`);
  const providerSessionId = ProviderSessionId.make(`${name}-session`);
  const activeAttemptId = RunAttemptId.make(`${name}-attempt`);
  const rootNodeId = NodeId.make(`${name}-root`);
  const common = {
    providerInstanceId: run.providerInstanceId,
    driver: ProviderDriverKind.make("codex"),
    createdAt: SENT_AT,
    updatedAt: SENT_AT,
  };
  return {
    runs: [{ ...run, providerThreadId, activeAttemptId, rootNodeId }],
    providerThreads: [
      {
        ...common,
        id: providerThreadId,
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "active" as const,
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        contextUsage: null,
        nativeMetadata: null,
        goal: null,
      },
    ],
    providerSessions:
      provider === "missing"
        ? []
        : [
            {
              ...common,
              id: providerSessionId,
              status: "running" as const,
              cwd: "/workspace/render",
              model: run.modelSelection.model,
              extensionStatuses: [],
              lastError: null,
              capabilities: {
                sessions: {},
                turns: {
                  supportsActiveSteering: provider !== "restart",
                  supportsInterrupt: true,
                  supportsSteeringByInterruptRestart: true,
                  supportsQueuedMessages: true,
                  activeSteeringAcceptsAttachments: provider !== "text",
                },
              } as OrchestrationV2ProviderCapabilities,
            },
          ],
    providerTurns: [
      {
        id: ProviderTurnId.make(`${name}-turn`),
        providerThreadId,
        runAttemptId: activeAttemptId,
        nodeId: rootNodeId,
        nativeTurnRef: null,
        ordinal: 1,
        status: provider === "pending" ? ("pending" as const) : ("running" as const),
        startedAt: provider === "pending" ? null : SENT_AT,
        completedAt: null,
      },
    ],
  };
}

async function openMessenger(
  name: string,
  running: boolean,
  mode: "manager" | "ordinary" = "manager",
  sendShortcut = DEFAULT_CLIENT_SETTINGS.sendShortcut,
  provider: MessengerProvider = "ready",
) {
  await page.viewport(1280, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  const projectId = ProjectId.make(`${name}-project`);
  const history = threadWithHistory(name, 1);
  const manager = {
    ...history,
    projectId,
    title: mode === "manager" ? "小米粥" : "Coding",
    pinned: true as const,
    ...(running
      ? messengerTurn(history.id, name, provider)
      : provider !== "ready"
        ? {
            ...messengerTurn(history.id, name, provider),
            runs: history.runs,
            providerTurns: [],
          }
        : {}),
    items: running ? history.items.slice(0, 1) : history.items,
  };
  const other = threadWithHistory(`${name}-other`, 1);
  const environment = installFakeEnvironment([manager, other], {
    acceptCommands: true,
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: {
      projectId,
      threadId: mode === "manager" ? manager.id : other.id,
      silentReceipts: true,
    },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sendShortcut,
    followUpBehavior: "queue",
  });
  const route = `/${ENVIRONMENT_ID}/${manager.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [route] }));
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(page.getByText(`${name}: question 0`).first()).toBeVisible();
  return {
    manager,
    other,
    router,
    route,
    [Symbol.asyncDispose]: async () => {
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
      style.remove();
    },
  };
}

const managerChat = () => document.querySelector<HTMLElement>("[data-manager-chat]")!;
/** What the chat shows, top to bottom. */
const shownInChat = () =>
  [...managerChat().querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
    .filter((row) => row.checkVisibility())
    .sort((a, b) => rectOf(a).top - rectOf(b).top)
    .map((row) => {
      if (row.dataset.timelineRowKind === "thinking") return "…";
      const text = row.querySelector("[data-user-message-bubble], [data-thread-find-text]");
      // Drop the heading for screen readers and the time on the bubble.
      return (text?.textContent ?? "")
        .trim()
        .replace(/^你/, "")
        .replace(/(\d+\/\d+ )?\d+:\d+( [AP]M)?$/, "");
    });
const receipts = () =>
  [...managerChat().querySelectorAll<HTMLElement>("[data-manager-delivery]")].map(
    (label) => label.textContent,
  );
const sendText = async (text: string) => {
  await cdp().send("Input.insertText", { text });
  await userEvent.keyboard("{Enter}");
};
const sentMessages = () =>
  dispatchedCommands().filter((command) => command.type === "message.dispatch");
/** Nothing asks for a press, and every bubble is a solid one. */
const expectNoQueue = () => {
  expect(document.querySelector("[data-thread-queue]")).toBeNull();
  expect(document.body.textContent).not.toMatch(/立即发送|仍在发送上一条|未连接：消息未发送/);
  for (const bubble of managerChat().querySelectorAll("[data-user-message-bubble]")) {
    const style = getComputedStyle(bubble);
    expect([style.opacity, style.borderStyle === "dashed"]).toEqual(["1", false]);
  }
};
const sentItem = (
  threadId: ThreadId,
  sent: { readonly messageId: MessageId; readonly text: string },
  runId: RunId,
  ordinal: number,
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: "user_message" }>> = {},
): OrchestrationV2TurnItem => ({
  ...assistantItem(threadId, runId, `item-${sent.messageId}`, ordinal, sent.text),
  id: TurnItemId.make(`item-${sent.messageId}`),
  type: "user_message",
  messageId: sent.messageId,
  attachments: [],
  inputIntent: "steer",
  createdBy: "user",
  creationSource: "web",
  startedAt: SENT_AT,
  completedAt: SENT_AT,
  updatedAt: SENT_AT,
  ...fields,
});

it("silences ledger progress and terminal replies while surfacing a durable failure once", async () => {
  await using opened = await openMessenger("ledger", false);
  const { manager } = opened;
  const reminder = { messageId: MessageId.make("ledger-trigger"), text: "[台账提醒]\n- x" };
  const internalDelivery = { origin: "ledger", visibility: "attention" } as const;
  const run = { ...runningRun(manager.id, "ledger-run", 2, reminder.messageId), internalDelivery };
  const before = shownInChat();
  await act(() => emitThreadEvent(manager.id, { type: "run.updated", payload: run }));
  const send = (payload: OrchestrationV2TurnItem) =>
    act(() => emitThreadEvent(manager.id, { type: "turn-item.updated", payload }));
  await send(
    sentItem(manager.id, reminder, run.id, 10, {
      inputIntent: "turn_start",
      createdBy: "agent",
      creationSource: "server",
    }),
  );
  const progress = assistantItem(manager.id, run.id, "progress", 11, "我核对 APP-19080 的取消记录");
  await send({ ...progress, streaming: true, status: "running" });
  expect(shownInChat()).toEqual(before);
  await send(progress);
  await send(assistantItem(manager.id, run.id, "receipt", 12, "APP-19080 已取消"));
  expect(shownInChat()).toEqual(before);
  const failure = {
    ...assistantItem(manager.id, run.id, "alert", 13, ""),
    type: "system_notice" as const,
    status: "failed" as const,
    level: "warning" as const,
    message: "[失败] 构建失败，请查看日志",
    managerCompletionReceipt: {
      source: "background" as const,
      internalDelivery,
      parentThreadId: manager.id,
      parentProjectId: manager.projectId,
      parentRunId: null,
      key: "test",
      status: "failed" as const,
    },
  };
  await send(failure);
  await send(failure);
  await vi.waitFor(() =>
    expect(managerChat().querySelectorAll('[data-manager-receipt="failed"]')).toHaveLength(1),
  );
  expect(sentMessages()).toHaveLength(0);
  expect(managerChat().textContent).not.toMatch(/台账提醒|APP-19080/);
  expect(managerChat().textContent).toContain("ledger: question 0");
  for (const [i, status] of (["completed", "completed", "running"] as const).entries()) {
    const key = "batch-" + i;
    await send({
      ...failure,
      id: TurnItemId.make(key),
      ordinal: 14 + i,
      status,
      message: "台账同步 · T45" + i + " · 1 条",
      managerCompletionReceipt: {
        ...failure.managerCompletionReceipt,
        key,
        status,
        childThreadId: ThreadId.make(key),
      },
    });
  }
  const panel = () => document.querySelector<HTMLElement>("[data-manager-activity]")!;
  if (!panel())
    await userEvent.click(
      document.querySelector<HTMLButtonElement>("[data-manager-activity-toggle]")!,
    );
  const group = () =>
    panel()?.querySelector<HTMLButtonElement>('[data-ops-group="ledger"] > button');
  await vi.waitFor(() => expect(panel()?.querySelector("[data-work-log] > button")).toBeTruthy());
  await act(() => panel().querySelector<HTMLButtonElement>("[data-work-log] > button")!.click());
  await vi.waitFor(() => expect(group()?.ariaExpanded).toBe("false"));
  expect(panel().textContent).toContain("构建失败");
  expect(panel().textContent).toContain("T452");
  expect(panel().textContent).not.toContain("T451");
  await userEvent.click(group()!);
  await vi.waitFor(() =>
    expect(panel().querySelectorAll('[data-ops-group="ledger"] li')).toHaveLength(2),
  );
  expect(panel().textContent).toContain("T451");
  const timeline = managerChat().querySelector(".messages-timeline-scroll")!;
  expect(timeline.textContent).not.toContain("台账同步");
  expect(timeline.querySelectorAll("[data-manager-receipt]")).toHaveLength(1);
});

it.each(["manager", "ordinary"] as const)(
  "fits inline SVG charts according to the %s chat layout",
  async (mode) => {
    await using opened = await openMessenger("fit-" + mode, true, mode);
    const { manager } = opened;
    if (document.querySelector("[data-manager-activity]")) {
      await page.elementLocator(document.querySelector("[data-manager-activity-toggle]")!).click();
    }
    const run = manager.runs[0]!;
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><body>
      <svg viewBox="0 0 700 210" style="display:block;width:700px;height:210px">
        <path d="M350 0V100H1V210M350 100H699V210" stroke="currentColor" fill="none"/>
      </svg>
      <svg viewBox="0 0 172 172" width="172" height="172" style="display:block">
        <circle cx="86" cy="86" r="76" fill="none" stroke="currentColor" stroke-width="16"/>
      </svg>
      <table hidden style="width:1000px"><tr><td>A</td><td>B</td></tr></table>
      <script>
        const instance = Math.random();
        const [tree, ring] = document.querySelectorAll("svg");
        function report() {
          const root = document.scrollingElement;
          const box = tree.getBoundingClientRect();
          root.scrollLeft = 9999;
          parent.postMessage({instance, width:box.width, height:box.height,
            ring:ring.getBoundingClientRect().width, client:root.clientWidth,
            scroll:root.scrollWidth, reach:root.scrollLeft,
            bar:getComputedStyle(root).scrollbarWidth, thickness:getComputedStyle(root,"::-webkit-scrollbar").height,
            thumb:getComputedStyle(root,"::-webkit-scrollbar-thumb").backgroundColor}, "*");
          root.scrollLeft = 0;
        }
        addEventListener("message", ({data}) => {
          if (data === "table") document.querySelector("table").hidden = false;
          report();
        });
        addEventListener("resize", report);
        new ResizeObserver(report).observe(tree);
      </script></body></html>`);
    using _asset = answerRpc(WS_METHODS.assetsCreateUrl, () =>
      Effect.succeed({
        relativeUrl: "data:text/html," + encodeURIComponent(html + HTML_RENDER_ESCAPE_SCRIPT),
        expiresAt: Number.MAX_SAFE_INTEGER,
      }),
    );
    const frame = () => document.querySelector<HTMLIFrameElement>('iframe[title="Tree"]');
    let size:
      | {
          instance: number;
          width: number;
          height: number;
          ring: number;
          client: number;
          scroll: number;
          reach: number;
          bar: string;
          thickness: string;
          thumb: string;
        }
      | undefined;
    const capture = (event: MessageEvent) => {
      if (event.data?.instance && event.source === frame()?.contentWindow) size = event.data;
    };
    window.addEventListener("message", capture);
    using _capture = { [Symbol.dispose]: () => window.removeEventListener("message", capture) };
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "turn-item.updated",
        payload: {
          ...assistantItem(manager.id, run.id, "tree", 1, ""),
          type: "dynamic_tool",
          toolName: "t3-code.html_render",
          input: { title: "Tree" },
          output: JSON.stringify({
            htmlRender: { attachmentId: "tree-" + mode, title: "Tree", height: 410 },
          }),
        },
      }),
    );
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "run.updated",
        payload: { ...run, status: "completed", completedAt: SENT_AT },
      }),
    );
    await vi.waitFor(() => expect(size).toBeDefined());
    const original = frame()!;
    const instance = size?.instance;
    if (mode === "ordinary") {
      expect(size?.width).toBe(700);
      expect(size?.height).toBe(210);
      expect(size?.bar).toBe("none");
      return;
    }
    const checkFit = () => {
      expect(frame()).toBe(original);
      expect(size?.instance).toBe(instance);
      expect(size?.scroll).toBe(size?.client);
      expect(size?.width).toBe(original.clientWidth - 16);
      expect(size?.height).toBeCloseTo(size!.width * 0.3, 1);
      expect(size?.ring).toBe(172);
      expect(original.clientHeight).toBe(Math.ceil(size!.height + 172 + 16));
    };
    await vi.waitFor(checkFit);
    const bubble = original.closest("[data-manager-html]")!;
    const expand = bubble.querySelector('button[aria-label="全屏打开"]')!;
    await userEvent.hover(expand);
    await userEvent.click(expand);
    await vi.waitFor(() => {
      expect(size?.width).toBe(700);
      expect(size?.height).toBe(210);
      expect(size?.instance).toBe(instance);
    });
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(checkFit);
    await page.viewport(390, 844);
    await vi.waitFor(() => {
      expect(original.clientWidth).toBeLessThan(390);
      checkFit();
    });
    original.contentWindow!.postMessage("table", "*");
    await vi.waitFor(() => {
      expect(size?.reach).toBeGreaterThanOrEqual(1000 - original.clientWidth);
      expect(bubble.scrollWidth).toBe(bubble.clientWidth);
      expect(size?.thickness).toBe("6px");
      expect(size?.thumb).toMatch(/^color\(srgb .* \/ 0.28\)$/);
    });
    const previous = getThemeSnapshot();
    const thumb = size?.thumb;
    try {
      setAppearanceMode(previous.resolvedTheme === "dark" ? "light" : "dark");
      await vi.waitFor(() => {
        expect(size?.thumb).not.toBe(thumb);
        expect(size?.thumb).toMatch(/^color\(srgb .* \/ 0.28\)$/);
      });
    } finally {
      setAppearanceMode(previous.appearanceMode);
    }
  },
);

it.each(["manager", "ordinary"] as const)(
  "lays out sandboxed inline HTML in %s chat without reloading it",
  async (mode) => {
    await using opened = await openMessenger("inline-" + mode, true, mode);
    const { manager } = opened;
    if (document.querySelector("[data-manager-activity]")) {
      await page.elementLocator(document.querySelector("[data-manager-activity-toggle]")!).click();
    }
    const run = manager.runs[0]!;
    const htmlRender = { attachmentId: "inline-chart-" + mode, title: "Chart", height: 180 };
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
      body { height: 218px }
      @media (max-width: 399px) { body { height: 260px } }
    </style></head><body>
    <svg width="1200" height="156" style="display:block">
      <circle cx="70" cy="72" r="58" fill="#3982dd"/>
      <path d="M70 72V14A58 58 0 0 1 128 72Z" fill="#2cb99b" stroke="var(--background)" stroke-width="4"/>
      <circle id="hole" cx="70" cy="72" r="32" fill="var(--background)"/>
      <path d="M148 72H1190M380 72V130H590" stroke="currentColor" fill="none"/>
      <rect x="177" y="57" width="72" height="30" fill="var(--background)"/>
      <text x="190" y="77" fill="currentColor">Branch</text>
    </svg>
    <button style="background:var(--card)">Chart</button>
    <span role="tooltip" style="background:color-mix(in srgb,var(--background) 80%,var(--foreground))">Details</span><script>
      const instance = Math.random();
      const style = selector => getComputedStyle(document.querySelector(selector));
      function report() {
        const scroller = document.scrollingElement;
        scroller.scrollLeft = 9999;
        const reach = scroller.scrollLeft;
        scroller.scrollLeft = 0;
        parent.postMessage({instance, reach, width:innerWidth,
          chartBackground:style("html").backgroundColor, body:style("body").backgroundColor,
          tooltip:style("span").backgroundColor, mask:style("#hole").fill, stroke:style("path").stroke, label:style("rect").fill,
          cardBackground:style("button").backgroundColor}, "*");
      }
      addEventListener("message", report);
      addEventListener("resize", report);
      report();
    </script></body></html>`);
    let colors:
      | {
          instance: number;
          reach: number;
          width: number;
          tooltip: string;
          mask: string;
          stroke: string;
          label: string;
          body: string;
          chartBackground: string;
          cardBackground: string;
        }
      | undefined;
    let explicitBackground: string | undefined;
    const capture = (event: MessageEvent) => {
      if (event.data?.explicitBackground) explicitBackground = event.data.explicitBackground;
      if (
        event.data?.chartBackground &&
        event.source ===
          document.querySelector<HTMLIFrameElement>('iframe[title="Chart"]')?.contentWindow
      )
        colors = event.data;
    };
    window.addEventListener("message", capture);
    using _capture = { [Symbol.dispose]: () => window.removeEventListener("message", capture) };
    const panel = injectHtmlRenderBootstrap(`<!doctype html><html style="background:#162338"><body>
      <div style="color:white;padding:16px">Summary</div>
      <script>parent.postMessage({explicitBackground:getComputedStyle(document.documentElement).backgroundColor},"*")</script>
    </body></html>`);
    using _asset = answerRpc(
      WS_METHODS.assetsCreateUrl,
      ({ resource }: { resource: { attachmentId: string } }) =>
        Effect.succeed({
          relativeUrl:
            "data:text/html," +
            encodeURIComponent(
              resource.attachmentId === "dark-panel" ? panel : html + HTML_RENDER_ESCAPE_SCRIPT,
            ),
          expiresAt: Number.MAX_SAFE_INTEGER,
        }),
    );
    const send = (payload: OrchestrationV2TurnItem) =>
      act(() => emitThreadEvent(manager.id, { type: "turn-item.updated", payload }));
    await send({
      ...assistantItem(manager.id, run.id, "page", 1, ""),
      type: "dynamic_tool",
      toolName: "t3-code.html_render",
      input: { title: htmlRender.title },
      output: JSON.stringify({ htmlRender }),
    });
    const chart = () => document.querySelector('iframe[title="Chart"]');
    await vi.waitFor(() => expect(chart()).toBeTruthy());
    const original = chart()!;
    if (mode === "manager") {
      await send({
        ...assistantItem(manager.id, run.id, "panel", 2, ""),
        type: "dynamic_tool",
        toolName: "t3-code.html_render",
        input: { title: "Panel" },
        output: JSON.stringify({
          htmlRender: { attachmentId: "dark-panel", title: "Panel", height: 100 },
        }),
      });
    }
    await send(assistantItem(manager.id, run.id, "reply", 3, "Choose a layout."));
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "run.updated",
        payload: { ...run, status: "completed", completedAt: SENT_AT },
      }),
    );
    await expect.element(page.getByText("Choose a layout.")).toBeVisible();
    await vi.waitFor(() => {
      const frames = document.querySelectorAll('iframe[title="Chart"]');
      expect(frames).toHaveLength(1);
      const frame = frames[0]!;
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
      expect(rectOf(frame).height).toBe(234);
      expect(rectOf(frame).bottom).toBeLessThanOrEqual(
        rectOf(page.getByText("Choose a layout.").element()).top,
      );
    });

    expect(chart()).toBe(original);
    await vi.waitFor(() => expect(colors).toBeDefined());
    const transparent = "rgba(0, 0, 0, 0)";
    expect(colors?.cardBackground).not.toBe(transparent);
    expect(colors?.chartBackground === transparent).toBe(mode === "manager");
    expect(getComputedStyle(original).borderRadius).toBe(mode === "ordinary" ? "0px" : "12px");
    const instance = colors?.instance;
    const chartRow = original.closest("[data-timeline-row-id]")!;
    if (mode === "ordinary") {
      expect(document.querySelector("[data-manager-chat]")).toBeNull();
      expect(chartRow.querySelector("[data-manager-html], [data-chat-avatar]")).toBeNull();
      const lane = chartRow.querySelector(".html-preview-lane")!;
      expect(getComputedStyle(lane).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(rectOf(original).width).toBeCloseTo(rectOf(lane).width - 8, 0);
      expect(rectOf(lane).width).toBeGreaterThanOrEqual(rectOf(chartRow).width);
      return;
    }
    const avatar = chartRow.querySelector('[data-chat-avatar="assistant"]')!;
    await vi.waitFor(() => expect(avatar.checkVisibility()).toBe(true));
    expect(rectOf(avatar).top).toBeLessThan(rectOf(original).top);
    expect(managerChat().querySelectorAll('[data-chat-avatar="assistant"]')).toHaveLength(1);
    const top = chartRow.querySelector("[data-manager-html]")!;
    const bottom = page.getByText("Choose a layout.").element().closest("[data-thread-find-text]")!;
    const second = document.querySelector('iframe[title="Panel"]')!;
    const middle = second.closest("[data-manager-html]")!;
    const checkBubble = () => {
      expect(colors?.instance).toBe(instance);
      expect(colors?.chartBackground).toBe(transparent);
      expect(colors?.body).toBe(transparent);
      expect(colors?.mask).toBe(getComputedStyle(top).backgroundColor);
      expect(colors?.stroke).toBe(colors?.mask);
      expect(colors?.label).toBe(colors?.mask);
      expect(colors?.tooltip).toMatch(/^color\(srgb [^/]+\)$/);
      expect(colors?.width).toBe(original.clientWidth);
      expect(colors?.reach).toBeGreaterThanOrEqual(1200 - original.clientWidth);
      expect(getComputedStyle(original).borderRadius).toBe("12px");
      expect(rectOf(original).left - rectOf(top).left).toBe(15);
      expect(rectOf(top).right - rectOf(original).right).toBe(15);
      expect(getComputedStyle(bottom).paddingTop).toBe("11px");
      expect(rectOf(top).left).toBe(rectOf(bottom).left);
      expect(rectOf(top).right).toBe(rectOf(bottom).right);
      expect(explicitBackground).toBe("rgb(22, 35, 56)");
      expect(rectOf(second).top - rectOf(original).bottom).toBeCloseTo(11, 0);
      expect(rectOf(bottom).top - rectOf(middle).bottom).toBeCloseTo(0, 0);
      expect(getComputedStyle(second).borderRadius).toBe("12px");
      expect(getComputedStyle(top).backgroundColor).toBe(getComputedStyle(bottom).backgroundColor);
      expect(getComputedStyle(top).borderBottomLeftRadius).toBe("0px");
      expect(getComputedStyle(bottom).borderTopLeftRadius).toBe("0px");
      expect(top.scrollWidth).toBe(top.clientWidth);
      expect(top.scrollHeight).toBe(top.clientHeight);
    };
    await vi.waitFor(checkBubble);
    const expand = chartRow.querySelector('button[aria-label="全屏打开"]')!;
    await userEvent.hover(expand);
    await userEvent.click(expand);
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await vi.waitFor(() => {
      expect(page.getByRole("dialog").element().querySelector("iframe")).toBe(original);
      expect(colors?.instance).toBe(instance);
      expect(colors?.chartBackground).not.toBe(transparent);
      expect(colors?.mask).toBe(colors?.chartBackground);
      expect(getComputedStyle(original).borderRadius).toBe("0px");
    });
    const expandedWidth = original.clientWidth;
    await page.getByRole("dialog").getByRole("button", { name: "放大", exact: true }).click();
    await vi.waitFor(() => {
      expect(original.clientWidth).toBeLessThan(expandedWidth);
      expect(colors?.instance).toBe(instance);
    });
    await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await vi.waitFor(checkBubble);
    const root = document.documentElement;
    const previous = getThemeSnapshot();
    using _theme = {
      [Symbol.dispose]: () => {
        setAppearanceMode(previous.appearanceMode);
      },
    };
    const background = getComputedStyle(top).backgroundColor;
    setAppearanceMode(previous.resolvedTheme === "dark" ? "light" : "dark");
    await page.viewport(390, 844);
    await vi.waitFor(() => {
      expect(chart()).toBe(original);
      expect(rectOf(original).height).toBe(276);
      expect(getComputedStyle(top).backgroundColor).not.toBe(background);
      expect(rectOf(top).left).toBeGreaterThanOrEqual(0);
      expect(rectOf(top).right).toBeLessThanOrEqual(390);
      checkBubble();
    });
    const narrowColor = getComputedStyle(top).backgroundColor;
    const card = root.style.getPropertyValue("--card");
    using _card = { [Symbol.dispose]: () => root.style.setProperty("--card", card) };
    root.style.setProperty("--card", "#553366");
    await vi.waitFor(() => {
      expect(getComputedStyle(top).backgroundColor).not.toBe(narrowColor);
      checkBubble();
    });
    root.style.setProperty("--card", "rgb(85 51 102 / 50%)");
    await vi.waitFor(() => {
      expect(colors?.mask).toMatch(/^rgb\(/);
      expect(colors?.chartBackground).toBe(transparent);
      expect(colors?.stroke).toBe(colors?.mask);
    });
    await userEvent.click(expand);
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await vi.waitFor(() => expect(colors?.chartBackground).not.toBe(transparent));
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(colors?.instance).toBe(instance);
      expect(colors?.chartBackground).toBe(transparent);
    });
  },
);

it("steers manager drafts with Enter and the send button without interrupting", async () => {
  await using _opened = await openMessenger("direct", true);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await sendText("第一条");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  expect(sentMessages()[0]).toMatchObject({
    text: "第一条",
    dispatchMode: { type: "start_immediately" },
    deliveryIntent: "steer",
  });
  await cdp().send("Input.insertText", { text: "第二条" });
  const send = page.getByRole("button", { name: "立即插话", exact: true });
  await expect.element(send).toBeVisible();
  await userEvent.hover(send);
  const mac = isMacPlatform(navigator.platform);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
      mac ? "点击立即插话，⌘+点击或按 ⌘Enter 排队" : "点击立即插话，Ctrl+点击或按 Ctrl+Enter 排队",
    ),
  );
  await userEvent.click(send);
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(2));
  expect(sentMessages()[1]).toMatchObject({
    text: "第二条",
    dispatchMode: { type: "start_immediately" },
    deliveryIntent: "steer",
  });
  expect(sentMessages().map((message) => message.steerInPlace)).toEqual([true, true]);
  expect(new Set(sentMessages().map((message) => message.messageId)).size).toBe(2);
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("run.interrupt");
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("provider-session.detach");
  expect(document.querySelector("[data-manager-queued]")).toBeNull();
});

it("moves the queue shortcut when the manager requires a modifier to send", async () => {
  await using _opened = await openMessenger("modifier", true, "manager", "mod-enter");
  await userEvent.click(page.getByTestId("composer-editor"));
  await cdp().send("Input.insertText", { text: "直接" });
  const send = page.getByRole("button", { name: "立即插话", exact: true });
  await userEvent.hover(send);
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
      isMacPlatform(navigator.platform) ? "⇧⌘Enter 排队" : "Ctrl+Shift+Enter 排队",
    ),
  );
  await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
  await vi.waitFor(() => expect(sentMessages()[0]?.deliveryIntent).toBe("steer"));
  await cdp().send("Input.insertText", { text: "排在后面" });
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}{Enter}{/Shift}{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(sentMessages()).toMatchObject([
      { text: "直接", deliveryIntent: "steer" },
      { text: "排在后面", dispatchMode: { type: "queue_after_active" } },
    ]),
  );
});

it.each(["starting", "pending"] as const)(
  "preserves manager startup intent and queue shortcut (%s)",
  async (reason) => {
    await using opened = await openMessenger("boot-" + reason, true, "manager", "enter", "pending");
    const { manager } = opened;
    const run = manager.runs[0]!;
    if (reason === "starting") {
      await act(() =>
        emitThreadEvent(manager.id, {
          type: "run.updated",
          payload: { ...run, status: "starting" },
        }),
      );
    }
    await userEvent.click(page.getByTestId("composer-editor"));
    await cdp().send("Input.insertText", { text: "先补充" });
    await expect
      .element(page.getByRole("button", { name: "启动后插话", exact: true }))
      .toBeVisible();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
    const sent = sentMessages()[0]!;
    expect(sent).toMatchObject({
      deliveryIntent: "steer",
      steerInPlace: true,
      inPlaceTargetMessageId: run.userMessageId,
    });
    const { queued } = await projectQueuedMessage(manager.id, sent, false);
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "run.updated",
        payload: { ...queued, queueHeld: false, steerInPlace: true, steerWhenReadyRunId: run.id },
      }),
    );
    await expect.element(page.getByText("准备插话")).toBeVisible();
    expect(receipts()).toEqual([]);
    const withdraw = page.getByRole("button", { name: "撤回" });
    await expect.element(withdraw).toBeVisible();
    const bounds = withdraw.element().getBoundingClientRect();
    expect(
      withdraw
        .element()
        .contains(
          document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
        ),
    ).toBe(true);
    await userEvent.click(withdraw);
    await vi.waitFor(() =>
      expect(dispatchedCommands().filter((c) => c.type === "queued-run.cancel")).toMatchObject([
        { runId: queued.id },
      ]),
    );
    await userEvent.click(page.getByTestId("composer-editor"));
    await cdp().send("Input.insertText", { text: "下一轮" });
    await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
    await vi.waitFor(() => expect(sentMessages()).toHaveLength(2));
    expect(sentMessages()[1]?.dispatchMode).toEqual({ type: "queue_after_active" });
    expect(sentMessages()[1]?.steerInPlace).toBeUndefined();
  },
);

it.each(["model", "slash", "restart", "text"] as const)(
  "keeps an ineligible idle manager draft out of the current turn (%s)",
  async (reason) => {
    await using _opened = await openMessenger(
      "idle-" + reason,
      false,
      "manager",
      "enter",
      reason === "text" || reason === "restart" ? reason : "ready",
    );
    using _uploads = acceptAttachmentUploads();
    if (reason === "model") {
      await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
      await page.getByRole("option", { name: /GPT-5\.5/ }).click();
      await userEvent.keyboard("{Escape}");
    }
    if (reason === "text") {
      const input = document.querySelector<HTMLInputElement>(
        'form[data-chat-composer-form] input[type="file"]',
      )!;
      const files = new DataTransfer();
      files.items.add(new File([PNG], "photo.png", { type: "image/png" }));
      input.files = files.files;
      await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
      await vi.waitFor(() =>
        expect(
          document.querySelector('form[data-chat-composer-form] img[alt="photo.png"]'),
        ).toBeTruthy(),
      );
    }
    await userEvent.click(page.getByTestId("composer-editor"));
    await sendText(reason === "slash" ? "/review staged" : "下一轮再说");
    await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
    const sent = sentMessages()[0]!;
    if (reason === "text") expect(sent.attachments).toHaveLength(1);
    if (reason === "model") expect(sent.modelSelection?.model).toBe("gpt-5.5");
    expect(sent.steerInPlace).toBeUndefined();
    expect(sent.inPlaceTargetMessageId).toBeUndefined();
    expect(sent.deliveryIntent).toBeUndefined();
    expect(sent.dispatchMode).toEqual({ type: "queue_after_active" });
  },
);

it("keeps a queued slash command withdrawable without offering priority send", async () => {
  await using opened = await openMessenger("slash-priority", true);
  await userEvent.click(page.getByTestId("composer-editor"));
  await sendText("/review staged");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  const sent = sentMessages()[0]!;
  expect(sent.steerInPlace).toBeUndefined();
  const { queued } = await projectQueuedMessage(opened.manager.id, sent, true);
  const withdraw = page.getByRole("button", { name: "撤回" });
  await expect.element(withdraw).toBeVisible();
  expect(document.querySelector("[data-manager-queued]")?.textContent).not.toContain("优先发送");
  expect(receipts()).toEqual([]);
  await userEvent.click(withdraw);
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((c) => c.type === "queued-run.cancel")).toMatchObject([
      { runId: queued.id },
    ]),
  );
});

it("shows a single preparation status for a manager send waiting on capture", async () => {
  await using opened = await openMessenger("drain", false);
  await userEvent.click(page.getByTestId("composer-editor"));
  await sendText("新任务");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  const sent = sentMessages()[0]!;
  expect(sent.steerInPlace).toBe(true);
  const { queued } = await projectQueuedMessage(opened.manager.id, sent, false);
  await act(() =>
    emitThreadEvent(opened.manager.id, {
      type: "run.updated",
      payload: { ...queued, queueHeld: false, steerInPlace: true },
    }),
  );
  await expect.element(page.getByText("准备启动")).toBeVisible();
  expect(receipts()).toEqual([]);
});

it.each(["missing", "restart", "model"] as const)(
  "shows the queue action for a manager fallback (%s) and sends once",
  async (reason) => {
    const provider = reason === "model" ? "ready" : reason;
    await using _opened = await openMessenger(
      "fallback-" + reason,
      true,
      "manager",
      "enter",
      provider,
    );
    if (reason === "model") {
      await page.getByRole("button", { name: "GPT-5.4", exact: true }).click();
      await page.getByRole("option", { name: /GPT-5\.5/ }).click();
      await userEvent.keyboard("{Escape}");
    }
    await userEvent.click(page.getByTestId("composer-editor"));
    await cdp().send("Input.insertText", { text: "下一轮再说" });
    await vi.waitFor(() =>
      expect(
        document
          .querySelector('form[data-chat-composer-form] button[type="submit"]')
          ?.getAttribute("aria-label"),
      ).toBe("加入队列"),
    );
    const queue = page.getByRole("button", { name: "加入队列", exact: true });
    await expect.element(queue).toBeVisible();
    await userEvent.hover(queue);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe("加入队列"),
    );
    await userEvent.click(queue);
    await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
    expect(sentMessages()[0]?.dispatchMode).toEqual({ type: "queue_after_active" });
    expect(sentMessages()[0]?.deliveryIntent).toBeUndefined();
    if (reason === "model") expect(sentMessages()[0]?.modelSelection?.model).toBe("gpt-5.5");
    await expect.element(page.getByText("排队中")).toBeVisible();
  },
);

it("keeps an ordinary thread on its own queue setting", async () => {
  await using _opened = await openMessenger("ordinary-queue", true, "ordinary");
  await userEvent.click(page.getByTestId("composer-editor"));
  await cdp().send("Input.insertText", { text: "下一轮" });
  await expect.element(page.getByRole("button", { name: "加入队列" })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  expect(sentMessages()[0]?.dispatchMode).toEqual({ type: "queue_after_active" });
  expect(sentMessages()[0]?.steerInPlace).toBeUndefined();
});

it("finishes a streaming manager answer before an explicitly queued follow-up and offers to continue a cut-off answer", async () => {
  await using opened = await openMessenger("follow-up", true);
  if (document.querySelector("[data-manager-activity]")) {
    await page.elementLocator(document.querySelector("[data-manager-activity-toggle]")!).click();
  }
  const { manager } = opened;
  const run = manager.runs[0]!;
  const draft = assistantItem(manager.id, run.id, "partial", 1, "圆桌已排队，**19", true);
  await act(() => emitThreadEvent(manager.id, { type: "turn-item.updated", payload: draft }));
  await expect.element(page.getByText(/圆桌已排队/)).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await cdp().send("Input.insertText", { text: "第二条" });
  await userEvent.keyboard("{ControlOrMeta>}");
  const queue = page.getByRole("button", { name: "加入队列", exact: true });
  await expect.element(queue).toBeVisible();
  await userEvent.click(queue, {
    modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"],
  });
  await userEvent.keyboard("{/ControlOrMeta}");
  await vi.waitFor(() =>
    expect(sentMessages()).toMatchObject([{ dispatchMode: { type: "queue_after_active" } }]),
  );
  expect(sentMessages()[0]?.deliveryIntent).toBeUndefined();
  await expect.element(page.getByText("排队中")).toBeVisible();
  await act(() =>
    emitThreadEvent(manager.id, {
      type: "turn-item.updated",
      payload: { ...draft, status: "interrupted", completedAt: SENT_AT },
    }),
  );
  await expect.element(page.getByText("回复已中断")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "续写" }));
  await vi.waitFor(() =>
    expect(sentMessages()[1]).toMatchObject({
      text: expect.stringContaining("圆桌已排队"),
      dispatchMode: { type: "queue_after_active" },
    }),
  );
});

it("puts five quick messages on screen at once and sends them in order", async () => {
  await using opened = await openMessenger("burst", false);
  const { manager } = opened;
  await userEvent.click(page.getByTestId("composer-editor"));
  const texts = ["一", "二", "三", "四", "五"];
  for (const [index, text] of texts.entries()) {
    if (index === 0) {
      await cdp().send("Input.insertText", { text });
      const send = page.getByRole("button", { name: "发送消息", exact: true });
      await expect.element(send).toBeVisible();
      await userEvent.hover(send);
      await vi.waitFor(() =>
        expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe("发送消息"),
      );
      await userEvent.click(send);
      await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
      expect(sentMessages()[0]).toMatchObject({
        deliveryIntent: "steer",
        steerInPlace: true,
        inPlaceTargetMessageId: null,
      });
    } else {
      await sendText(text);
    }
    // On screen before the server has answered anything, and the composer is ready again.
    await vi.waitFor(() =>
      expect(shownInChat().slice(-index - 2)).toEqual([...texts.slice(0, index + 1), "…"]),
    );
    expect(page.getByTestId("composer-editor").element().textContent?.trim()).toBe("");
    expectNoQueue();
  }
  await vi.waitFor(() => expect(sentMessages().map((command) => command.text)).toEqual(texts));
  expect(
    sentMessages()
      .slice(1)
      .map((command) => command.inPlaceTargetMessageId),
  ).toEqual(Array(4).fill(sentMessages()[0]!.messageId));
  // They sit together, each just below the last, with one receipt line for the whole stack.
  const bubbles = [...managerChat().querySelectorAll("[data-user-message-bubble]")].slice(-5);
  // The virtual list applies the preceding row's reduced padding on its next measurement.
  await vi.waitFor(() => {
    expect(bubbles).toHaveLength(texts.length);
    for (const [index, bubble] of bubbles.entries()) {
      if (index > 0)
        expect(rectOf(bubble).top - rectOf(bubbles[index - 1]!).bottom).toBeLessThanOrEqual(8);
    }
  });
  expect(receipts()).toHaveLength(1);

  const run = runningRun(manager.id, "burst-run", 2, sentMessages()[0]!.messageId);
  await act(() => emitThreadEvent(manager.id, { type: "run.updated", payload: run }));
  for (const [index, command] of sentMessages().entries()) {
    const fields = index === 0 ? { inputIntent: "turn_start" as const } : {};
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "turn-item.updated",
        payload: sentItem(manager.id, command, run.id, 10 + index, fields),
      }),
    );
  }
  await vi.waitFor(() => expect(receipts()).toEqual(["已送达"]));
  expect(shownInChat().slice(-6)).toEqual([...texts, "…"]);
});

async function projectQueuedMessage(
  threadId: ThreadId,
  sent: ReturnType<typeof sentMessages>[number],
  includeItem: boolean,
) {
  const queued: OrchestrationV2Run = {
    ...runningRun(threadId, "queued-next", 2, sent.messageId),
    providerThreadId: ProviderThreadId.make(`${threadId}-provider`),
    status: "queued",
    startedAt: null,
    queueHeld: true,
  };
  const item = sentItem(threadId, sent, queued.id, 20, {
    inputIntent: "queued_turn",
    attachments: sent.attachments,
    status: "pending",
    startedAt: null,
    completedAt: null,
  });
  const message = {
    id: sent.messageId,
    threadId: threadId,
    runId: queued.id,
    nodeId: null,
    role: "user" as const,
    text: sent.text,
    attachments: sent.attachments,
    streaming: false,
    createdBy: "user" as const,
    creationSource: "web" as const,
    createdAt: SENT_AT,
    updatedAt: SENT_AT,
  };
  await act(async () => {
    await emitThreadEvent(threadId, { type: "run.updated", payload: queued });
    await emitThreadEvent(threadId, { type: "message.updated", payload: message });
    if (includeItem) await emitThreadEvent(threadId, { type: "turn-item.updated", payload: item });
  });
  return { queued, item };
}

it.each(["ready", "text"] as const)(
  "lets a photo leave before the text typed right after it (%s)",
  async (provider) => {
    await using opened = await openMessenger(
      "photo-" + provider,
      true,
      "manager",
      "enter",
      provider,
    );
    if (document.querySelector("[data-manager-activity]")) {
      await page.elementLocator(document.querySelector("[data-manager-activity-toggle]")!).click();
    }
    using _uploads = acceptAttachmentUploads();
    let finishUpload = () => {};
    using _slow = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
      this: XMLHttpRequest,
    ) {
      finishUpload = () => this.dispatchEvent(new ProgressEvent("load"));
    });
    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    )!;
    const files = new DataTransfer();
    files.items.add(new File([PNG], "photo.png", { type: "image/png" }));
    input.files = files.files;
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await vi.waitFor(() =>
      expect(
        document.querySelector('form[data-chat-composer-form] img[alt="photo.png"]'),
      ).toBeTruthy(),
    );
    await expect
      .element(
        page.getByRole("button", {
          name: provider === "text" ? "加入队列" : "立即插话",
          exact: true,
        }),
      )
      .toBeVisible();
    await userEvent.click(editor);
    await sendText("看这张");
    await vi.waitFor(() => expect(shownInChat().slice(-2)).toEqual(["看这张", "…"]));
    await sendText("你觉得呢");
    await vi.waitFor(() => expect(shownInChat().slice(-3)).toEqual(["看这张", "你觉得呢", "…"]));
    expectNoQueue();
    expect(sentMessages()).toHaveLength(0);
    finishUpload();
    await vi.waitFor(() =>
      expect(sentMessages().map((command) => [command.text, command.attachments.length])).toEqual([
        [expect.stringContaining("看这张"), 1],
        ["你觉得呢", 0],
      ]),
    );
    expect(sentMessages().map((command) => command.deliveryIntent)).toEqual([
      provider === "text" ? undefined : "steer",
      "steer",
    ]);
    if (provider === "text") {
      expect(sentMessages()[0]?.dispatchMode).toEqual({ type: "queue_after_active" });
      // Before the queue echo, only the last optimistic bubble shows a status.
      const { queued } = await projectQueuedMessage(opened.manager.id, sentMessages()[0]!, false);
      await expect.element(page.getByText("排队中")).toBeVisible();
      const withdraw = page.getByRole("button", { name: "撤回" });
      await expect.element(withdraw).toBeVisible();
      await userEvent.click(withdraw);
      await vi.waitFor(() =>
        expect(
          dispatchedCommands().filter((command) => command.type === "queued-run.cancel"),
        ).toMatchObject([{ runId: queued.id }]),
      );
    }
  },
);

it("shows messages sent while offline and delivers them once connected", async () => {
  await using opened = await openMessenger("offline", false);
  const { router, route, other } = opened;
  const restore = await dropConnection();
  using _online = { [Symbol.dispose]: restore };
  await expect.element(page.getByText(/重新连接|重连|未连接/).first()).toBeVisible();
  await userEvent.click(page.getByTestId("composer-editor"));
  await sendText("断线一");
  await sendText("断线二");
  await vi.waitFor(() => expect(shownInChat().slice(-2)).toEqual(["断线一", "断线二"]));
  expectNoQueue();
  expect(sentMessages()).toHaveLength(0);
  await vi.waitFor(() => expect(receipts()).toEqual(["正在发送…"]));
  // Leaving the chat neither hides nor drops them.
  await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await vi.waitFor(() => expect(managerChat()).toBeNull());
  await router.navigate({ to: route });
  await vi.waitFor(() => expect(shownInChat().slice(-2)).toEqual(["断线一", "断线二"]));
  restore();
  await vi.waitFor(
    () => expect(sentMessages().map((command) => command.text)).toEqual(["断线一", "断线二"]),
    { timeout: 10_000 },
  );
  await vi.waitFor(() => expect(shownInChat().slice(-3, -1)).toEqual(["断线一", "断线二"]));
});

it.each(["resume", "steer", "withdraw"] as const)(
  "keeps a manager follow-up queued until %s",
  async (action) => {
    await using opened = await openMessenger("queued", true);
    expect(document.querySelector("[data-manager-activity]")).not.toBeNull();
    const { manager } = opened;
    await vi.waitFor(() => expect(shownInChat().at(-1)).toBe("…"));
    await userEvent.click(page.getByTestId("composer-editor"));
    await cdp().send("Input.insertText", { text: "压缩时发的" });
    await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
    await vi.waitFor(() => expect(shownInChat().slice(-2)).toEqual(["压缩时发的", "…"]));
    const sent = await vi.waitFor(() => {
      expect(sentMessages()).toHaveLength(1);
      return sentMessages()[0]!;
    });
    expect(sent.dispatchMode).toEqual({ type: "queue_after_active" });
    expect(sent.deliveryIntent).toBeUndefined();
    await expect.element(page.getByText("排队中")).toBeVisible();
    const { queued, item } = await projectQueuedMessage(manager.id, sent, true);
    await vi.waitFor(() => expect(receipts()).toEqual([]));
    expect(shownInChat().slice(-2)).toEqual(["压缩时发的", "…"]);
    expectNoQueue();
    await expect.element(page.getByText("排队中")).toBeVisible();
    const withdrawButton = page.getByRole("button", { name: "撤回" });
    await expect.element(withdrawButton).toBeVisible();
    const queuedRow = document.querySelector<HTMLElement>("[data-manager-queued]");
    expect(queuedRow).not.toBeNull();
    expect(queuedRow?.textContent).not.toMatch(/等待上一条回复|立即插话/);
    expect(getComputedStyle(queuedRow!).opacity).toBe("1");
    expect(getComputedStyle(withdrawButton.element()).opacity).toBe("1");
    expect(withdrawButton.element().checkVisibility()).toBe(true);
    const promotions = () =>
      dispatchedCommands().filter(({ type }) => type === "queued-message.promote-to-steer");
    expect(promotions()).toEqual([]);
    if (action === "withdraw") {
      await userEvent.click(withdrawButton);
      await vi.waitFor(() =>
        expect(
          dispatchedCommands().filter((command) => command.type === "queued-run.cancel"),
        ).toMatchObject([{ runId: queued.id }]),
      );
      expect(promotions()).toEqual([]);
      await act(() =>
        emitThreadEvent(manager.id, {
          type: "run.updated",
          payload: { ...queued, status: "cancelled", queuePosition: null, completedAt: SENT_AT },
        }),
      );
      await vi.waitFor(() => expect(document.querySelector("[data-manager-queued]")).toBeNull());
      return;
    }
    if (action === "steer") {
      await act(() =>
        emitThreadEvent(manager.id, {
          type: "run.updated",
          payload: { ...manager.runs[0]!, status: "starting" },
        }),
      );
      const steerButton = page.getByRole("button", { name: "优先发送" });
      await expect.element(page.getByText("排队中")).toBeVisible();
      await expect.element(steerButton).toBeVisible();
      await expect.element(withdrawButton).toBeVisible();
      expect(getComputedStyle(withdrawButton.element()).opacity).toBe("1");
      expect(withdrawButton.element().checkVisibility()).toBe(true);
      await userEvent.click(steerButton);
      await vi.waitFor(() =>
        expect(promotions()).toMatchObject([
          { queuedRunId: queued.id, targetRunId: manager.runs[0]!.id, steerInPlace: true },
        ]),
      );
      await act(async () => {
        await emitThreadEvent(manager.id, {
          type: "run.updated",
          payload: { ...queued, status: "cancelled", queuePosition: null, completedAt: SENT_AT },
        });
        await emitThreadEvent(manager.id, {
          type: "turn-item.updated",
          payload: sentItem(manager.id, sent, manager.runs[0]!.id, 21, {
            inputIntent: "promoted_queued_to_steer",
            status: "pending",
            startedAt: SENT_AT,
            completedAt: null,
          }),
        });
      });
      await vi.waitFor(() => expect(document.querySelector("[data-manager-queued]")).toBeNull());
      expect(shownInChat()).toContain("压缩时发的");
      return;
    }
    // The turn ahead ends with the queue still held, as after a restart.
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "run.updated",
        payload: { ...manager.runs[0]!, status: "completed", completedAt: SENT_AT },
      }),
    );
    await vi.waitFor(() =>
      expect(dispatchedCommands().filter(({ type }) => type === "queued-run.start")).toMatchObject([
        { runId: queued.id },
      ]),
    );
    await act(async () => {
      await emitThreadEvent(manager.id, {
        type: "run.updated",
        payload: { ...queued, status: "running", queueHeld: false, startedAt: SENT_AT },
      });
      await emitThreadEvent(manager.id, {
        type: "turn-item.updated",
        payload: { ...item, status: "completed", startedAt: SENT_AT, completedAt: SENT_AT },
      });
    });
    await vi.waitFor(() => expect(document.querySelector("[data-manager-queued]")).toBeNull());
    expect(shownInChat().at(-2)).toBe("压缩时发的");
    expectNoQueue();
  },
);

it("withdraws a replayed coordinator card as soon as the child finishes without a request", async () => {
  await page.viewport(1440, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("paused-dot");
  const history = threadWithHistory("paused-manager", 1);
  const child = threadWithHistory("paused-child", 1);
  const run = history.runs[0]!.id;
  const pausedRunId = child.runs[0]!.id;
  const key = "paused-task";
  const manager = {
    ...history,
    projectId,
    pinned: true as const,
    items: [
      ...history.items,
      {
        ...assistantItem(history.id, run, key, 2, ""),
        type: "subagent" as const,
        status: "waiting" as const,
        title: "T415 · Release",
        subagentId: NodeId.make(key),
        origin: "app_owned" as const,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        childThreadId: child.id,
        prompt: "T415 · Release",
        result: null,
        managerCompletionReceipt: {
          source: "delegate" as const,
          parentThreadId: history.id,
          parentProjectId: projectId,
          parentRunId: run,
          key,
          status: "approval_pending" as const,
          childThreadId: child.id,
          followUpOwnership: {
            index: 1,
            round: 0,
            fixing: false,
            runtimeMode: "full-access" as const,
            interactionMode: "default" as const,
            pausedRunId,
          },
        },
      },
    ],
  };
  using _environment = installFakeEnvironment([manager, child], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
  });
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.make({ items: [] }).pipe(Stream.concat(Stream.never)),
  );
  using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ runs: [], workflows: [], questions: [] }).pipe(Stream.concat(Stream.never)),
  );
  appAtomRegistry.refresh(
    serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  appAtomRegistry.refresh(
    serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const toggle = () =>
    page.elementLocator(document.querySelector("[data-manager-activity-toggle]")!).click();
  const decisions = () =>
    document.querySelectorAll("[data-manager-activity] [data-work-phase=decision]");
  await vi.waitFor(() => expect(document.querySelector("[data-manager-activity]")).toBeTruthy());
  expect(decisions()).toHaveLength(0);
  const icon = () => document.querySelector<SVGElement>("[data-manager-activity-toggle] svg")!;
  const lit = () => icon().classList.contains("text-warning-foreground");
  expect(lit()).toBe(false);
  const normalColor = getComputedStyle(icon()).color;
  const waiting = {
    ...child,
    shellRun: { status: "waiting" as const, activeRunId: pausedRunId, latestRunCompletedAt: null },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("review"),
      kind: "permission" as const,
      createdAt: SENT_AT,
    },
  };
  await act(() => emitThreadShell(waiting));
  await vi.waitFor(() => expect(decisions()).toHaveLength(1));
  expect(decisions()[0]?.textContent).toContain("去处理");
  expect(lit()).toBe(true);
  expect(getComputedStyle(icon()).color).not.toBe(normalColor);
  await act(() => emitThreadShell(child));
  await vi.waitFor(() => expect(decisions()).toHaveLength(0));
  expect(document.querySelector("[data-manager-receipt=approval_pending]")).toBeNull();
  expect(lit()).toBe(false);
  expect(getComputedStyle(icon()).color).toBe(normalColor);
  await toggle();
  await act(() => emitThreadShell(waiting));
  await vi.waitFor(() =>
    expect(document.querySelector("[data-manager-pending]")?.textContent).toContain("Release"),
  );
  expect(lit()).toBe(true);
  await act(() => emitThreadShell(child));
  await vi.waitFor(() => expect(document.querySelector("[data-manager-pending]")).toBeNull());
  expect(lit()).toBe(false);
  expect(getComputedStyle(icon()).color).toBe(normalColor);
  await toggle();
  await vi.waitFor(() => expect(document.querySelector("[data-manager-activity]")).toBeTruthy());
  expect(decisions()).toHaveLength(0);
});

it("shows one actionable card for a stuck thread with a ledger binding and a replayed approval", async () => {
  await page.viewport(1440, 900);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  vi.setSystemTime("2026-03-17T19:12:28.000Z");
  using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
  const projectId = ProjectId.make("merge-dot");
  const history = threadWithHistory("merge-manager", 1);
  const title = "动态开场合入最新 main 并重打 dev 包";
  const child = {
    ...threadWithHistory("merge-child", 2),
    title,
    providerSubagentOf: history.id,
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("review"),
      kind: "permission" as const,
      createdAt: DateTime.makeUnsafe("2026-03-17T19:12:28.000Z"),
    },
  };
  const run = history.runs[0]!.id;
  const manager = {
    ...history,
    projectId,
    title: "总管",
    pinned: true as const,
    items: [
      ...history.items,
      {
        ...assistantItem(history.id, run, "approval", 2, ""),
        type: "system_notice" as const,
        status: "waiting" as const,
        message: title,
        managerCompletionReceipt: {
          source: "launch" as const,
          parentThreadId: history.id,
          parentProjectId: projectId,
          parentRunId: run,
          key: "approval",
          status: "approval_pending" as const,
          childThreadId: child.id,
          requestedRunId: child.runs[0]!.id,
        },
      },
    ],
  };
  using _environment = installFakeEnvironment([manager, child], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
  });
  const todo = {
    id: "T376",
    revision: 1,
    group: "decision",
    title,
    threadId: child.id,
    status: null,
    ledger: {
      phase: "approval",
      overdue: false,
      note: null,
      waitKind: null,
      waitFor: null,
      changedAt: null,
      question: null,
      facts: [],
    },
  };
  const more = Promise.withResolvers<void>();
  const latest = {
    ...todo,
    threadId: ThreadId.make("newer-binding"),
    ledger: {
      ...todo.ledger,
      facts: [
        {
          kind: "thread",
          ref: child.id,
          state: "approval",
          title,
          url: null,
          observedAt: null,
          stale: false,
        },
      ],
    },
  };
  const otherTitle = "核对构建结果";
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.make({ items: [todo] }).pipe(
      Stream.concat(
        Stream.fromEffect(
          Effect.promise(async () => {
            await more.promise;
            return { items: [latest, { ...latest, id: "T377", title: otherTitle }] };
          }),
        ),
      ),
      Stream.concat(Stream.never),
    ),
  );
  using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ runs: [], workflows: [], questions: [] }).pipe(Stream.concat(Stream.never)),
  );
  appAtomRegistry.refresh(
    serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  appAtomRegistry.refresh(
    serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
  );

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const rail = () => document.querySelector("[data-manager-activity]")!;
  await vi.waitFor(() =>
    expect(rail()?.querySelector("[data-ledger-phase=approval]")).toBeTruthy(),
  );
  await vi.waitFor(() =>
    expect(document.querySelector('[data-manager-receipt="approval_pending"]')).toBeTruthy(),
  );
  await page.screenshot({ path: "__screenshots__/merged-thread.png" });
  const cards = () => rail().querySelectorAll("[data-work-phase], [data-guagua-orphan-child]");
  expect(cards()).toHaveLength(1);
  expect(rail().querySelector("[data-manager-todos=waiting] > button")?.textContent).toContain(
    "1 项需你处理",
  );
  const buttons = (label: string) =>
    [...cards()[0]!.querySelectorAll("button")].filter((b) => b.textContent === label);
  for (const label of ["去处理", "引用", "忽略"]) expect(buttons(label)).toHaveLength(1);
  expect(cards()[0]!.scrollWidth).toBeLessThanOrEqual(cards()[0]!.clientWidth);
  await userEvent.click(buttons("引用")[0]!);
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-composer-banner-id="guagua-card-quote"]')?.textContent,
    ).toContain(title),
  );
  await userEvent.click(cards()[0]!.querySelector("button[aria-expanded]")!);
  expect(buttons("打开会话")).toHaveLength(0);
  expect(buttons("去处理")).toHaveLength(1);
  expect(buttons("引用")).toHaveLength(1);
  await userEvent.click(buttons("忽略")[0]!);
  await vi.waitFor(() => expect(buttons("忽略")).toHaveLength(0));
  expect(cards()).toHaveLength(1);
  const toggle = () =>
    page.elementLocator(document.querySelector("[data-manager-activity-toggle]")!).click();
  await toggle();
  await vi.waitFor(() =>
    expect(document.querySelector("[data-manager-pending]")?.textContent).toContain("· 1"),
  );
  await toggle();
  expect(cards()).toHaveLength(1);
  await act(() => more.resolve());
  await userEvent.click(cards()[0]!.querySelector("button[aria-expanded]")!);
  await vi.waitFor(() => expect(buttons("引用")).toHaveLength(2));
  expect(cards()).toHaveLength(1);
  expect(buttons("去处理")).toHaveLength(1);
  expect(buttons("打开会话")).toHaveLength(1);
  expect(buttons("引用")[1]!.parentElement?.querySelector("p")?.textContent).toBe(
    "T377 · " + otherTitle,
  );
  await userEvent.click(buttons("引用")[1]!);
  await vi.waitFor(() =>
    expect(
      document.querySelector('[data-composer-banner-id="guagua-card-quote"]')?.textContent,
    ).toContain(otherTitle),
  );
  await userEvent.click(buttons("去处理")[0]!);
  await vi.waitFor(() => expect(hasThreadSubscriber(child.id)).toBe(true));
});

it("shares a ledger decision between chat and the rail and clears both on reconnect", async () => {
  await page.viewport(1280, 800);
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  const projectId = ProjectId.make("decision-dot");
  const manager = {
    ...threadWithHistory("decision-manager", 1),
    projectId,
    title: "总管",
    pinned: true as const,
  };
  using _environment = installFakeEnvironment([manager], {
    extraProjects: [{ id: projectId, title: "Z3 Dot" }],
    guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
  });
  const question = {
    id: 30,
    text: "只重打 A 包吗？",
    options: ["重打 A 包", "等明天"],
    recommended: "重打 A 包",
    card: {
      scope: "standard",
      current: "构建暂停",
      impact: "测试推迟",
      rationale: "只改了 A",
      consequences: ["更新 A", "保留旧包"],
    },
  };
  const task = {
    id: "T353",
    revision: 7,
    group: "decision",
    title: "重打包",
    threadId: null,
    status: null,
    ledger: {
      phase: "question",
      overdue: false,
      note: null,
      waitKind: null,
      waitFor: null,
      changedAt: null,
      question,
      facts: [],
    },
  };
  let answered = false;
  const response = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const calls: Array<Record<string, unknown>> = [];
  using _update = answerRpc(WS_METHODS.managerUpdateLedger, (input: Record<string, unknown>) => {
    calls.push(input);
    if (calls.length === 1)
      return Effect.promise(async () => {
        await response.promise;
        return { status: "unavailable" };
      });
    if (calls.length === 2) return Effect.succeed({ status: "blocked" });
    return Effect.promise(async () => {
      await pending.promise;
      answered = true;
      return { status: "ok" };
    });
  });
  using _todos = answerRpc(WS_METHODS.managerTodos, () =>
    Stream.make({
      items: answered ? [] : [task],
      orderRevision: 1,
    }).pipe(Stream.concat(Stream.never)),
  );
  using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
    Stream.make({ runs: [], workflows: [], questions: [] }).pipe(Stream.concat(Stream.never)),
  );
  const reconnect = () =>
    appAtomRegistry.refresh(
      serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
    );
  reconnect();
  appAtomRegistry.refresh(
    serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
  const toggle = () =>
    page.elementLocator(document.querySelector("[data-manager-activity-toggle]")!).click();
  const card = () => document.querySelector("[data-ledger-question='30']");
  await vi.waitFor(() => expect(card()?.textContent).toContain("测试推迟"));
  if (!card()?.closest("[data-manager-activity]")) await toggle();
  await vi.waitFor(() => expect(card()?.closest("[data-manager-activity]")).toBeTruthy());
  await page.screenshot({ path: "__screenshots__/decision-rail.png" });
  await toggle();
  await vi.waitFor(() => expect(card()?.closest("[data-manager-question]")).toBeTruthy());
  expect(card()?.textContent).toContain("保留旧包");
  const button = () => card()!.querySelector<HTMLButtonElement>("[data-ledger-action=answer]")!;
  const text = () => card()?.querySelector("[role=status]")?.textContent;
  const confirm = async () => {
    await act(() => button().click());
    await act(() => button().click());
  };
  const verifyOpen = async () => {
    const refresh = card()!.querySelector<HTMLButtonElement>("[data-ledger-recheck]")!;
    expect(refresh).toBeTruthy();
    await act(() => refresh.click());
    await vi.waitFor(() => expect(button().disabled).toBe(false));
  };
  const choice = button();
  expect(card()?.closest("[data-manager-question]")?.textContent).toContain("T353 · 重打包");
  expect(choice.disabled).toBe(false);
  await page.screenshot({ path: "__screenshots__/decision-chat.png" });
  await act(() => choice.click());
  expect(calls).toHaveLength(0);
  await act(() => choice.click());
  await vi.waitFor(() =>
    expect(calls).toEqual([
      { action: "answer", id: "T353", revision: 7, questionId: 30, choice: "重打 A 包" },
    ]),
  );
  await toggle();
  await vi.waitFor(() => expect(text()).toContain("正在提交"));
  expect(button().disabled).toBe(true);
  await act(() => response.resolve());
  await vi.waitFor(() => expect(text()).toContain("结果未知"));
  await toggle();
  await vi.waitFor(() => expect(text()).toContain("结果未知"));
  expect(button().disabled).toBe(true);
  expect(calls).toHaveLength(1);
  await verifyOpen();
  await toggle();
  await vi.waitFor(() => expect(card()?.closest("[data-manager-activity]")).toBeTruthy());
  await confirm();
  await vi.waitFor(() => expect(text()).toContain("未被接受"));
  expect(document.body.textContent).not.toContain("请先答复未答问题");
  expect(button().disabled).toBe(true);
  await verifyOpen();
  await confirm();
  await vi.waitFor(() => expect(calls).toHaveLength(3));
  await act(() => pending.resolve());
  await vi.waitFor(() => expect(text()).toContain("答复已收到"));
  await toggle();
  await vi.waitFor(() => expect(text()).toContain("答复已收到"));
  expect(button().disabled).toBe(true);
  await act(() => {
    reconnect();
  });
  await vi.waitFor(() => expect(card()).toBeNull());
  expect(document.querySelector("[data-manager-pending]")).toBeNull();
  await toggle();
  await vi.waitFor(() => expect(document.querySelector("[data-manager-activity]")).toBeTruthy());
  expect(card()).toBeNull();
});

it.each([false, true])(
  "numbers one manager row per task through launch replay (nested agents: %s)",
  async (agents) => {
    await page.viewport(1580, 1000);
    const style = document.createElement("style");
    style.textContent = stylesheet;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    vi.setSystemTime("2026-12-30T12:00:00");
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    const projectId = ProjectId.make("panel-order");
    const history = threadWithHistory(agents ? "panel-manager-nested" : "panel-manager-single", 1);
    const run = history.runs[0]!.id;
    const title = "更新订阅页 Comic 权益配图和详情弹窗";
    const running = (name: string, turns: number) => {
      const thread = threadWithHistory(name, turns);
      const current = thread.runs.at(-1)!;
      return {
        ...thread,
        runs: [
          ...thread.runs.slice(0, -1),
          { ...current, status: "running" as const, completedAt: null },
        ],
        shellRun: {
          status: "running" as const,
          activeRunId: current.id,
          latestRunCompletedAt: null,
        },
      };
    };
    const comic = {
      ...running("comic-task", 7),
      title,
      delegatedFrom: { environmentId: ENVIRONMENT_ID, threadId: history.id, title: "Manager" },
    };
    const agent = agents ? running : threadWithHistory;
    const child = { ...agent("comic-agent", 1), providerSubagentOf: comic.id };
    const nested = { ...agent("comic-check", 1), providerSubagentOf: child.id };
    const separate = { ...threadWithHistory("standalone", 1), title };
    const notice = (ordinal: number, thread = comic.id) => ({
      ...assistantItem(history.id, run, "launch-" + ordinal, ordinal, ""),
      type: "system_notice" as const,
      status: "running" as const,
      message: title,
      managerCompletionReceipt: {
        source: "launch" as const,
        parentThreadId: history.id,
        parentProjectId: projectId,
        parentRunId: run,
        key: "launch-" + ordinal,
        status: "running" as const,
        childThreadId: thread,
        requestedRunId: thread === comic.id ? comic.runs[ordinal - 1]!.id : separate.runs[0]!.id,
      },
    });
    const manager = {
      ...history,
      projectId,
      title: "总管",
      pinned: true as const,
      items: [...history.items, notice(3), notice(5)],
    };
    using _environment = installFakeEnvironment([manager, comic, child, nested, separate], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
    });
    const titles = [title, "工作面板分组标题改为 13px", "查 Comic 任务在面板重复四行原因"];
    const items = titles.map((name, index) => ({
      id: "T" + (471 + index),
      group: "working",
      title: "【" + (index ? "Z3 Code" : "emochi-android") + "】" + name,
      status: null,
      threadId: index ? null : comic.id,
      revision: 1,
      ledger: {
        phase: "running",
        overdue: false,
        note: null,
        waitKind: null,
        waitFor: null,
        changedAt: null,
        question: null,
        facts: [],
      },
    }));
    let frame = { items, orderRevision: 0 };
    using _todos = answerRpc(WS_METHODS.managerTodos, () =>
      Stream.make(frame).pipe(Stream.concat(Stream.never)),
    );
    using _workflows = answerRpc(WS_METHODS.workflowsSubscribe, () =>
      Stream.make({ runs: [], workflows: [], questions: [] }).pipe(Stream.concat(Stream.never)),
    );
    using _archive = answerRpc(
      WS_METHODS.projectsReadFile,
      ({ relativePath }: { relativePath: string }) =>
        Effect.succeed({
          relativePath,
          contents:
            relativePath === "memory/DONE_LOG.md"
              ? "- [x] T391 | 2026-12-28 | 【emochi-android】Earlier | Done | threadId:" + comic.id
              : "{}",
          byteLength: 100,
          truncated: false,
        }),
    );
    const writes: unknown[] = [];
    using _update = answerRpc(WS_METHODS.managerUpdateLedger, (input: unknown) => {
      writes.push(input);
      return Effect.succeed({ status: "ok", orderRevision: 1 });
    });
    appAtomRegistry.refresh(
      serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
    );
    appAtomRegistry.refresh(
      serverEnvironment.workflowsLive({ environmentId: ENVIRONMENT_ID, input: {} }),
    );
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });
    const section = () => document.querySelector<HTMLElement>('[data-manager-todos="working"]')!;
    const rows = () => [...section().querySelectorAll<HTMLElement>(":scope > ul > li")];
    const check = (names: string[]) => {
      expect(section().querySelector(":scope > button")?.textContent).toBe("进行中" + names.length);
      expect(section().querySelectorAll(":scope > ul")).toHaveLength(1);
      expect(rows().map((row) => row.querySelector("[data-work-title]")?.textContent)).toEqual(
        names,
      );
      expect(rows().map((row) => row.querySelector("[data-work-order]")?.textContent)).toEqual(
        names.map((_, i) => String(i + 1)),
      );
    };
    await vi.waitFor(() =>
      expect(document.querySelector("[data-work-results] > button")?.textContent).toContain("1"),
    );
    await vi.waitFor(() => check(titles));
    const first = rows()[0]!;
    expect(first.querySelector("[data-work-project]")?.textContent).toBe("emochi-android");
    expect(first.dataset.workPhase).toBe("running");
    const update = (ordinal: number, id: ThreadId) =>
      act(() =>
        emitThreadEvent(manager.id, { type: "turn-item.updated", payload: notice(ordinal, id) }),
      );
    await update(8, separate.id);
    await vi.waitFor(() => check([...titles, title]));
    await update(9, nested.id);
    await update(9, nested.id);
    check([...titles, title]);
    // Reordering ledger rows must not give the untouched standalone task a fixed slot.
    await act(() => rows()[1]!.querySelector<HTMLButtonElement>("[data-work-to-top]")!.click());
    const reorder = { action: "reorder", ids: ["T472", "T471", "T473"], orderRevision: 0 };
    await vi.waitFor(() => expect(writes).toEqual([reorder]));
    const added = "Later ledger task";
    frame = {
      items: [items[1]!, items[0]!, items[2]!, { ...items[2]!, id: "T474", title: added }],
      orderRevision: 1,
    };
    await act(() => {
      appAtomRegistry.refresh(
        serverEnvironment.managerTodos({ environmentId: ENVIRONMENT_ID, input: {} }),
      );
    });
    const updated = [titles[1]!, title, titles[2]!, added];
    await vi.waitFor(() => check([...updated, title]));
    await act(() => rows()[4]!.querySelector<HTMLButtonElement>("[data-work-to-top]")!.click());
    await vi.waitFor(() => check([title, ...updated]));
    expect(writes).toEqual([reorder]);
    expect(rows()[2]).toBe(first);
    const link = first.querySelector<HTMLButtonElement>("[data-work-destination]")!;
    expect(link.dataset.workDestination).toBe(comic.id);
    await userEvent.click(link);
    await vi.waitFor(() => expect(document.body.textContent).toContain("comic-task: question 6"));
    expect(router.state.location.pathname).toContain(manager.id);
  },
);

describe("guagua quick report", () => {
  const QUICK_REPORT_AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");

  const mountStylesheet = (): Disposable => {
    const style = document.createElement("style");
    style.textContent = stylesheet;
    document.head.append(style);
    return { [Symbol.dispose]: () => style.remove() };
  };

  const quickSentMessages = () =>
    dispatchedCommands().filter(
      (command): command is Extract<OrchestrationV2Command, { type: "message.dispatch" }> =>
        command.type === "message.dispatch",
    );

  const quickReportButton = () =>
    document.querySelector<HTMLButtonElement>('[data-composer-quick-report="true"]');

  function makeManagerFixture(prefix: string) {
    const projectId = ProjectId.make(`${prefix}-dot`);
    const manager = {
      ...threadWithHistory(`${prefix}-manager`, 2),
      projectId,
      title: "总管",
      pinned: true as const,
    };
    const titleOnlyImpostor = {
      ...threadWithHistory(`${prefix}-impostor`, 1),
      projectId,
      title: "小米粥总管",
      pinned: true as const,
    };
    const normal = {
      ...threadWithHistory(`${prefix}-normal`, 1),
      title: "普通开发会话",
    };
    return { projectId, manager, titleOnlyImpostor, normal };
  }

  it("shows the 18px wireframe quick-report icon only on the identified manager thread with hover tooltip", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager, titleOnlyImpostor, normal } = makeManagerFixture("qr-identity");
    using _environment = installFakeEnvironment([manager, titleOnlyImpostor, normal], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    const button = quickReportButton()!;
    expect(button.getAttribute("aria-label")).toBe("汇报");
    expect(button.textContent).toBe("");
    expect(button.disabled).toBe(false);

    const svg = button.querySelector("svg")!;
    expect(svg).toBeTruthy();
    const paths = [...svg.querySelectorAll("path")].map((path) => path.getAttribute("d"));
    expect(paths).toEqual([
      "M7 3.5h10a4.5 4.5 0 0 1 4.5 4.5v6a4.5 4.5 0 0 1-4.5 4.5H10l-5.5 3V18a4.5 4.5 0 0 1-2-4V8A4.5 4.5 0 0 1 7 3.5Z",
      "M7.5 9h9m-9 4h5.8",
    ]);
    expect(svg.getAttribute("fill")).toBe("none");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    const svgRect = svg.getBoundingClientRect();
    expect(Math.round(svgRect.width)).toBe(18);
    expect(Math.round(svgRect.height)).toBe(18);

    const attachButton = button.previousElementSibling as HTMLButtonElement | null;
    expect(attachButton?.tagName).toBe("BUTTON");
    const attachSvg = attachButton!.querySelector("svg")!;
    expect(attachSvg).toBeTruthy();
    expect(getComputedStyle(svg).color).toBe(getComputedStyle(attachSvg).color);
    expect(getComputedStyle(button).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(button).borderColor).toBe("rgba(0, 0, 0, 0)");

    const attachRect = attachButton!.getBoundingClientRect();
    const reportRect = button.getBoundingClientRect();
    expect(reportRect.left).toBeGreaterThanOrEqual(attachRect.right + 2);
    expect(reportRect.left - attachRect.right).toBeLessThanOrEqual(8);
    expect(Math.abs(reportRect.top - attachRect.top)).toBeLessThanOrEqual(2);

    await userEvent.hover(button);
    await vi.waitFor(() => {
      const tooltip = document.querySelector('[data-slot="tooltip-popup"]');
      expect(tooltip?.textContent?.trim()).toBe("汇报");
    });

    // Title-only pinned thread in the control project must NOT show the quick-report button.
    await act(async () => {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId: titleOnlyImpostor.id },
      });
    });
    await vi.waitFor(() => expect(quickReportButton()).toBeNull());

    // Normal thread in a regular project must NOT show the quick-report button.
    await act(async () => {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ENVIRONMENT_ID, threadId: normal.id },
      });
    });
    await vi.waitFor(() => expect(quickReportButton()).toBeNull());
  });

  it("sends strictly '汇报' while preserving text draft, image attachment, reply-to, and quoted card", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager, normal } = makeManagerFixture("qr-preserve");
    using _environment = installFakeEnvironment([manager, normal], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    const threadRef = scopeThreadRef(ENVIRONMENT_ID, manager.id);
    const threadKey = scopedThreadKey(threadRef);

    const editor = page.getByTestId("composer-editor");
    await editor.click();
    await insertText("未发送草稿内容，绝对不能拼进汇报");

    await act(async () => {
      const file = new File(["png"], "draft-screenshot.png", { type: "image/png" });
      useComposerDraftStore.getState().addImage(threadRef, {
        type: "image",
        id: "draft-img-1",
        name: "draft-screenshot.png",
        mimeType: "image/png",
        sizeBytes: 3,
        previewUrl: "data:image/png;base64,AAAA",
        file,
      });
      useComposerDraftStore.getState().setReplyTo(threadRef, {
        version: 1,
        kind: "response",
        contextId: ComposerContextId.make("reply-1"),
        label: "上一条回复",
        itemId: TurnItemId.make("item-reply-1"),
        citation: {
          version: 1,
          environmentId: ENVIRONMENT_ID,
          threadId: manager.id,
          messageId: MessageId.make("msg-reply-1"),
          text: "引用正文",
          start: 0,
          end: 4,
          prefix: "",
          suffix: "",
        },
      });
      useGuaguaRailStore.getState().setQuotedCard(threadKey, {
        code: "T520",
        title: "小米粥一键汇报按钮",
        runId: "run:manager-todo/T520",
        questionName: "todo-T520",
        statusSummary: "进行中",
      });
    });

    await page.elementLocator(quickReportButton()!).click();

    const dispatched = await vi.waitFor(() => {
      const list = quickSentMessages();
      expect(list).toHaveLength(1);
      return list[0]!;
    });
    expect(dispatched.threadId).toBe(manager.id);
    expect(dispatched.text).toBe("汇报");
    expect(dispatched.attachments).toEqual([]);
    expect(dispatched.context).toBeUndefined();

    // Draft text, staged image, reply-to, and quoted card must all remain intact.
    const draft = useComposerDraftStore.getState().getComposerDraft(threadRef);
    expect(draft?.prompt).toBe("未发送草稿内容，绝对不能拼进汇报");
    expect(draft?.images.map((image) => image.id)).toEqual(["draft-img-1"]);
    expect(draft?.replyTo?.contextId).toBe("reply-1");
    expect(useGuaguaRailStore.getState().quotedCardByThreadKey[threadKey]?.code).toBe("T520");
    await expect.element(editor).toHaveTextContent("未发送草稿内容，绝对不能拼进汇报");
  });

  it("activates via keyboard and keeps clean non-overlapping layout at 360px narrow width", async () => {
    await page.viewport(360, 720);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-narrow");
    using _environment = installFakeEnvironment([manager], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    const expandButton = await vi.waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>(
        "[data-chat-composer-transition-prompt]",
      );
      expect(el).toBeTruthy();
      return el!;
    });
    await page.elementLocator(expandButton).click();

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    const button = quickReportButton()!;
    const footer = document.querySelector<HTMLElement>('[data-chat-composer-footer="true"]')!;
    const rightActions = document.querySelector<HTMLElement>(
      '[data-chat-composer-actions="right"]',
    )!;
    const attachButton = button.previousElementSibling as HTMLButtonElement | null;
    expect(attachButton?.tagName).toBe("BUTTON");

    const footerRect = footer.getBoundingClientRect();
    const attachRect = attachButton!.getBoundingClientRect();
    const reportRect = button.getBoundingClientRect();
    const rightRect = rightActions.getBoundingClientRect();
    const svgRect = button.querySelector("svg")!.getBoundingClientRect();

    expect(Math.round(svgRect.width)).toBe(18);
    expect(Math.round(svgRect.height)).toBe(18);
    expect(reportRect.left).toBeGreaterThanOrEqual(attachRect.right);
    expect(reportRect.right).toBeLessThanOrEqual(rightRect.left + 1);
    expect(footerRect.right).toBeLessThanOrEqual(360);

    await act(async () => button.focus());
    expect(document.activeElement).toBe(button);
    await userEvent.keyboard("{Enter}");
    const first = await vi.waitFor(() => {
      const list = quickSentMessages();
      expect(list).toHaveLength(1);
      return list[0]!;
    });
    expect(first.text).toBe("汇报");

    // Acknowledge the first quick report via run + turn-item projection events.
    const ackRun = runningRun(manager.id, "narrow-ack-run", 3, first.messageId);
    await act(() => emitThreadEvent(manager.id, { type: "run.updated", payload: ackRun }));
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "turn-item.updated",
        payload: sentItem(
          manager.id,
          { messageId: first.messageId, text: first.text },
          ackRun.id,
          6,
        ),
      }),
    );

    // At 360px, disabling a focused button blurs it and collapses the mobile composer; re-expand to test Space.
    if (!quickReportButton()) {
      const reExpand = await vi.waitFor(() => {
        const el = document.querySelector<HTMLButtonElement>(
          "[data-chat-composer-transition-prompt]",
        );
        expect(el).toBeTruthy();
        return el!;
      });
      await page.elementLocator(reExpand).click();
    }
    const buttonAfterAck = await vi.waitFor(() => {
      const el = quickReportButton();
      expect(el).toBeTruthy();
      expect(el!.disabled).toBe(false);
      return el!;
    });

    await act(async () => buttonAfterAck.focus());
    await userEvent.keyboard(" ");
    await vi.waitFor(() => expect(quickSentMessages()).toHaveLength(2));
    expect(quickSentMessages()[1]!.text).toBe("汇报");
  });

  it("prevents duplicate sends while in flight and preserves draft on failure", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-dedupe");
    using _environment = installFakeEnvironment([manager], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
      holdCommand: (command) => command.type === "message.dispatch",
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    const threadRef = scopeThreadRef(ENVIRONMENT_ID, manager.id);
    const editor = page.getByTestId("composer-editor");
    await editor.click();
    await insertText("失败时仍要保留这份草稿");

    const button = quickReportButton()!;
    await page.elementLocator(button).click();

    await vi.waitFor(() => {
      expect(quickSentMessages()).toHaveLength(1);
      expect(button.disabled).toBe(true);
      expect(button.getAttribute("aria-busy")).toBe("true");
    });

    await act(async () => button.click());
    expect(quickSentMessages()).toHaveLength(1);

    await act(async () => {
      await rejectPendingCommand("temporary dispatch failure");
    });
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "失败时仍要保留这份草稿",
    );
    await expect.element(editor).toHaveTextContent("失败时仍要保留这份草稿");
  });

  it("blocks quick report when a pending approval is active", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-approval");
    const activeRun = runningRun(manager.id, "active-approval-run", 3, "user-msg-3");
    const approvalRequest: OrchestrationV2ThreadProjection["runtimeRequests"][number] = {
      id: RuntimeRequestId.make("req-approval-1"),
      nodeId: NodeId.make("node-approval-1"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "command",
      status: "pending",
      responseCapability: {
        type: "live",
        providerSessionId: ProviderSessionId.make("session-1"),
      },
      createdAt: QUICK_REPORT_AT,
      resolvedAt: null,
    };
    const managerWithApproval = {
      ...manager,
      runs: [...manager.runs, activeRun],
      runtimeRequests: [approvalRequest],
      pendingRuntimeRequest: {
        id: approvalRequest.id,
        kind: "permission" as const,
        createdAt: QUICK_REPORT_AT,
      },
      shellRun: {
        status: "waiting" as const,
        activeRunId: activeRun.id,
        latestRunCompletedAt: null,
      },
    };
    using _environment = installFakeEnvironment([managerWithApproval], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    expect(quickReportButton()!.disabled).toBe(true);
    await act(async () => quickReportButton()!.click());
    expect(quickSentMessages()).toHaveLength(0);
  });

  it("blocks quick report when the session is read-only", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-readonly");
    using _environment = installFakeEnvironment([manager], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.href,
      );
      if (url.pathname === "/api/auth/session") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            auth: {
              policy: "loopback-browser",
              bootstrapMethods: ["one-time-token"],
              sessionMethods: ["browser-session-cookie"],
              sessionCookieName: "t3_session",
            },
            scopes: [AuthOrchestrationReadScope],
            sessionMethod: "browser-session-cookie",
            expiresAt: "2099-01-01T00:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return originalFetch(input, init);
    };
    appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID));
    using _restoreFetch = {
      [Symbol.dispose]: () => {
        globalThis.fetch = originalFetch;
        appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID));
      },
    };
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    await vi.waitFor(() => expect(quickReportButton()!.disabled).toBe(true));
    await act(async () => quickReportButton()!.click());
    expect(quickSentMessages()).toHaveLength(0);
  });

  it("follows existing manager queue dispatch while busy", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-busy");
    const activeRun = runningRun(manager.id, "busy-run", 3, "busy-user-msg");
    const busyManager = {
      ...manager,
      runs: [...manager.runs, activeRun],
      shellRun: {
        status: "running" as const,
        activeRunId: activeRun.id,
        latestRunCompletedAt: null,
      },
    };
    using _environment = installFakeEnvironment([busyManager], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    expect(quickReportButton()!.disabled).toBe(false);
    await page.elementLocator(quickReportButton()!).click();

    const dispatched = await vi.waitFor(() => {
      const list = quickSentMessages();
      expect(list).toHaveLength(1);
      return list[0]!;
    });
    expect(dispatched.threadId).toBe(manager.id);
    expect(dispatched.text).toBe("汇报");
    expect(dispatched.attachments).toEqual([]);
    expect(dispatched.dispatchMode).toEqual({ type: "queue_after_active" });
    expect(dispatched.modelSelection).toEqual(manager.modelSelection);
    expect(
      dispatchedCommands().filter(
        (command) =>
          command.type === "thread.runtime-mode.set" || command.type === "thread.metadata.update",
      ),
    ).toHaveLength(0);
  });

  it("ignores browser double-click repeated detail events", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-dblclick");
    using _environment = installFakeEnvironment([manager], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    const button = quickReportButton()!;
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });
    const first = await vi.waitFor(() => {
      const list = quickSentMessages();
      expect(list).toHaveLength(1);
      return list[0]!;
    });
    expect(first.text).toBe("汇报");

    // Even after RPC resolves, the button stays locked until the server projection acknowledges it.
    await vi.waitFor(() => expect(button.disabled).toBe(true));
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(quickSentMessages()).toHaveLength(1);

    const ackRun = runningRun(manager.id, "dblclick-ack-run", 3, first.messageId);
    await act(() => emitThreadEvent(manager.id, { type: "run.updated", payload: ackRun }));
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "turn-item.updated",
        payload: sentItem(
          manager.id,
          { messageId: first.messageId, text: first.text },
          ackRun.id,
          6,
        ),
      }),
    );
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });

  it("hides quick report when serverConfig omits authoritative guaguaManagerIdentity", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-no-identity");
    using _environment = installFakeEnvironment([manager], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() =>
      expect(document.querySelector('[data-chat-composer-footer="true"]')).toBeTruthy(),
    );
    expect(quickReportButton()).toBeNull();
  });

  it("blocks quick report when a pending user input question is active", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-question");
    const activeRun = runningRun(manager.id, "active-question-run", 3, "user-q-3");
    const questionRequest: OrchestrationV2ThreadProjection["runtimeRequests"][number] = {
      id: RuntimeRequestId.make("req-question-1"),
      nodeId: NodeId.make("node-question-1"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: {
        type: "live",
        providerSessionId: ProviderSessionId.make("session-q-1"),
      },
      createdAt: QUICK_REPORT_AT,
      resolvedAt: null,
    };
    const questionItem: OrchestrationV2TurnItem = {
      ...assistantItem(manager.id, activeRun.id, "item-question-1", 4, ""),
      type: "user_input_request",
      requestId: questionRequest.id,
      questions: [
        {
          id: "q-1",
          header: "确认项",
          question: "是否继续执行？",
          options: [
            { label: "继续", description: "继续执行当前步骤" },
            { label: "取消", description: "暂停等待确认" },
          ],
          multiSelect: false,
        },
      ],
    };
    const managerWithQuestion = {
      ...manager,
      runs: [...manager.runs, activeRun],
      items: [...manager.items, questionItem],
      runtimeRequests: [questionRequest],
      pendingRuntimeRequest: {
        id: questionRequest.id,
        kind: "user_input" as const,
        createdAt: QUICK_REPORT_AT,
      },
      shellRun: {
        status: "waiting" as const,
        activeRunId: activeRun.id,
        latestRunCompletedAt: null,
      },
    };
    using _environment = installFakeEnvironment([managerWithQuestion], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    expect(quickReportButton()!.disabled).toBe(true);
    await act(async () => quickReportButton()!.click());
    expect(quickSentMessages()).toHaveLength(0);
  });

  it("aborts a waiting quick report if a pending approval arrives before dispatch", async () => {
    await page.viewport(1440, 900);
    using _style = mountStylesheet();
    const { projectId, manager } = makeManagerFixture("qr-wait-approval");
    using _environment = installFakeEnvironment([manager], {
      extraProjects: [{ id: projectId, title: "Z3 Dot", workspaceRoot: "/workspace/.z3-code-dot" }],
      guaguaManagerIdentity: { projectId, threadId: manager.id, silentReceipts: true },
      acceptCommands: true,
      holdCommand: (command) => command.type === "message.dispatch" && command.text === "前置消息",
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${manager.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false, locale: "zh" });

    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    const button = quickReportButton()!;

    // Start an earlier instant message and hold it in flight so the quick report waits on outgoing.turn.
    const editor = page.getByTestId("composer-editor");
    await editor.click();
    await sendText("前置消息");
    await vi.waitFor(() => expect(quickSentMessages()).toHaveLength(1));

    await page.elementLocator(button).click();
    await vi.waitFor(() => expect(button.disabled).toBe(true));

    // While quick report is waiting behind the earlier instant send, a pending approval arrives.
    const approvalRequest: OrchestrationV2ThreadProjection["runtimeRequests"][number] = {
      id: RuntimeRequestId.make("req-wait-approval-1"),
      nodeId: NodeId.make("node-wait-approval-1"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "command",
      status: "pending",
      responseCapability: {
        type: "live",
        providerSessionId: ProviderSessionId.make("session-wait-1"),
      },
      createdAt: QUICK_REPORT_AT,
      resolvedAt: null,
    };
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "runtime-request.updated",
        payload: approvalRequest,
      }),
    );

    // Release the held earlier message so quick report wakes up, re-checks live guards, and aborts.
    await act(async () => {
      await rejectPendingCommand("release earlier send");
    });
    await vi.waitFor(() => expect(button.getAttribute("aria-busy")).toBeNull());
    expect(quickSentMessages().map((entry) => entry.text)).toEqual(["前置消息"]);
  });

  it("steers an active steerable manager run when quick report is clicked", async () => {
    await using _opened = await openMessenger("qr-steer", true);
    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());
    await page.elementLocator(quickReportButton()!).click();

    const dispatched = await vi.waitFor(() => {
      const list = quickSentMessages();
      expect(list).toHaveLength(1);
      return list[0]!;
    });
    expect(dispatched).toMatchObject({
      text: "汇报",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      deliveryIntent: "steer",
    });
  });

  it("blocks duplicate quick report even when a queued report already has a visible timeline row", async () => {
    await using opened = await openMessenger("qr-queued-visible", true);
    const { manager } = opened;
    await vi.waitFor(() => expect(quickReportButton()).toBeTruthy());

    const queuedMessageId = MessageId.make("queued-visible-report-msg");
    const queuedRun: OrchestrationV2Run = {
      ...runningRun(manager.id, "queued-visible-report-run", 4, queuedMessageId),
      status: "queued",
      startedAt: null,
      queuePosition: 1,
    };
    const visibleQueuedItem = sentItem(
      manager.id,
      { messageId: queuedMessageId, text: "汇报" },
      queuedRun.id,
      20,
      {
        inputIntent: "queued_turn",
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    );
    await act(() =>
      emitThreadEvent(manager.id, {
        type: "message.updated",
        payload: {
          id: queuedMessageId,
          threadId: manager.id,
          runId: queuedRun.id,
          nodeId: null,
          role: "user",
          text: "汇报",
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: QUICK_REPORT_AT,
          updatedAt: QUICK_REPORT_AT,
        },
      }),
    );
    await act(() => emitThreadEvent(manager.id, { type: "run.updated", payload: queuedRun }));
    await act(() =>
      emitThreadEvent(manager.id, { type: "turn-item.updated", payload: visibleQueuedItem }),
    );

    await vi.waitFor(() => expect(quickReportButton()!.disabled).toBe(true));
    await act(async () => quickReportButton()!.click());
    expect(quickSentMessages()).toHaveLength(0);
  });
});
