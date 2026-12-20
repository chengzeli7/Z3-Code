import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadTitleRegenerationService from "./ThreadTitleRegenerationService.ts";
import {
  MAX_TASK_AUTO_CONTINUATIONS,
  MAX_TASK_RECOVERY_REQUESTS,
  RuntimeRecoveryStore,
  makeDiskBackedRuntimeRecoveryStore,
  makeTaskRecoveryKey,
} from "./RuntimeRecoveryStore.ts";

describe("RuntimeRecoveryStore", () => {
  it.effect("shares the persistent ceiling and failed selections across model switches", () =>
    Effect.gen(function* () {
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const store = yield* makeDiskBackedRuntimeRecoveryStore(dir);
      const taskKey = "fallback-root";
      const failedModel = { instanceId: ProviderInstanceId.make("test"), model: "test-model" };
      const base = { taskKey, externalWrites: [], countsAsAutoContinuation: false };
      yield* store.tryReserveExternalRecovery({
        ...base,
        kind: "model_fallback",
        failedModel,
        progressFingerprint: "a",
      });
      const next = yield* makeDiskBackedRuntimeRecoveryStore(dir);
      assert.deepEqual((yield* next.getBudget(taskKey)).failedModels, [failedModel]);
      for (let i = 1; i < MAX_TASK_RECOVERY_REQUESTS; i++) {
        const result = yield* next.tryReserveExternalRecovery({
          ...base,
          kind: "stale_session",
          progressFingerprint: String(i),
        });
        assert.isTrue(result.allowed);
      }
      const stopped = yield* next.tryReserveExternalRecovery({
        ...base,
        kind: "model_fallback",
        failedModel,
        progressFingerprint: "b",
      });
      assert.isFalse(stopped.allowed);
      assert.equal(stopped.reason, "task_recovery_budget_exhausted");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "persists recovery budgets and external writes across store restarts without resetting",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const storageDir = path.join(dir, "runtime-recovery");
        const taskKey = makeTaskRecoveryKey(
          ThreadId.make("thread-persist"),
          RunId.make("run-root"),
        );

        const store1 = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);
        const d1 = yield* store1.planAndCommitRecovery({
          taskKey,
          classification: {
            category: "transient_transport_or_rate_limit",
            reason: "transient_upstream_error",
            requiresCleanSession: false,
            retryAfterMs: null,
            skipInPlaceCompaction: false,
            dropAttachmentsOnCleanResume: false,
          },
          progressFingerprint: "tools=1|text=100",
          hadProgress: true,
          externalWrites: [
            {
              itemId: "item-1",
              kind: "feishu_write",
              summary: "shell: lark-cli im +messages send",
              state: "completed",
              updatedAt: "2026-12-16T10:00:00.000Z",
            },
          ],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(d1.decision, "recover");
        assert.equal(d1.nextState.totalRecoveryRequests, 1);

        // Simulate server restart by constructing a brand-new disk-backed store pointing at the same dir.
        const store2 = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);
        const reloaded = yield* store2.getBudget(taskKey);
        assert.equal(reloaded.totalRecoveryRequests, 1);
        assert.equal(reloaded.transientRetries, 1);
        assert.equal(reloaded.externalWrites.length, 1);
        assert.equal(reloaded.externalWrites[0]?.state, "completed");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces zero-progress circuit breaker after 2 consecutive zero-progress attempts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const store = yield* makeDiskBackedRuntimeRecoveryStore(path.join(dir, "rr"));
        const taskKey = makeTaskRecoveryKey(ThreadId.make("thread-zp"), RunId.make("run-zp"));

        const classification = {
          category: "transient_transport_or_rate_limit" as const,
          reason: "transient_upstream_error",
          requiresCleanSession: false,
          retryAfterMs: null,
          skipInPlaceCompaction: false,
          dropAttachmentsOnCleanResume: false,
        };
        // Attempt 1: establishes baseline fingerprint
        const r1 = yield* store.planAndCommitRecovery({
          taskKey,
          classification,
          progressFingerprint: "tools=1|text=50",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(r1.decision, "recover");

        // Attempt 2: same fingerprint -> consecutiveZeroProgress = 1 (still allowed once)
        const r2 = yield* store.planAndCommitRecovery({
          taskKey,
          classification,
          progressFingerprint: "tools=1|text=50",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(r2.decision, "recover");
        assert.equal(r2.nextState.consecutiveZeroProgress, 1);

        // Attempt 3: still same fingerprint -> consecutiveZeroProgress = 2 -> hard breaker trips!
        const r3 = yield* store.planAndCommitRecovery({
          taskKey,
          classification,
          progressFingerprint: "tools=1|text=50",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(r3.decision, "stop");
        if (r3.decision === "stop") {
          assert.equal(r3.reason, "zero_progress_circuit_open");
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces state-jitter escalation (1 light + 1 controlled), auto-continuation <= 2, and total budget <= 5",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const store = yield* makeDiskBackedRuntimeRecoveryStore(path.join(dir, "rr"));
        const taskKey = makeTaskRecoveryKey(ThreadId.make("thread-caps"), RunId.make("run-caps"));

        const jitter = {
          category: "suspected_state_jitter" as const,
          reason: "mid_turn_opaque_400",
          requiresCleanSession: false,
          retryAfterMs: null,
          skipInPlaceCompaction: true,
          dropAttachmentsOnCleanResume: false,
        };
        // 1st state jitter -> light retry in place
        const j1 = yield* store.planAndCommitRecovery({
          taskKey,
          classification: jitter,
          progressFingerprint: "step=1",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(j1.decision, "recover");
        if (j1.decision === "recover") assert.equal(j1.strategy, "retry_in_place");

        // 2nd state jitter (with new progress) -> controlled clean-session resume (autoContinuation 1/2)
        const j2 = yield* store.planAndCommitRecovery({
          taskKey,
          classification: jitter,
          progressFingerprint: "step=2",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(j2.decision, "recover");
        if (j2.decision === "recover") {
          assert.equal(j2.strategy, "clean_session_resume");
          assert.equal(j2.nextState.autoContinuations, 1);
        }

        // 3rd state jitter -> blocked by state jitter cap
        const j3 = yield* store.planAndCommitRecovery({
          taskKey,
          classification: jitter,
          progressFingerprint: "step=3",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(j3.decision, "stop");

        // Context overflow -> allowed once (autoContinuation 2/2, total 3/5)
        const c1 = yield* store.planAndCommitRecovery({
          taskKey,
          classification: {
            category: "context_overflow",
            reason: "context_window_exceeded",
            requiresCleanSession: false,
            retryAfterMs: null,
            skipInPlaceCompaction: false,
            dropAttachmentsOnCleanResume: false,
          },
          progressFingerprint: "step=4",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: true,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(c1.decision, "recover");
        if (c1.decision === "recover") {
          assert.equal(c1.strategy, "compact_and_resume");
          assert.equal(c1.nextState.autoContinuations, MAX_TASK_AUTO_CONTINUATIONS);
        }

        // 2 more transient retries reach totalRecoveryRequests = 5 (MAX_TASK_RECOVERY_REQUESTS)
        for (const step of ["step=5", "step=6"]) {
          const t = yield* store.planAndCommitRecovery({
            taskKey,
            classification: {
              category: "transient_transport_or_rate_limit",
              reason: "transient_upstream_error",
              requiresCleanSession: false,
              retryAfterMs: null,
              skipInPlaceCompaction: false,
              dropAttachmentsOnCleanResume: false,
            },
            progressFingerprint: step,
            hadProgress: true,
            externalWrites: [],
            supportsNativeCompaction: false,
            threadDisposition: "reusable",
            random: 0.5,
          });
          assert.equal(t.decision, "recover");
        }

        // 6th recovery request -> blocked by total task budget cap (5)
        const exhausted = yield* store.planAndCommitRecovery({
          taskKey,
          classification: {
            category: "transient_transport_or_rate_limit",
            reason: "transient_upstream_error",
            requiresCleanSession: false,
            retryAfterMs: null,
            skipInPlaceCompaction: false,
            dropAttachmentsOnCleanResume: false,
          },
          progressFingerprint: "step=7",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(exhausted.decision, "stop");
        if (exhausted.decision === "stop") {
          assert.equal(exhausted.reason, "task_recovery_budget_exhausted");
          assert.equal(exhausted.nextState.totalRecoveryRequests, MAX_TASK_RECOVERY_REQUESTS);
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("writes strictly redacted diagnostic evidence files without leaking secrets", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const store = yield* makeDiskBackedRuntimeRecoveryStore(path.join(dir, "rr"));
      const evidencePath = yield* store.recordFailureEvidence({
        recordedAt: "2026-12-16T10:00:00.000Z",
        taskKey: "thread-e:run-e",
        threadId: ThreadId.make("thread-e"),
        runId: RunId.make("run-e"),
        attemptId: RunAttemptId.make("attempt-e"),
        driver: ProviderDriverKind.make("antigravity"),
        model: "gemini-4-neon",
        category: "suspected_state_jitter",
        reason: "mid_turn_opaque_400",
        failure: {
          class: "provider_error",
          code: "INVALID_ARGUMENT",
          message:
            'curl --token cli_space_token_999 -H "Authorization: Bearer top_secret_bearer_xyz" -H "Cookie: session=secret_cookie_123" api_key="sk-secretkey1234567890"',
          retryable: true,
        },
        progressFingerprint: "tools=1",
        tailContextSummary: [
          "https://open.feishu.cn/open-apis/bot/v2/hook/feishu_webhook_path_secret_777?access_token=secret_query_val",
        ],
        externalWrites: [],
        budget: {
          totalRecoveryRequests: 1,
          autoContinuations: 0,
          transientRetries: 0,
          stateJitterLightRetries: 1,
          stateJitterControlledResumes: 0,
          contextOverflowRecoveries: 0,
          consecutiveZeroProgress: 0,
          circuitTrippedReason: null,
        },
      });
      assert.isNotNull(evidencePath);
      const raw = yield* fs.readFileString(evidencePath!);
      assert.notInclude(raw, "cli_space_token_999");
      assert.notInclude(raw, "top_secret_bearer_xyz");
      assert.notInclude(raw, "secret_cookie_123");
      assert.notInclude(raw, "sk-secretkey1234567890");
      assert.notInclude(raw, "feishu_webhook_path_secret_777");
      assert.notInclude(raw, "/open-apis/bot/v2/hook");
      assert.notInclude(raw, "secret_query_val");
      assert.include(raw, "[REDACTED]");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "immediately pauses for manual confirmation on first failure with an in_progress external write and shares budget across adapter/stale-session reservations",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const storageDir = path.join(dir, "rr-guard");
        const store = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);
        const writeTaskKey = makeTaskRecoveryKey(
          ThreadId.make("thread-write-guard"),
          RunId.make("run-write-guard"),
        );

        // Immediately persisted in_progress external write survives restart and blocks first failure auto-replay.
        yield* store.persistExternalWrites(writeTaskKey, [
          {
            itemId: "item-push-1",
            kind: "git_remote_write",
            summary: "op=git:push ref=deadbeef1234",
            state: "in_progress",
            updatedAt: "2026-12-16T10:00:00.000Z",
          },
        ]);
        const reloadedStore = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);
        const stopDecision = yield* reloadedStore.planAndCommitRecovery({
          taskKey: writeTaskKey,
          classification: {
            category: "transient_transport_or_rate_limit",
            reason: "transient_upstream_error",
            requiresCleanSession: false,
            retryAfterMs: null,
            skipInPlaceCompaction: false,
            dropAttachmentsOnCleanResume: false,
          },
          progressFingerprint: "tools=0|writes_open=1",
          hadProgress: true,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(stopDecision.decision, "stop");
        if (stopDecision.decision === "stop") {
          assert.isTrue(stopDecision.manualConfirmationRequired);
          assert.equal(stopDecision.reason, "external_write_unknown_outcome_requires_confirmation");
        }

        // Adapter retries and stale-session recoveries share the exact same task budget.
        const sharedKey = makeTaskRecoveryKey(
          ThreadId.make("thread-shared"),
          RunId.make("run-shared"),
        );
        const r1 = yield* reloadedStore.tryReserveExternalRecovery({
          taskKey: sharedKey,
          kind: "stale_session",
          progressFingerprint: "step=1",
          externalWrites: [],
          countsAsAutoContinuation: true,
        });
        assert.isTrue(r1.allowed);
        assert.equal(r1.nextState.autoContinuations, 1);

        const r2 = yield* reloadedStore.tryReserveExternalRecovery({
          taskKey: sharedKey,
          kind: "adapter_retry",
          progressFingerprint: "step=2",
          externalWrites: [],
          countsAsAutoContinuation: true,
        });
        assert.isTrue(r2.allowed);
        assert.equal(r2.nextState.autoContinuations, 2);

        // 3rd auto-continuation across stale-session/adapter is blocked by MAX_TASK_AUTO_CONTINUATIONS (2).
        const r3 = yield* reloadedStore.tryReserveExternalRecovery({
          taskKey: sharedKey,
          kind: "restart_continuation",
          progressFingerprint: "step=3",
          externalWrites: [],
          countsAsAutoContinuation: true,
        });
        assert.isFalse(r3.allowed);
        assert.equal(r3.reason, "auto_continuation_cap_reached");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "preserves a corrupted budgets.json file untouched and safely pauses automatic recovery",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const storageDir = path.join(dir, "rr-corrupt");
        yield* fs.makeDirectory(storageDir, { recursive: true });
        const budgetsPath = path.join(storageDir, "budgets.json");
        const corruptContent = '{"version":1,"tasks":"NOT_A_VALID_RECORD"}';
        yield* fs.writeFileString(budgetsPath, corruptContent);

        const store = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);
        const taskKey = makeTaskRecoveryKey(
          ThreadId.make("thread-corrupt"),
          RunId.make("run-corrupt"),
        );

        const decision = yield* store.planAndCommitRecovery({
          taskKey,
          classification: {
            category: "transient_transport_or_rate_limit",
            reason: "transient_upstream_error",
            requiresCleanSession: false,
            retryAfterMs: null,
            skipInPlaceCompaction: false,
            dropAttachmentsOnCleanResume: false,
          },
          progressFingerprint: "tools=0",
          hadProgress: false,
          externalWrites: [],
          supportsNativeCompaction: false,
          threadDisposition: "reusable",
          random: 0.5,
        });
        assert.equal(decision.decision, "stop");
        if (decision.decision === "stop") {
          assert.isTrue(decision.manualConfirmationRequired);
          assert.equal(decision.reason, "recovery_store_corrupted_or_unreadable");
        }

        const reserved = yield* store.tryReserveExternalRecovery({
          taskKey,
          kind: "restart_continuation",
          progressFingerprint: "tools=0",
          externalWrites: [],
          countsAsAutoContinuation: true,
        });
        assert.isFalse(reserved.allowed);
        assert.equal(reserved.reason, "recovery_store_corrupted_or_unreadable");

        // The corrupted file on disk must NEVER be overwritten with empty state.
        const stillOnDisk = yield* fs.readFileString(budgetsPath);
        assert.equal(stillOnDisk, corruptContent);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "EffectWorker captures and injects the shared disk-backed RuntimeRecoveryStore into RestartContinuation",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const storageDir = path.join(dir, "worker-shared-rr");
        const diskStore = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);

        const blockedThreadId = ThreadId.make("thread:worker-blocked");
        const blockedRunId = RunId.make("run:worker-blocked");
        const cleanThreadId = ThreadId.make("thread:worker-clean");
        const cleanRunId = RunId.make("run:worker-clean");
        const now = yield* DateTime.now;
        const providerInstanceId = ProviderInstanceId.make("antigravity");

        // Pre-persist an in_progress external write ONLY in the disk-backed store (empty turnItems in projection).
        yield* diskStore.persistExternalWrites(makeTaskRecoveryKey(blockedThreadId, blockedRunId), [
          {
            itemId: "item-disk-only-push",
            kind: "git_remote_write",
            summary: "op=git:push ref=1234567890ab",
            state: "in_progress",
            updatedAt: DateTime.formatIso(now),
          },
        ]);

        const dispatched: Array<ThreadId> = [];
        const makeRunRecord = (threadId: ThreadId, runId: RunId) => {
          const userMessageId = MessageId.make(`msg:${runId}`);
          const attemptId = RunAttemptId.make(`attempt:${runId}`);
          return {
            thread: {
              id: threadId,
              projectId: ProjectId.make("project:worker-rr"),
              providerInstanceId,
              status: "cancelled",
              archivedAt: null,
              deletedAt: null,
              settledOverride: null,
              snoozedUntil: null,
              lineage: {
                relationshipToParent: null,
                parentThreadId: null,
                forkedFrom: null,
              },
            },
            messages: [
              {
                id: userMessageId,
                role: "user",
                text: "finish deployment",
                attachments: [],
                createdBy: "user",
                creationSource: "web",
              },
            ],
            runs: [
              {
                id: runId,
                threadId,
                ordinal: 1,
                status: "cancelled",
                providerInstanceId,
                userMessageId,
                activeAttemptId: attemptId,
                modelSelection: { provider: "antigravity", model: "gemini-4-neon" },
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                cancelReason: "server_restart",
              },
            ],
            providerTurns: [
              {
                id: `pturn:${runId}`,
                runId,
                runAttemptId: attemptId,
                ordinal: 1,
                status: "cancelled",
                cancelReason: "server_restart",
              },
            ],
            attempts: [{ id: attemptId, runId, status: "cancelled" }],
            runtimeRequests: [],
            turnItems: [],
          };
        };

        const executorLayer = EffectWorker.layerExecutor.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(RuntimeRecoveryStore, diskStore),
              Layer.succeed(RunFinalizationService.RunFinalizationService, {} as never),
              Layer.succeed(CheckpointRollbackService.CheckpointRollbackServiceV2, {} as never),
              Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {} as never),
              Layer.succeed(ProviderTurnControlService.ProviderTurnControlServiceV2, {} as never),
              Layer.succeed(ProviderTurnStartService.ProviderTurnStartServiceV2, {} as never),
              Layer.succeed(RuntimeRequestService.RuntimeRequestServiceV2, {} as never),
              Layer.succeed(
                ThreadTitleRegenerationService.ThreadTitleRegenerationService,
                {} as never,
              ),
              Layer.succeed(ProjectionStore.ProjectionStoreV2, {} as never),
              Layer.succeed(ProjectionMaintenance.ProjectionMaintenanceV2, {} as never),
              Layer.succeed(ServerSettings.ServerSettingsService, {
                getSettings: Effect.succeed({
                  continueThreadsAfterServerUpdate: true,
                  projectSettingsOverrides: {},
                  projectSettingsFolded: true,
                } as never),
              } as never),
              Layer.succeed(ThreadManagementService.ThreadManagementService, {
                getThreadRecords: (threadId: ThreadId) =>
                  Effect.succeed(
                    makeRunRecord(
                      threadId,
                      threadId === blockedThreadId ? blockedRunId : cleanRunId,
                    ) as never,
                  ),
                dispatch: (cmd: { readonly type: string; readonly threadId?: ThreadId }) =>
                  Effect.sync(() => {
                    if (cmd.type === "message.dispatch" && cmd.threadId !== undefined) {
                      dispatched.push(cmd.threadId);
                    }
                  }).pipe(Effect.as({ storedEvents: [], replayed: false })),
                recoverDelegatedTask: () => Effect.void,
              } as never),
            ),
          ),
        );

        // Execute WITHOUT providing RuntimeRecoveryStore to the caller fiber; EffectWorker MUST
        // use its captured disk-backed store rather than falling back to the empty default store.
        yield* Effect.gen(function* () {
          const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
          yield* executor.execute({
            id: "eff:blocked" as never,
            threadId: blockedThreadId,
            request: {
              type: "provider-runtime.continue",
              sourceRunId: blockedRunId,
            },
          } as never);
          yield* executor.execute({
            id: "eff:clean" as never,
            threadId: cleanThreadId,
            request: {
              type: "provider-runtime.continue",
              sourceRunId: cleanRunId,
            },
          } as never);
        }).pipe(Effect.provide(executorLayer));

        // Blocked run MUST NOT dispatch because diskStore has an in_progress external write.
        assert.deepEqual(dispatched, [cleanThreadId]);

        // Clean run's restart continuation MUST be persisted into the SAME disk-backed store file.
        const reloaded = yield* makeDiskBackedRuntimeRecoveryStore(storageDir);
        const cleanBudget = yield* reloaded.getBudget(
          makeTaskRecoveryKey(cleanThreadId, cleanRunId),
        );
        assert.equal(cleanBudget.autoContinuations, 1);
        assert.equal(cleanBudget.totalRecoveryRequests, 1);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
