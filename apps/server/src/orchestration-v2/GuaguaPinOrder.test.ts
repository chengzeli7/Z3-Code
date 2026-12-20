import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { pinOrderKeyBetween } from "@t3tools/shared/pinOrderKey";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by pin order tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:test" },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerPlatformTest = Layer.mergeAll(
  Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
    runForThread: () => Effect.succeed({ status: "no-script" }),
  } as unknown as ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]),
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
  Layer.succeed(SourceControlProviderRegistry.SourceControlProviderRegistry, {
    resolveLink: () => Effect.die("unused"),
  } as unknown as SourceControlProviderRegistry.SourceControlProviderRegistry["Service"]),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-guagua-pin-order-",
});

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(layerServerConfig),
  Layer.provide(layerPlatformTest),
);

const layerTest = Layer.mergeAll(RuntimeLayer.layer, ProjectStore.layer).pipe(
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(CheckpointStore.layer.pipe(Layer.provide(layerVcsDriverRegistryTest))),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(
    Layer.merge(
      ModelManifest.layerTest,
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) =>
          Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
        listInstances: Effect.succeed([providerInstance]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
  ),
  Layer.provide(
    Layer.merge(
      Layer.succeed(GitWorkflow.GitWorkflowService, {
        pruneWorktrees: () => Effect.void,
        createWorktree: () => Effect.succeed({} as never),
      } as unknown as GitWorkflow.GitWorkflowService["Service"]),
      layerNoTaskFolders,
    ),
  ),
  Layer.provide(
    Layer.succeed(ProjectService.ProjectService, {
      getById: () => Effect.succeedNone,
    } as unknown as ProjectService.ProjectService["Service"]),
  ),
  Layer.provideMerge(layerPlatformTest),
);

const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: "2026-12-10T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: modelSelection,
        scripts: [],
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    }),
  );

const createThread = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
}) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${input.threadId}`),
      threadId: input.threadId,
      projectId: input.projectId,
      title: input.title,
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    }),
  );

const pinnedOrderByKey = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const snapshot = yield* orchestrator.getShellSnapshot();
  return snapshot.threads
    .filter((thread) => thread.pinnedAt !== null)
    .toSorted((left, right) => {
      const leftKey = left.pinOrderKey ?? null;
      const rightKey = right.pinOrderKey ?? null;
      if (leftKey !== null && rightKey !== null) {
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : left.id.localeCompare(right.id);
      }
      if (leftKey !== null) return -1;
      if (rightKey !== null) return 1;
      return left.id.localeCompare(right.id);
    })
    .map((thread) => ({ id: thread.id, key: thread.pinOrderKey ?? null }));
});

it.effect("keeps Guagua #1 when pinning new threads and dragging others to top", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const dotProject = ProjectId.make("proj-z3-dot");
    const appProject = ProjectId.make("proj-app");
    yield* seedProject({
      projectId: dotProject,
      title: "Z3 Dot",
      workspaceRoot: "/nonexistent/test/.z3-code-dot",
    });
    yield* seedProject({
      projectId: appProject,
      title: "App",
      workspaceRoot: "/nonexistent/test/app",
    });

    const guagua = ThreadId.make("thread-guagua");
    const first = ThreadId.make("thread-first");
    const second = ThreadId.make("thread-second");
    const third = ThreadId.make("thread-third");

    yield* createThread({ threadId: guagua, projectId: dotProject, title: "呱呱" });
    yield* createThread({ threadId: first, projectId: appProject, title: "First" });
    yield* createThread({ threadId: second, projectId: appProject, title: "Second" });
    yield* createThread({ threadId: third, projectId: appProject, title: "Third" });

    // Pin Guagua first.
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-guagua"),
      threadId: guagua,
      orderKey: "g",
    });

    // Official mobile app tries to pin `first` above Guagua with key < "g".
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-first"),
      threadId: first,
      orderKey: "d",
    });
    let ordered = yield* pinnedOrderByKey;
    assert.deepEqual(
      ordered.map((entry) => entry.id),
      [guagua, first],
    );
    assert.strictEqual(ordered[1]!.key, pinOrderKeyBetween("g", null));

    // Pin `second` with no orderKey — lands between Guagua and `first`.
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-second"),
      threadId: second,
    });
    ordered = yield* pinnedOrderByKey;
    assert.deepEqual(
      ordered.map((entry) => entry.id),
      [guagua, second, first],
    );

    // Pin `third` attempting to jump ahead of Guagua (`orderKey: "b"`) — lands between Guagua and `second`.
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-third"),
      threadId: third,
      orderKey: "b",
    });
    ordered = yield* pinnedOrderByKey;
    assert.deepEqual(
      ordered.map((entry) => entry.id),
      [guagua, third, second, first],
    );

    // Drag `first` to top above Guagua (`orderKey: "b"`) — drops into #2 right after Guagua.
    yield* orchestrator.dispatch({
      type: "thread.pin.reorder",
      commandId: CommandId.make("reorder-first-top"),
      threadId: first,
      orderKey: "b",
    });
    ordered = yield* pinnedOrderByKey;
    assert.deepEqual(
      ordered.map((entry) => entry.id),
      [guagua, first, third, second],
    );

    // Simulate mobile spread-key batch rewrite trying to push Guagua to #2 and `second` to #1.
    yield* orchestrator.dispatch({
      type: "thread.pin.reorder",
      commandId: CommandId.make("batch-second"),
      threadId: second,
      orderKey: "eb",
    });
    yield* orchestrator.dispatch({
      type: "thread.pin.reorder",
      commandId: CommandId.make("batch-guagua"),
      threadId: guagua,
      orderKey: "mb",
    });
    yield* orchestrator.dispatch({
      type: "thread.pin.reorder",
      commandId: CommandId.make("batch-third"),
      threadId: third,
      orderKey: "tb",
    });
    ordered = yield* pinnedOrderByKey;
    assert.strictEqual(ordered[0]!.id, guagua);
    assert.isTrue(ordered.every((entry, idx) => idx === 0 || ordered[idx - 1]!.key! < entry.key!));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("allows unpinning Guagua and restores #1 strictly before all others on re-pin", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const dotProject = ProjectId.make("proj-z3-dot-unpin");
    const appProject = ProjectId.make("proj-app-unpin");
    yield* seedProject({
      projectId: dotProject,
      title: "Z3 Dot",
      workspaceRoot: "/nonexistent/test-unpin/.z3-code-dot",
    });
    yield* seedProject({
      projectId: appProject,
      title: "App",
      workspaceRoot: "/nonexistent/test-unpin/app",
    });

    const guagua = ThreadId.make("thread-guagua-unpin");
    const other = ThreadId.make("thread-other-unpin");

    yield* createThread({ threadId: guagua, projectId: dotProject, title: "呱呱总管" });
    yield* createThread({ threadId: other, projectId: appProject, title: "Other" });

    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-guagua-initial"),
      threadId: guagua,
      orderKey: "g",
    });

    // Unpinning Guagua succeeds unrestricted.
    yield* orchestrator.dispatch({
      type: "thread.unpin",
      commandId: CommandId.make("unpin-guagua"),
      threadId: guagua,
    });
    const unpinnedGuagua = yield* orchestrator.getThreadProjection(guagua);
    assert.isNull(unpinnedGuagua.thread.pinnedAt);
    assert.isNull(unpinnedGuagua.thread.pinOrderKey);

    // Pin another thread freely while Guagua is unpinned.
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-other-while-unpinned"),
      threadId: other,
      orderKey: "e",
    });

    // Re-pin Guagua even with a larger requested orderKey — server places it strictly ahead of `other`.
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("repin-guagua"),
      threadId: guagua,
      orderKey: "z",
    });
    const ordered = yield* pinnedOrderByKey;
    assert.deepEqual(
      ordered.map((entry) => entry.id),
      [guagua, other],
    );
    assert.isTrue(ordered[0]!.key! < ordered[1]!.key!);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("repairs historical conflicts and respects state/main_thread.json", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-guagua-dot-" });
    const dotWorkspace = path.join(tempRoot, ".z3-code-dot");
    yield* fs.makeDirectory(path.join(dotWorkspace, "state"), { recursive: true });

    const dotProject = ProjectId.make("proj-z3-dot-main-file");
    const appProject = ProjectId.make("proj-app-main-file");
    yield* seedProject({
      projectId: dotProject,
      title: "Z3 Dot",
      workspaceRoot: dotWorkspace,
    });
    yield* seedProject({
      projectId: appProject,
      title: "App",
      workspaceRoot: path.join(tempRoot, "app"),
    });

    const mainGuagua = ThreadId.make("thread-main-by-file");
    const legacy = ThreadId.make("thread-legacy");
    const incoming = ThreadId.make("thread-incoming");

    // Write state/main_thread.json pointing to a thread whose title was renamed.
    yield* fs.writeFileString(
      path.join(dotWorkspace, "state", "main_thread.json"),
      JSON.stringify({ thread_id: mainGuagua, title: "Control" }),
    );

    yield* createThread({ threadId: mainGuagua, projectId: dotProject, title: "Control Room" });
    yield* createThread({ threadId: legacy, projectId: appProject, title: "Legacy" });
    yield* createThread({ threadId: incoming, projectId: appProject, title: "Incoming" });

    // Legacy thread pinned first with key "a0" (corrupt historical key), then mainGuagua pinned keyless.
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-legacy-corrupt"),
      threadId: legacy,
      orderKey: "a0",
    });
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-main-guagua"),
      threadId: mainGuagua,
    });

    // Pinning an incoming thread keeps mainGuagua strictly #1 and incoming #2 ahead of legacy.
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-incoming"),
      threadId: incoming,
      orderKey: "0b",
    });

    const ordered = yield* pinnedOrderByKey;
    assert.deepEqual(
      ordered.map((entry) => entry.id),
      [mainGuagua, incoming, legacy],
    );
    assert.isTrue(ordered[0]!.key! < ordered[1]!.key!);
    assert.isTrue(ordered[1]!.key! < ordered[2]!.key!);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("atomically repairs Guagua ahead of historical pins with pinOrderKey <= guaguaKey", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const dotProject = ProjectId.make("proj-z3-dot-historical");
    const appProject = ProjectId.make("proj-app-historical");
    yield* seedProject({
      projectId: dotProject,
      title: "Z3 Dot",
      workspaceRoot: "/nonexistent/test-historical/.z3-code-dot",
    });
    yield* seedProject({
      projectId: appProject,
      title: "App",
      workspaceRoot: "/nonexistent/test-historical/app",
    });

    const guagua = ThreadId.make("thread-guagua-historical");
    const legacy = ThreadId.make("thread-legacy-historical");
    const incoming = ThreadId.make("thread-incoming-historical");

    yield* createThread({ threadId: guagua, projectId: dotProject, title: "Temp" });
    yield* createThread({ threadId: legacy, projectId: appProject, title: "Legacy" });
    yield* createThread({ threadId: incoming, projectId: appProject, title: "Incoming" });

    // Create historical conflict where legacy ("g") sorts before guagua ("m").
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-legacy-first"),
      threadId: legacy,
      orderKey: "g",
    });
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-temp-second"),
      threadId: guagua,
      orderKey: "m",
    });

    // Rename thread to Guagua manager title while still pinned behind legacy.
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("rename-to-guagua"),
      threadId: guagua,
      title: "呱呱",
    });

    // Pinning any new thread repairs Guagua to #1 and places incoming at #2 before legacy.
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-incoming-triggers-repair"),
      threadId: incoming,
      orderKey: "b",
    });

    const ordered = yield* pinnedOrderByKey;
    assert.deepEqual(
      ordered.map((entry) => entry.id),
      [guagua, incoming, legacy],
    );
    assert.isTrue(ordered[0]!.key! < ordered[1]!.key!);
    assert.isTrue(ordered[1]!.key! < ordered[2]!.key!);
    assert.strictEqual(ordered[2]!.key, "g");
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "rejects pull request link, watch, and linkedPullRequest metadata writes on Guagua manager thread",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const dotProject = ProjectId.make("proj-z3-dot-pr-guard");
      yield* seedProject({
        projectId: dotProject,
        title: "Z3 Dot",
        workspaceRoot: "/nonexistent/test-pr-guard/.z3-code-dot",
      });

      const guagua = ThreadId.make("thread-guagua-pr-guard");
      yield* createThread({ threadId: guagua, projectId: dotProject, title: "呱呱" });
      yield* orchestrator.dispatch({
        type: "thread.pin",
        commandId: CommandId.make("pin-guagua-pr-guard"),
        threadId: guagua,
      });

      const linkError = yield* Effect.flip(
        orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make("pr-link-guagua"),
          threadId: guagua,
          host: "github.com",
          repository: "FlowGPT/emochi-android",
          number: 2015,
          url: "https://github.com/FlowGPT/emochi-android/pull/2015",
          source: "agent",
        }),
      );
      assert.strictEqual(linkError._tag, "OrchestratorDispatchError");

      const watchError = yield* Effect.flip(
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-guagua"),
          threadId: guagua,
          host: "github.com",
          repository: "FlowGPT/emochi-android",
          number: 2015,
          watching: true,
          link: {
            url: "https://github.com/FlowGPT/emochi-android/pull/2015",
            source: "agent",
          },
        }),
      );
      assert.strictEqual(watchError._tag, "OrchestratorDispatchError");

      const metaError = yield* Effect.flip(
        orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("pr-meta-guagua"),
          threadId: guagua,
          linkedPullRequest: {
            projectId: dotProject,
            repository: "FlowGPT/emochi-android",
            number: 2015,
            url: "https://github.com/FlowGPT/emochi-android/pull/2015",
          },
        }),
      );
      assert.strictEqual(metaError._tag, "OrchestratorDispatchError");

      const groupError = yield* Effect.flip(
        orchestrator.dispatch({
          type: "thread.group.set",
          commandId: CommandId.make("group-set-guagua"),
          threadId: guagua,
          group: { id: "grp-test", name: "Grouped" },
        }),
      );
      assert.strictEqual(groupError._tag, "OrchestratorDispatchError");

      // Unwatching remains permitted so any legacy watch can still be cleared.
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-unwatch-guagua"),
        threadId: guagua,
        host: "github.com",
        repository: "FlowGPT/emochi-android",
        number: 2015,
        watching: false,
      });

      const shell = yield* orchestrator.getThreadShell(guagua);
      assert.isNotNull(shell);
      assert.deepEqual(shell?.pullRequests ?? [], []);
      assert.isNull(shell?.linkedPullRequest ?? null);
      assert.isNull(shell?.group ?? null);
    }).pipe(Effect.provide(layerTest)),
);
