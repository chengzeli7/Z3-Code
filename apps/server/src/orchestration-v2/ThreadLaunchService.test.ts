import * as Fiber from "effect/Fiber";
import * as TerminalManager from "../terminal/Manager.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { assert, it } from "@effect/vitest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  CommandId,
  GitCommandError,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import type * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  approveLayoutCommands,
  layerTaskFoldersWithGit,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

const projectId = ProjectId.make("project:launch-test");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const codexAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
};

interface LaunchFixtureOptions {
  readonly databaseLayer?: NonNullable<
    Parameters<typeof McpToolkitSupport.makeMcpTestBaseLayer>[0]
  >["databaseLayer"];
  readonly git?: (
    service: GitWorkflow.GitWorkflowService["Service"],
  ) => Partial<GitWorkflow.GitWorkflowService["Service"]>;
  readonly closeAndWait?: NonNullable<TerminalManager.TerminalManager["Service"]["closeAndWait"]>;
  readonly workspaceRoot: string;
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  readonly taskFolders?: Layer.Layer<TaskFolders.TaskFolders>;
  readonly generateBranchName?: TextGeneration.TextGeneration["Service"]["generateBranchName"];
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
}

const makeLaunchFixture = (options: LaunchFixtureOptions) => {
  const project = {
    id: projectId,
    title: "Project",
    workspaceRoot: options.workspaceRoot,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: modelSelection,
    defaultThreadEnvMode: null,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-06-20T00:00:00.000Z",
    updatedAt: "2026-06-20T00:00:00.000Z",
    deletedAt: null,
  } as const;

  const setupCalls: Array<ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput> = [];
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-launch-test-",
    name: "thread-launch",
    baseDir: options.workspaceRoot,
    ...(options.databaseLayer ? { databaseLayer: options.databaseLayer } : {}),
    adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([codexAdapter]),
    ...(options.serverSettings === undefined ? {} : { settings: options.serverSettings }),
  });
  const overrides = Layer.mergeAll(
    Layer.effect(
      GitWorkflow.GitWorkflowService,
      Effect.map(GitWorkflow.GitWorkflowService, (service) =>
        GitWorkflow.GitWorkflowService.of({ ...service, ...options.git?.(service) }),
      ),
    ),
    Layer.effect(
      TerminalManager.TerminalManager,
      Effect.map(TerminalManager.TerminalManager, (service) =>
        TerminalManager.TerminalManager.of({
          ...service,
          ...(options.closeAndWait ? { closeAndWait: options.closeAndWait } : {}),
        }),
      ),
    ),

    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (service) =>
        ProjectService.ProjectService.of({
          ...service,
          getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
          getByWorkspaceRoot: () => Effect.succeedSome(project),
        }),
      ),
    ),
    Layer.succeed(
      ProjectSetupScriptRunner.ProjectSetupScriptRunner,
      ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
        runForThread: (input) => {
          setupCalls.push(input);
          return options.runSetup?.(input) ?? Effect.succeed({ status: "no-script" as const });
        },
      }),
    ),
    Layer.effect(
      TextGeneration.TextGeneration,
      Effect.map(TextGeneration.TextGeneration, (service) =>
        TextGeneration.TextGeneration.of({
          ...service,
          generateThreadTitle: () => Effect.succeed({ title: "Generated title" }),
          generateBranchName:
            options.generateBranchName ?? (() => Effect.succeed({ branch: "generated-branch" })),
        }),
      ),
    ),
    options.taskFolders ??
      layerTaskFoldersWithGit({
        workspaceRoot: options.workspaceRoot,
        trackedFolders: [],
        thread: null,
      }).pipe(Layer.orDie),
    Layer.effect(
      ManagedProjectFolders.ManagedProjectFolders,
      Effect.map(ManagedProjectFolders.ManagedProjectFolders, (service) =>
        ManagedProjectFolders.ManagedProjectFolders.of({
          ...service,
          scratchRoot: Effect.succeedNone,
          settledScratchRoot: Effect.succeedNone,
          isScratchProject: () => Effect.succeed(false),
          folderForThread: () => Effect.succeedNone,
          namedProjectsRoot: "/projects",
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(base));
  const layerLaunch = Layer.fresh(ThreadLaunch.layer).pipe(Layer.provideMerge(overrides));
  return {
    setupCalls,
    layer: Layer.merge(layerLaunch, EffectOutbox.layer.pipe(Layer.provide(overrides))),
  };
};

const makeGitRepo = Effect.fn("launchTest.makeGitRepo")(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix }));
  const repo = path.join(tmp, "repo");
  yield* fs.makeDirectory(repo);
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.email", "launch@example.test"],
    ["config", "user.name", "Launch"],
    ["commit", "--allow-empty", "-m", "initial"],
  ]) {
    yield* git.execute({ operation: "launch-test", cwd: repo, args });
  }
  return { tmp, repo, git };
});

const withGitRepo = <A, E>(
  prefix: string,
  run: (ctx: {
    readonly tmp: string;
    readonly repo: string;
    readonly git: GitVcsDriver.GitVcsDriver["Service"];
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const ctx = yield* makeGitRepo(prefix);
    return yield* run(ctx);
  }).pipe(
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
  );

function launchInput(options: {
  readonly command: string;
  readonly thread?: string;
  readonly message?: string;
  readonly workspace?: ThreadLaunch.ThreadLaunchInput["workspaceStrategy"];
}): ThreadLaunch.ThreadLaunchInput {
  return {
    commandId: CommandId.make(options.command),
    ...(options.thread === undefined ? {} : { threadId: ThreadId.make(options.thread) }),
    projectId,
    title: "New thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: options.workspace ?? { type: "root" },
    ...(options.message === undefined
      ? {}
      : {
          initialMessage: {
            messageId: MessageId.make(`${options.command}:message`),
            text: options.message,
            attachments: [],
          },
        }),
    createdBy: "user",
    creationSource: "web",
  };
}

const preparationSettled = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const initial = yield* threads.getThreadProjection(threadId);
    const initialStatus = initial.runs[0]?.status;
    if (
      initialStatus === "starting" ||
      initialStatus === "failed" ||
      initialStatus === "cancelled"
    ) {
      return initial;
    }
    yield* threads.streamStoredEventsFrom({ threadId }).pipe(
      Stream.filter((stored) => {
        if (stored.event.type !== "run.updated") return false;
        const status = stored.event.payload.status;
        return status === "starting" || status === "failed" || status === "cancelled";
      }),
      Stream.take(1),
      Stream.runDrain,
    );
    return yield* threads.getThreadProjection(threadId);
  });

const checkExistingWorktreeClaim = (reuseEmpty: boolean) =>
  withGitRepo("launch-ownership-", ({ tmp, repo, git }) =>
    Effect.gen(function* () {
      const worktreePath = tmp + "/taken";
      const branch = "feature/taken";
      yield* git.execute({
        operation: "launch-test",
        cwd: repo,
        args: ["worktree", "add", "-b", branch, worktreePath],
      });
      const other = {
        type: "existing_worktree",
        branch: "feature/other",
        worktreePath: tmp + "/other",
      } as const;
      yield* git.execute({
        operation: "launch-test",
        cwd: repo,
        args: ["worktree", "add", "-b", other.branch, other.worktreePath],
      });
      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const workspace = { type: "existing_worktree", worktreePath, branch } as const;
        const launch = (thread: string, checkout: typeof workspace | typeof other = workspace) =>
          launches.launch(
            launchInput({
              command: "launch:" + thread,
              thread,
              workspace: checkout,
              message: "Start",
            }),
          );
        const first = yield* launch("owner");
        yield* preparationSettled(first.threadId);
        yield* threads.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("owner-watch"),
          threadId: first.threadId,
          host: "github.com",
          repository: "flow/app",
          number: 75,
          watching: true,
          link: { url: "https://github.com/flow/app/pull/75", source: "agent" },
        });
        const link = threads
          .getThreadShell(first.threadId)
          .pipe(Effect.map((t) => t!.pullRequests![0]!));
        const before = yield* link;
        assert.isDefined(before.watch);
        const unrelated = yield* launch("unrelated", other);
        yield* preparationSettled(unrelated.threadId);
        assert.deepEqual((yield* link).watch, before.watch);
        if (reuseEmpty) {
          const threadId = ThreadId.make("empty");
          yield* threads.dispatch({
            type: "thread.create",
            commandId: CommandId.make("empty-create"),
            threadId,
            createdBy: "user",
            creationSource: "web",
            projectId,
            title: "Empty",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* launches.launch({
            ...launchInput({ command: "reuse", thread: threadId, workspace }),
            reuseExistingThread: true,
          });
          yield* threads.streamStoredEventsFrom({ threadId }).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "thread.metadata-updated" &&
                event.payload.worktreePath === worktreePath,
            ),
            Stream.take(1),
            Stream.runDrain,
          );
          assert.isEmpty((yield* threads.getThreadProjection(threadId)).runs);
          const receipt = yield* threads.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("reuse:workspace"),
            threadId,
            branch,
            worktreePath,
          });
          assert.isTrue(receipt.replayed);
          assert.deepEqual(
            receipt.storedEvents.map(({ event }) => [event.type, event.threadId]),
            [
              ["thread.metadata-updated", threadId],
              ["thread.pull-request-synced", first.threadId],
            ],
          );
        } else {
          const second = yield* launch("successor");
          assert.equal((yield* preparationSettled(second.threadId)).runs[0]?.status, "starting");
        }
        const after = yield* link;
        assert.isUndefined(after.watch);
        assert.deepEqual(after.endedWatch, before.watch);
        assert.equal(after.url, before.url);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

it.live("existing_worktree takes over watches only on the same checkout", () =>
  checkExistingWorktreeClaim(false),
);

it.live(
  "existing_worktree takes over atomically when reusing an empty thread without a message",
  () => checkExistingWorktreeClaim(true),
);

it.live("bounds concurrent first launches to one thread per command and replays idempotently", () =>
  withGitRepo("launch-concurrent-", ({ repo }) =>
    Effect.gen(function* () {
      const setupEntered = yield* Deferred.make<void>();
      const allowSetup = yield* Deferred.make<void>();
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        runSetup: () =>
          Deferred.succeed(setupEntered, undefined).pipe(
            Effect.andThen(Deferred.await(allowSetup)),
            Effect.as({ status: "no-script" as const }),
          ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const reviewPullRequest = {
          host: "github.com",
          repository: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        };
        const request = {
          reviewPullRequest,
          ...launchInput({
            command: "command:launch:concurrent",
            message: "Race me",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        };
        const results = yield* Effect.all(
          [launches.launch(request).pipe(Effect.exit), launches.launch(request).pipe(Effect.exit)],
          { concurrency: "unbounded" },
        );
        const winner = results.find(Exit.isSuccess);
        assert.isDefined(winner);
        const threadId = winner!.value.threadId;
        for (const result of results) {
          if (Exit.isSuccess(result)) {
            assert.equal(result.value.threadId, threadId);
            continue;
          }
          const error = Cause.findErrorOption(result.cause).pipe(Option.getOrThrow);
          assert.equal(error._tag, "ThreadLaunchError");
          const retried = yield* launches.launch(request);
          assert.equal(retried.threadId, threadId);
        }

        const replayed = yield* launches.launch(request);
        assert.equal(replayed.threadId, threadId);

        const listed = yield* threads.listProjectThreads({
          projectId,
          includeSubagents: false,
        });
        assert.equal(listed.length, 1);
        const projection = yield* threads.getThreadProjection(threadId);
        assert.deepEqual(projection.thread.pullRequests, [
          {
            ...reviewPullRequest,
            source: "agent",
            reviewTarget: true,
            linkedAt: DateTime.formatIso(projection.thread.createdAt),
            snapshot: null,
            stack: null,
          },
        ]);
        assert.equal(projection.messages.length, 1);
        assert.equal(projection.runs.length, 1);
        yield* Deferred.await(setupEntered);
        assert.equal(fixture.setupCalls.length, 1);
        yield* Deferred.succeed(allowSetup, undefined);
        const settled = yield* preparationSettled(threadId);
        assert.equal(settled.runs[0]?.status, "starting");
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a client without a base can launch in a plain folder but must choose a branch in a Git repository",
  () =>
    withGitRepo("launch-check-project-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const plain = (yield* Path.Path).join(tmp, "plain");
        yield* fs.makeDirectory(plain);
        const request = { projectId, workspaceStrategy: { type: "worktree" } } as const;
        const resolve = Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy(request),
        );
        assert.deepEqual(
          yield* resolve.pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: plain }).layer)),
          { type: "root" },
        );
        const error = yield* resolve.pipe(
          Effect.provide(makeLaunchFixture({ workspaceRoot: repo }).layer),
          Effect.flip,
        );
        assert.instanceOf(error, ThreadLaunch.ThreadLaunchBaseRefRequiredError);
        const selected = yield* Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy({
            projectId,
            workspaceStrategy: {
              type: "worktree",
              plainProjectBaseRef: "release",
              repositories: [{ path: repo }],
            },
          }),
        ).pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: tmp }).layer));
        assert.deepEqual(selected, {
          type: "worktree",
          baseRef: "release",
          repositories: [{ path: repo }],
        });
      }),
    ),
);

it.live("an agent's launch never starts work above the modes it asks for", () =>
  withGitRepo("launch-mode-ceiling-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const created = yield* launches.launch(
        launchInput({ command: "command:launch:narrowed-retry", thread: "thread:narrowed" }),
      );
      const failed = yield* launches
        .launch({
          ...launchInput({
            command: "command:launch:narrowed-retry",
            thread: "thread:narrowed",
            message: "Run this",
          }),
          runtimeMode: "approval-required",
          interactionMode: "plan",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.flip);
      assert.equal(failed._tag, "ThreadLaunchError");
      if (failed._tag === "ThreadLaunchError") {
        assert.equal(failed.operation, "dispatch-message");
      }
      const projection = yield* threads.getThreadProjection(created.threadId);
      assert.equal(projection.runs.length, 0);
      assert.equal(projection.messages.length, 0);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live("a run asked for a result stores what its agent submits once it fits the schema", () =>
  withGitRepo("launch-output-schema-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo, runSetup: () => Effect.never });
    const outputSchema = {
      type: "object",
      properties: { verdict: { enum: ["merge", "fix-first"] } },
      required: ["verdict"],
    };
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:output:launch",
        thread: "thread:output",
        message: "Review it",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const launched = yield* launches.launch({
        ...input,
        initialMessage: { ...input.initialMessage!, outputSchema },
      });
      const submit = (command: string, json: string) =>
        threads.submitRunOutput({
          threadId: launched.threadId,
          commandId: CommandId.make(command),
          json,
        });

      const rejected = yield* submit("command:output:bad", '{"verdict":"maybe"}').pipe(Effect.flip);
      assert.equal(rejected._tag, "ThreadManagementRunOutputRejectedError");
      const unparsed = yield* submit("command:output:text", "merge").pipe(Effect.flip);
      assert.include(unparsed.message, "not valid JSON");

      const accepted = yield* submit("command:output:good", '{"verdict":"merge","note":"kept"}');
      const stored = (yield* threads.getThreadProjection(launched.threadId)).runs.find(
        (run) => run.id === accepted.runId,
      );
      assert.deepStrictEqual(stored?.outputSchema, outputSchema);
      assert.deepStrictEqual(stored?.output?.value, { verdict: "merge", note: "kept" });

      // Asking for a structured result queues instead of steering into an active run.
      const next = yield* threads.sendToThread({
        projectId,
        commandId: CommandId.make("command:output:next"),
        threadId: launched.threadId,
        messageId: MessageId.make("message:output:next"),
        text: "Review it again",
        attachments: [],
        mode: "steer",
        outputSchema,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.equal(next.delivery, "queued");
      assert.deepStrictEqual(next.run.outputSchema, outputSchema);
      assert.isUndefined(next.run.output);

      const unusable = yield* threads
        .sendToThread({
          projectId,
          commandId: CommandId.make("command:output:unusable"),
          threadId: launched.threadId,
          messageId: MessageId.make("message:output:unusable"),
          text: "Review it again",
          attachments: [],
          mode: "queue",
          outputSchema: { $ref: "#/$defs/Missing" },
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.result);
      assert.isTrue(Result.isFailure(unusable));
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "a worktree launch runs setup scripts and layout commands only with full-access permission",
  () =>
    withGitRepo("launch-layout-auth-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const ran = path.join(tmp, "ran");
        yield* fs.writeFileString(
          path.join(repo, "t3.json"),
          JSON.stringify({
            worktreeLayout: {
              create: `echo create >> "${ran}" && git worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH"`,
            },
          }),
        );
        const state: TaskFoldersTestState = {
          workspaceRoot: repo,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(repo, { prefix: "t3-launch-layout-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );
        const readRan = fs.readFileString(ran).pipe(Effect.orElseSucceed(() => ""));

        yield* Effect.gen(function* () {
          yield* approveLayoutCommands;
          const fixture = makeLaunchFixture({
            workspaceRoot: repo,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const threads = yield* ThreadManagement.ThreadManagementService;

            // Link below full access is refused before running the layout command.
            const limitedLink = yield* launches.launch({
              ...launchInput({
                command: "launch:limited-link",
                thread: "thread:limited-link",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/limited-link" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "auto-accept-edits",
              },
            });
            const limitedResult = yield* preparationSettled(limitedLink.threadId);
            assert.equal(limitedResult.runs[0]?.status, "failed");
            assert.isNull(limitedResult.thread.worktreePath);
            assert.equal(yield* readRan, "");

            // Agent asker below full access is also refused even when requesting full-access child.
            const askerId = ThreadId.make("thread:asker-auto");
            yield* threads.dispatch({
              type: "thread.create",
              commandId: CommandId.make("asker:auto"),
              threadId: askerId,
              projectId,
              title: "Asker",
              modelSelection,
              runtimeMode: "auto",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            const belowInput = launchInput({
              command: "launch:below-asker",
              thread: "thread:below-asker",
              message: "Start",
              workspace: { type: "worktree", baseRef: "main", branch: "feature/below-asker" },
            });
            const below = yield* launches.launch({
              ...belowInput,
              initialMessage: { ...belowInput.initialMessage!, senderThreadId: askerId },
              createdBy: "agent",
              creationSource: "mcp",
            });
            assert.equal((yield* preparationSettled(below.threadId)).runs[0]?.status, "failed");
            assert.equal(yield* readRan, "");

            // Full-access link runs both the approved layout command and setup script.
            const full = yield* launches.launch({
              ...launchInput({
                command: "launch:full",
                thread: "thread:full",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/full" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "full-access",
              },
            });
            const fullSettled = yield* preparationSettled(full.threadId);
            assert.equal(fullSettled.runs[0]?.status, "starting");
            assert.equal(yield* readRan, "create\n");
            assert.equal(fixture.setupCalls.length, 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live("a plain worktree checkout skips project setup scripts for links below full access", () =>
  withGitRepo("launch-plain-setup-auth-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const limited = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-limited",
          thread: "thread:plain-limited",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-limited" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "auto-accept-edits",
        },
      });
      assert.equal((yield* preparationSettled(limited.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.setupCalls.length, 0);

      const full = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-full",
          thread: "thread:plain-full",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-full" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "full-access",
        },
      });
      assert.equal((yield* preparationSettled(full.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.setupCalls.length, 1);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "cancels tracked worktree setup before provider work is released and cleans up the worktree",
  () =>
    withGitRepo("launch-cancel-setup-", ({ repo, git }) =>
      Effect.gen(function* () {
        const setupEntered = yield* Deferred.make<void>();
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Deferred.succeed(setupEntered, undefined).pipe(Effect.andThen(Effect.never)),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const input = launchInput({
            command: "command:launch:cancel-setup",
            thread: "thread:cancel-setup",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          });
          const launched = yield* launches.launch(input);
          yield* Deferred.await(setupEntered);
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "running");
          assert.isTrue(yield* tracker.cancel(launched.threadId));
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "cancelled");
          const projection = yield* threads.getThreadProjection(launched.threadId);
          assert.equal(projection.runs[0]?.status, "failed");
          assert.isNull(projection.thread.worktreePath);
          assert.isEmpty(
            yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)),
          );
          assert.notInclude(yield* git.listLocalBranchNames(repo), "generated-branch");
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live("refuses a new worktree whose explicit branch already exists", () =>
  withGitRepo("launch-branch-exists-", ({ tmp, repo, git }) =>
    Effect.gen(function* () {
      const temporaryBranch = "t3code/0b5e7a1c-3f2d-4e8a-9b6c-1d2e3f4a5b6c";
      const command = (args: ReadonlyArray<string>) =>
        git.execute({ operation: "launch-test", cwd: repo, args });
      yield* command(["branch", "feature/idle"]);
      yield* command(["branch", temporaryBranch]);
      yield* command(["tag", "refs/heads/feature/tagged"]);
      yield* command(["worktree", "add", "-b", "feature/taken", `${tmp}/taken`]);

      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const check = (branch: string, baseRef = "main") =>
          launches
            .checkWorktreeBase({
              projectId,
              workspaceStrategy: { type: "worktree", baseRef, branch },
            })
            .pipe(
              Effect.match({
                onSuccess: () => [branch, "accepted"],
                onFailure: (error) => [branch, error._tag],
              }),
            );
        assert.deepEqual(
          yield* Effect.forEach(
            ["feature/idle", "feature/taken", temporaryBranch, "feature/fresh", "feature/tagged"],
            (branch) => check(branch),
          ),
          [
            ["feature/idle", "ThreadLaunchBranchExistsError"],
            ["feature/taken", "ThreadLaunchBranchExistsError"],
            [temporaryBranch, "ThreadLaunchBranchExistsError"],
            ["feature/fresh", "accepted"],
            ["feature/tagged", "accepted"],
          ],
        );
        assert.deepEqual(yield* check("feature/taken", ":/initial"), [
          "feature/taken",
          "ThreadLaunchBranchExistsError",
        ]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a worktree child of a thread at the root of a plain folder with more than 8 repositories gets a checkout",
  () =>
    withGitRepo("launch-child-many-repos-", ({ tmp, git }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const umbrella = path.join(tmp, "umbrella");
        const repositories = Array.from({ length: 9 }, (_, index) =>
          path.join(umbrella, `repo${index + 1}`),
        );
        for (const repository of repositories) {
          yield* fs.makeDirectory(repository, { recursive: true });
          for (const args of [
            ["init", "-b", "main"],
            ["config", "user.email", "launch@example.test"],
            ["config", "user.name", "Launch"],
            ["commit", "--allow-empty", "-m", "initial"],
          ]) {
            yield* git.execute({ operation: "launch-test", cwd: repository, args });
          }
        }
        const state: TaskFoldersTestState = {
          workspaceRoot: umbrella,
          trackedFolders: repositories.map((repository) => ({
            path: repository,
            name: path.basename(repository),
          })),
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(umbrella, { prefix: "t3-launch-many-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );

        yield* Effect.gen(function* () {
          const fixture = makeLaunchFixture({
            workspaceRoot: umbrella,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            // delegate_task has no way to name repositories, so a parent at the project root
            // must still get a worktree child that holds some of them.
            const exit = yield* Effect.exit(
              launches.childWorktreeRepositories({ projectId, parentWorktreePath: null }),
            );
            assert.isTrue(Exit.isSuccess(exit), String(exit));
            assert.deepStrictEqual(
              Exit.isSuccess(exit) ? exit.value?.map((repository) => repository.path) : null,
              repositories,
            );
            // A layout command chooses its own checkouts from an empty selection.
            yield* fs.writeFileString(
              path.join(umbrella, "t3.json"),
              JSON.stringify({ worktreeLayout: { create: "true" } }),
            );
            assert.isUndefined(
              yield* launches.childWorktreeRepositories({ projectId, parentWorktreePath: null }),
            );
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live(
  "a worktree child of a root thread with more than 8 discovered repositories skips a broken one",
  () =>
    withGitRepo("launch-child-broken-", ({ tmp, git }) =>
      Effect.gen(function* () {
        const count = 9;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const umbrella = path.join(tmp, "umbrella");
        const repositories = Array.from({ length: count }, (_, index) =>
          path.join(umbrella, `repo${index + 1}`),
        );
        for (const repository of repositories) {
          yield* fs.makeDirectory(repository, { recursive: true });
          for (const args of [
            ["init", "-b", "main"],
            ["config", "user.email", "launch@example.test"],
            ["config", "user.name", "Launch"],
            ["commit", "--allow-empty", "-m", "initial"],
          ]) {
            yield* git.execute({ operation: "launch-test", cwd: repository, args });
          }
        }
        // Make one auto-discovered nested repository unable to create a worktree.
        yield* fs.writeFileString(path.join(repositories.at(-1)!, ".git", "worktrees"), "");
        const state: TaskFoldersTestState = {
          workspaceRoot: umbrella,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(umbrella, { prefix: "t3-launch-broken-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );

        yield* Effect.gen(function* () {
          const taskFolders = yield* TaskFolders.TaskFolders;
          const fixture = makeLaunchFixture({
            workspaceRoot: umbrella,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, taskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const childRepositories = yield* launches.childWorktreeRepositories({
              projectId,
              parentWorktreePath: null,
            });
            const launched = yield* launches.launch({
              ...launchInput({
                command: "launch:child-broken",
                thread: "thread:child-broken",
                message: "Start",
                workspace: {
                  type: "worktree",
                  baseRef: "HEAD",
                  // As delegate_task passes them for a parent at the project root.
                  ...(childRepositories === undefined
                    ? {}
                    : { repositories: childRepositories, discoveredOptional: true }),
                },
              }),
              createdBy: "agent",
              creationSource: "mcp",
            });
            const settled = yield* preparationSettled(launched.threadId);
            assert.equal(settled.runs[0]?.status, "starting");
            const worktreePath = settled.thread.worktreePath;
            assert(worktreePath !== null);
            const createdFolder = yield* taskFolders.find(worktreePath);
            assert.lengthOf(createdFolder?.repositories ?? [], count - 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.effect.each(["explicit", "restored"] as const)(
  "keeps a %s selection scoped to the first run",
  (selection) => {
    const harness = makeLaunchFixture({
      workspaceRoot: process.cwd(),
      runSetup: () => Effect.never,
    });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:selection",
        thread: "thread:selection",
        message: "First message",
      });
      const launched = yield* launches.launch({
        ...input,
        createdBy: selection === "explicit" ? "agent" : "user",
        creationSource: selection === "explicit" ? "mcp" : "web",
        modelSelectionExplicit: true,
        initialMessage: {
          ...input.initialMessage!,
          ...(selection === "restored" ? { allowFallback: false } : {}),
        },
      });
      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.isUndefined(projection.thread.allowFallback);
      assert.isTrue(projection.runs[0]?.modelSelectionExplicit);
      assert.equal(projection.runs[0]?.allowFallback, selection === "restored" ? false : undefined);
      const next = yield* threads.sendToThread({
        projectId,
        commandId: CommandId.make("command:selection:next"),
        threadId: launched.threadId,
        messageId: MessageId.make("message:selection:next"),
        text: "Continue",
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      });
      assert.isUndefined(next.run.modelSelectionExplicit);
      assert.isUndefined(next.run.allowFallback);
    }).pipe(Effect.provide(harness.layer));
  },
);

it.live("finishes an empty worktree launch retried after a server restart", () =>
  withGitRepo("launch-restart-", ({ repo }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "empty-worktree-restart-" });
      const databaseLayer = SqlitePersistence.layerFromPath(
        path.join(directory, "statev2.sqlite"),
      ).pipe(Layer.provide(NodeServices.layer));
      let checkout: string | undefined;
      const setupStarted = yield* Deferred.make<void>();
      const beforeRestart = makeLaunchFixture({
        workspaceRoot: repo,
        databaseLayer,
        runSetup: ({ worktreePath }) =>
          Effect.succeed({
            status: "started",
            scriptId: "prepare",
            scriptName: "Prepare",
            scriptCommand: "node setup.cjs",
            terminalId: "prepare-terminal",
            cwd: worktreePath,
            async: false,
            completion: Effect.sync(() => {
              checkout = worktreePath;
            }).pipe(
              Effect.andThen(Deferred.succeed(setupStarted, undefined)),
              Effect.andThen(Effect.never),
            ),
          }),
      });
      const input = {
        ...launchInput({
          command: "command:launch:empty-worktree-restart",
          thread: "thread:launch:empty-worktree-restart",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/restart" },
        }),
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
      };
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        yield* launches.launch(input);
        yield* Deferred.await(setupStarted);
      }).pipe(Effect.provide(beforeRestart.layer));

      const afterRestart = makeLaunchFixture({ workspaceRoot: repo, databaseLayer });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const retry = yield* launches.launch(input);
        assert.equal(retry.threadId, input.threadId);
        yield* tracker.awaitWorkspaceRelease(retry.threadId);
        const { thread } = yield* threads.getThreadProjection(retry.threadId);
        assert.isDefined(checkout);
        assert.equal(thread.worktreePath, checkout);
      }).pipe(Effect.provide(afterRestart.layer));
    }).pipe(Effect.scoped),
  ),
);

it.live.each([
  "untracked-file",
  "ignored-only-file",
  "modified-tracked-file",
  "branch-advanced",
  "assume-unchanged-modified",
  "skip-worktree-modified",
  "pre-return-hook-commit",
  "clean-empty",
] as const)("protects newly created worktree content and branch on cancel: %s", (scenario) => {
  const layerGit = GitVcsDriver.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-launch-p0b-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const run = (cwd: string, ...args: ReadonlyArray<string>) =>
      git
        .execute({ operation: "launch-p0b-test", cwd, args })
        .pipe(Effect.map((result) => result.stdout.trim()));

    const repoRoot = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-p0b-repo-" }),
    );
    yield* run(repoRoot, "init", "-b", "main");
    yield* run(repoRoot, "config", "user.email", "launch@example.test");
    yield* run(repoRoot, "config", "user.name", "Launch");
    yield* fileSystem.writeFileString(path.join(repoRoot, ".gitignore"), "*.ignored\n");
    yield* fileSystem.writeFileString(path.join(repoRoot, "tracked.txt"), "initial\n");
    yield* run(repoRoot, "add", ".");
    yield* run(repoRoot, "commit", "-m", "initial");
    const entered = yield* Deferred.make<string>();
    let hookCommitSha: string | null = null;
    const harness = makeLaunchFixture({
      workspaceRoot: repoRoot,
      git: (service) => ({
        createWorktree: (input, options) =>
          service.createWorktree(input, options).pipe(
            Effect.tap((created) =>
              scenario === "pre-return-hook-commit"
                ? Effect.gen(function* () {
                    yield* run(
                      created.worktree.path,
                      "commit",
                      "--allow-empty",
                      "-m",
                      "hook commit",
                    );
                    hookCommitSha = yield* run(created.worktree.path, "rev-parse", "HEAD");
                  }).pipe(Effect.orDie)
                : Effect.void,
            ),
          ),
      }),
      runSetup: ({ worktreePath }) =>
        Deferred.succeed(entered, worktreePath).pipe(Effect.andThen(Effect.never)),
    });

    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const branchName = `feature/p0b-${scenario}`;
      const launched = yield* launches.launch(
        launchInput({
          command: `launch:p0b:${scenario}`,
          thread: `thread:p0b:${scenario}`,
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: branchName },
        }),
      );
      const createdPath = yield* Deferred.await(entered);
      let expectedCommitSha: string | null = null;

      if (scenario === "untracked-file") {
        yield* fileSystem.writeFileString(path.join(createdPath, "notes.txt"), "setup output\n");
      } else if (scenario === "ignored-only-file") {
        yield* fileSystem.writeFileString(path.join(createdPath, "secret.ignored"), "env=1\n");
      } else if (scenario === "modified-tracked-file") {
        yield* fileSystem.writeFileString(path.join(createdPath, "tracked.txt"), "edited\n");
      } else if (scenario === "branch-advanced") {
        yield* fileSystem.writeFileString(path.join(createdPath, "tracked.txt"), "committed\n");
        yield* run(createdPath, "add", "tracked.txt");
        yield* run(createdPath, "commit", "-m", "work during setup");
        expectedCommitSha = yield* run(createdPath, "rev-parse", "HEAD");
      } else if (scenario === "assume-unchanged-modified") {
        yield* run(createdPath, "update-index", "--assume-unchanged", "tracked.txt");
        yield* fileSystem.writeFileString(path.join(createdPath, "tracked.txt"), "hidden-edit\n");
      } else if (scenario === "skip-worktree-modified") {
        yield* run(createdPath, "update-index", "--skip-worktree", "tracked.txt");
        yield* fileSystem.writeFileString(path.join(createdPath, "tracked.txt"), "skipped-edit\n");
      } else if (scenario === "pre-return-hook-commit") {
        expectedCommitSha = hookCommitSha;
      }

      assert.isTrue(yield* tracker.cancel(launched.threadId));
      const projection = yield* threads.getThreadProjection(launched.threadId);
      const branchList = yield* run(repoRoot, "branch", "--list", branchName);

      if (scenario === "clean-empty") {
        assert.isFalse(yield* fileSystem.exists(createdPath));
        assert.equal(branchList, "");
        assert.isNull(projection.thread.worktreePath);
        assert.isNull(projection.thread.branch);
        return;
      }

      // All non-clean scenarios must retain both worktree path, contents, and branch.
      assert.isTrue(yield* fileSystem.exists(createdPath));
      assert.include(branchList, branchName);
      assert.equal(projection.thread.worktreePath, createdPath);
      assert.equal(projection.thread.branch, branchName);
      if (scenario === "untracked-file") {
        assert.equal(
          yield* fileSystem.readFileString(path.join(createdPath, "notes.txt")),
          "setup output\n",
        );
      } else if (scenario === "ignored-only-file") {
        assert.equal(
          yield* fileSystem.readFileString(path.join(createdPath, "secret.ignored")),
          "env=1\n",
        );
      } else if (scenario === "modified-tracked-file") {
        assert.equal(
          yield* fileSystem.readFileString(path.join(createdPath, "tracked.txt")),
          "edited\n",
        );
      } else if (scenario === "branch-advanced" || scenario === "pre-return-hook-commit") {
        assert.equal(
          yield* run(repoRoot, "rev-parse", `refs/heads/${branchName}`),
          expectedCommitSha,
        );
      } else if (scenario === "assume-unchanged-modified") {
        assert.equal(
          yield* fileSystem.readFileString(path.join(createdPath, "tracked.txt")),
          "hidden-edit\n",
        );
      } else if (scenario === "skip-worktree-modified") {
        assert.equal(
          yield* fileSystem.readFileString(path.join(createdPath, "tracked.txt")),
          "skipped-edit\n",
        );
      }
    }).pipe(Effect.provide(harness.layer));
  }).pipe(Effect.provide(layerGit), Effect.scoped);
});

it.live.each(["inspection", "rebound", "terminal"] as const)(
  "retains the checkout and branch when cancellation cannot prove safe removal: %s",
  (scenario) =>
    withGitRepo("launch-retain-", ({ repo, git }) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<string>();
        const inspecting = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        let closes = 0;
        const branch = "feature/retained";
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          git: (service) => ({
            inspectAbandonedWorktree: (input) =>
              scenario === "inspection"
                ? Effect.fail(
                    new GitCommandError({
                      operation: "inspect",
                      command: "git status",
                      cwd: repo,
                      detail: "permission denied",
                    }),
                  )
                : Deferred.succeed(inspecting, undefined).pipe(
                    Effect.andThen(Deferred.await(resume)),
                    Effect.andThen(service.inspectAbandonedWorktree(input)),
                  ),
          }),
          runSetup: ({ worktreePath }) => {
            const completion = Deferred.succeed(entered, worktreePath).pipe(
              Effect.andThen(Effect.never),
            );
            return scenario !== "terminal"
              ? completion
              : Effect.succeed({
                  status: "started" as const,
                  scriptId: "setup",
                  scriptName: "setup",
                  scriptCommand: "sleep 60",
                  cwd: worktreePath,
                  async: false,
                  terminalId: "term-setup",
                  completion,
                });
          },
          closeAndWait: () =>
            Effect.sync(() => {
              closes++;
              return false;
            }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const launched = yield* launches.launch(
            launchInput({
              command: "launch:retain",
              thread: "thread:retain",
              message: "Start",
              workspace: { type: "worktree", baseRef: "main", branch },
            }),
          );
          const worktreePath = yield* Deferred.await(entered);
          const cancel = yield* tracker.cancel(launched.threadId).pipe(Effect.forkChild);
          if (scenario === "rebound") {
            yield* Deferred.await(inspecting);
            yield* launches.launch(
              launchInput({
                command: "launch:bind",
                thread: "thread:bind",
                workspace: { type: "existing_worktree", worktreePath, branch },
              }),
            );
            yield* Deferred.succeed(resume, undefined);
          }
          assert.isTrue(yield* Fiber.join(cancel));
          if (scenario === "terminal") assert.equal(closes, 1);
          const projection = yield* threads.getThreadProjection(launched.threadId);
          assert.equal(projection.thread.worktreePath, worktreePath);
          assert.equal(projection.thread.branch, branch);
          assert.include(yield* git.listLocalBranchNames(repo), branch);
          assert.isTrue(yield* (yield* FileSystem.FileSystem).exists(worktreePath));
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);
it.live(
  "refuses atomic local branch deletion when branch pointer advanced past expectedCommitSha",
  () => {
    const layerGit = GitVcsDriver.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-atomic-branch-" })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const run = (cwd: string, ...args: ReadonlyArray<string>) =>
        git
          .execute({ operation: "atomic-branch-test", cwd, args })
          .pipe(Effect.map((result) => result.stdout.trim()));

      const repoRoot = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-atomic-repo-" }),
      );
      yield* run(repoRoot, "init", "-b", "main");
      yield* run(repoRoot, "config", "user.email", "launch@example.test");
      yield* run(repoRoot, "config", "user.name", "Launch");
      yield* fileSystem.writeFileString(path.join(repoRoot, "a.txt"), "1\n");
      yield* run(repoRoot, "add", ".");
      yield* run(repoRoot, "commit", "-m", "initial");
      const initialSha = yield* run(repoRoot, "rev-parse", "HEAD");

      yield* run(repoRoot, "checkout", "-b", "feature/atomic");
      yield* fileSystem.writeFileString(path.join(repoRoot, "a.txt"), "2\n");
      yield* run(repoRoot, "add", ".");
      yield* run(repoRoot, "commit", "-m", "advanced");
      const advancedSha = yield* run(repoRoot, "rev-parse", "HEAD");
      yield* run(repoRoot, "checkout", "main");

      // Expected SHA is stale -> atomic compare-and-delete must fail and preserve the branch.
      const staleDelete = yield* git
        .deleteLocalBranch({
          cwd: repoRoot,
          refName: "feature/atomic",
          force: false,
          expectedCommitSha: initialSha,
        })
        .pipe(Effect.result);
      assert.equal(staleDelete._tag, "Failure");
      assert.equal(yield* run(repoRoot, "rev-parse", "refs/heads/feature/atomic"), advancedSha);

      // Matching SHA succeeds cleanly.
      yield* git.deleteLocalBranch({
        cwd: repoRoot,
        refName: "feature/atomic",
        force: false,
        expectedCommitSha: advancedSha,
      });
      assert.equal(yield* run(repoRoot, "branch", "--list", "feature/atomic"), "");
    }).pipe(Effect.provide(layerGit), Effect.scoped);
  },
);

it.live(
  "retains multi-repo task folder checkout when another thread binds it during cancellation",
  () =>
    Effect.gen(function* () {
      const state: TaskFoldersTestState = {
        workspaceRoot: "/unset",
        trackedFolders: [],
        thread: null,
      };
      const layerGit = GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-multirepo-bind-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );
      const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
        Layer.provideMerge(layerGit),
        Layer.orDie,
      );
      yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const git = yield* GitVcsDriver.GitVcsDriver;
        const run = (cwd: string, ...args: ReadonlyArray<string>) =>
          git
            .execute({ operation: "multirepo-bind-test", cwd, args })
            .pipe(Effect.map((result) => result.stdout.trim()));

        const shop = yield* fileSystem.realPath(
          yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-multirepo-bind-" }),
        );
        const api = path.join(shop, "api");
        yield* fileSystem.makeDirectory(api, { recursive: true });
        yield* run(api, "init", "-b", "main");
        yield* run(api, "config", "user.email", "launch@example.test");
        yield* run(api, "config", "user.name", "Launch");
        yield* fileSystem.writeFileString(path.join(api, "api.txt"), "v1\n");
        yield* run(api, "add", ".");
        yield* run(api, "commit", "-m", "initial");

        state.workspaceRoot = shop;
        state.trackedFolders = [{ path: api, name: "api" }];

        const entered = yield* Deferred.make<string>();
        const inspectStarted = yield* Deferred.make<void>();
        const allowInspectFinish = yield* Deferred.make<void>();
        const taskFoldersService = yield* TaskFolders.TaskFolders;
        const harness = makeLaunchFixture({
          workspaceRoot: shop,
          taskFolders: Layer.succeed(TaskFolders.TaskFolders, taskFoldersService),
          runSetup: ({ worktreePath }) =>
            Deferred.succeed(entered, worktreePath).pipe(Effect.andThen(Effect.never)),
          git: (service) => ({
            inspectAbandonedWorktree: (input) =>
              Deferred.succeed(inspectStarted, undefined).pipe(
                Effect.andThen(Deferred.await(allowInspectFinish)),
                Effect.andThen(service.inspectAbandonedWorktree(input)),
              ),
          }),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const launched = yield* launches.launch(
            launchInput({
              command: "launch:p0b:multirepo-bind-1",
              thread: "thread:p0b:multirepo-bind-1",
              message: "Start",
              workspace: { type: "worktree", baseRef: "main", branch: "feature/multirepo-bind" },
            }),
          );
          const createdProjectPath = yield* Deferred.await(entered);
          const apiWorktreePath = path.join(createdProjectPath, "api");
          assert.isTrue(yield* fileSystem.exists(apiWorktreePath));

          const cancelFiber = yield* tracker.cancel(launched.threadId).pipe(Effect.forkChild);
          yield* Deferred.await(inspectStarted);

          // Bind a second thread to the nested repo worktree during cancellation inspection.
          yield* launches.launch(
            launchInput({
              command: "launch:p0b:multirepo-bind-2",
              thread: "thread:p0b:multirepo-bind-2",
              workspace: {
                type: "existing_worktree",
                worktreePath: apiWorktreePath,
                branch: "feature/multirepo-bind",
              },
            }),
          );
          yield* Deferred.succeed(allowInspectFinish, undefined);
          assert.isTrue(yield* Fiber.join(cancelFiber));

          // Multi-repo checkout and branch must both survive.
          assert.isTrue(yield* fileSystem.exists(apiWorktreePath));
          assert.include(
            yield* run(api, "branch", "--list", "feature/multirepo-bind"),
            "feature/multirepo-bind",
          );
        }).pipe(Effect.provide(harness.layer));
      }).pipe(Effect.provide(layerTaskFolders), Effect.scoped);
    }),
);
