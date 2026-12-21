// oxlint-disable effecttsgo/node-builtin-import -- tests seed isolated temp SQLite fixtures and verify files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type * as NodeWorkerThreads from "node:worker_threads";
import * as NodeSqlite from "node:sqlite";

import * as NodeCryptoService from "@effect/platform-node/NodeCrypto";
import * as FetchHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { assert, describe, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { Command } from "effect/cli";

import { doctorCommand } from "../../cli/doctor.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as AntigravityRetention from "./AntigravityRetention.ts";

const DAY_MS = 86_400_000;
const NOW_MS = Date.parse("2026-12-20T12:00:00.000Z");

const NO_OPEN_CONVERSATIONS: AntigravityRetention.OpenConversationDetector = () =>
  Effect.succeed({ openConversationIds: new Set<string>(), uncertain: false });

const testLayer = Layer.mergeAll(
  AntigravityRetention.layer,
  ProcessRunner.layer,
  NetService.layer,
  Layer.succeed(HostProcess.Environment, {}),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoService.layer)));

function createOwnershipSchema(db: NodeSqlite.DatabaseSync) {
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      deleted_at TEXT,
      updated_at TEXT,
      archived_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_provider_threads (
      provider_thread_id TEXT PRIMARY KEY,
      thread_id TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_provider_sessions (
      provider_session_id TEXT PRIMARY KEY,
      thread_id TEXT,
      provider TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_runtime_requests (
      request_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_subagents (
      subagent_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_effect_outbox (
      outbox_id TEXT PRIMARY KEY,
      thread_id TEXT,
      status TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      item_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
  `);
}

function isoDaysAgo(days: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(NOW_MS - days * DAY_MS));
}

async function setFileMtimeDaysAgo(filePath: string, days: number) {
  const targetSeconds = (NOW_MS - days * DAY_MS) / 1000;
  await NodeFSP.utimes(filePath, targetSeconds, targetSeconds);
}

async function seedConversationFiles(input: {
  readonly acpDir: string;
  readonly conversationId: string;
  readonly ageDays: number;
  readonly brainBytes?: number;
  readonly dbBytes?: number;
  readonly extraBrainFiles?: Readonly<Record<string, string>>;
}) {
  const brainDir = NodePath.join(input.acpDir, "brain", input.conversationId);
  const logsDir = NodePath.join(brainDir, ".system_generated", "logs");
  const convDir = NodePath.join(input.acpDir, "conversations");
  const annDir = NodePath.join(input.acpDir, "annotations");

  await NodeFSP.mkdir(logsDir, { recursive: true });
  await NodeFSP.mkdir(convDir, { recursive: true });
  await NodeFSP.mkdir(annDir, { recursive: true });

  const transcriptPath = NodePath.join(logsDir, "transcript.jsonl");
  await NodeFSP.writeFile(transcriptPath, "x".repeat(input.brainBytes ?? 1024));
  await setFileMtimeDaysAgo(transcriptPath, input.ageDays);

  if (input.extraBrainFiles !== undefined) {
    for (const [relativePath, content] of Object.entries(input.extraBrainFiles)) {
      const fullPath = NodePath.join(brainDir, relativePath);
      await NodeFSP.mkdir(NodePath.dirname(fullPath), { recursive: true });
      await NodeFSP.writeFile(fullPath, content);
      await setFileMtimeDaysAgo(fullPath, input.ageDays);
    }
  }
  await setFileMtimeDaysAgo(logsDir, input.ageDays);
  await setFileMtimeDaysAgo(brainDir, input.ageDays);

  const dbFile = NodePath.join(convDir, `${input.conversationId}.db`);
  const walFile = NodePath.join(convDir, `${input.conversationId}.db-wal`);
  const shmFile = NodePath.join(convDir, `${input.conversationId}.db-shm`);
  const annFile = NodePath.join(annDir, `${input.conversationId}.pbtxt`);

  await NodeFSP.writeFile(dbFile, Buffer.alloc(input.dbBytes ?? 2048, 1));
  await NodeFSP.writeFile(walFile, Buffer.alloc(512, 2));
  await NodeFSP.writeFile(shmFile, Buffer.alloc(128, 3));
  await NodeFSP.writeFile(annFile, "annotation");

  await setFileMtimeDaysAgo(dbFile, input.ageDays);
  await setFileMtimeDaysAgo(walFile, input.ageDays);
  // Deliberately leave .db-shm recent to verify read-only scanners touching .db-shm do not mask real age.
  await setFileMtimeDaysAgo(shmFile, 0.1);
  await setFileMtimeDaysAgo(annFile, input.ageDays);
}

async function seedProtectedProfileFiles(profileDir: string) {
  const acpDir = NodePath.join(profileDir, "antigravity-acp");
  const configDir = NodePath.join(profileDir, "config");
  const mcpDir = NodePath.join(acpDir, "mcp");
  const skillsDir = NodePath.join(configDir, "skills");
  const rulesDir = NodePath.join(configDir, "rules");

  await NodeFSP.mkdir(acpDir, { recursive: true });
  await NodeFSP.mkdir(mcpDir, { recursive: true });
  await NodeFSP.mkdir(skillsDir, { recursive: true });
  await NodeFSP.mkdir(rulesDir, { recursive: true });

  await NodeFSP.writeFile(NodePath.join(profileDir, "GEMINI.md"), "# rules");
  await NodeFSP.writeFile(NodePath.join(profileDir, "t3-runtime-modes.json"), "{}");
  await NodeFSP.writeFile(NodePath.join(configDir, "config.json"), "{}");
  await NodeFSP.writeFile(NodePath.join(configDir, "mcp_config.json"), "{}");
  await NodeFSP.writeFile(NodePath.join(skillsDir, "custom.md"), "skill");
  await NodeFSP.writeFile(NodePath.join(rulesDir, "rule.md"), "rule");
  await NodeFSP.writeFile(NodePath.join(acpDir, "antigravity-oauth-token"), "secret-token");
  await NodeFSP.writeFile(NodePath.join(acpDir, "acp_token.json"), "{}");
  await NodeFSP.writeFile(NodePath.join(acpDir, "settings.json"), "{}");
  await NodeFSP.writeFile(NodePath.join(acpDir, "conversation_summaries.db"), "summaries");
  await NodeFSP.writeFile(NodePath.join(mcpDir, "server.json"), "{}");
}

function insertThread(
  db: NodeSqlite.DatabaseSync,
  input: {
    readonly threadId: string;
    readonly updatedDaysAgo: number;
    readonly pinned?: boolean;
    readonly archived?: boolean;
    readonly settled?: boolean;
    readonly deleted?: boolean;
    readonly settledOverride?: string | null;
    readonly conversationId?: string;
  },
) {
  const updatedAt = isoDaysAgo(input.updatedDaysAgo);
  const deletedAt = input.deleted ? updatedAt : null;
  const archivedAt = input.archived ? updatedAt : null;
  const payload = {
    id: input.threadId,
    updatedAt,
    deletedAt,
    archivedAt,
    pinnedAt: input.pinned ? updatedAt : null,
    settledAt: input.settled ? updatedAt : null,
    settledOverride: input.settledOverride ?? null,
  };
  db.prepare(
    `INSERT INTO orchestration_v2_projection_threads (thread_id, deleted_at, updated_at, archived_at, payload_json)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(input.threadId, deletedAt, updatedAt, archivedAt, JSON.stringify(payload));

  if (input.conversationId !== undefined) {
    db.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads (provider_thread_id, thread_id, payload_json)
       VALUES (?, ?, ?)`,
    ).run(
      `provider-thread:antigravity:${input.conversationId}`,
      input.threadId,
      JSON.stringify({
        driver: "antigravity",
        appThreadId: input.threadId,
        status: "idle",
        nativeThreadRef: { driver: "antigravity", nativeId: input.conversationId },
      }),
    );
  }
}

describe("AntigravityRetention", () => {
  it.effect(
    "protects active, running, pinned, hot-window, open-fd, and linked child sessions while reclaiming expired settled/archived/orphan history oldest-first",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const retention = yield* AntigravityRetention.AntigravityRetention;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-ag-retention-" }),
        );
        const stateDir = path.join(baseDir, "userdata");
        const dbPath = path.join(stateDir, "statev2.sqlite");
        const mediaSnapshotsDir = path.join(stateDir, "media-snapshots");
        const profileDir = path.join(stateDir, "providers", "antigravity", "profile-a");
        const acpDir = path.join(profileDir, "antigravity-acp");

        yield* fs.makeDirectory(mediaSnapshotsDir, { recursive: true });
        yield* Effect.promise(() => seedProtectedProfileFiles(profileDir));

        const ids = {
          pinnedOld: "11111111-1111-4111-8111-111111111111",
          pinnedChildOld: "11111111-1111-4111-8111-222222222222",
          activeUnsettledOld: "22222222-2222-4222-8222-222222222222",
          runningSettledOld: "33333333-3333-4333-8333-333333333333",
          pendingReqOld: "44444444-4444-4444-8444-444444444444",
          openFdOld: "55555555-5555-4555-8555-555555555555",
          hotSettledRecent: "66666666-6666-4666-8666-666666666666",
          expiredSettledOldest: "77777777-7777-4777-8777-777777777777",
          expiredArchived: "88888888-8888-4888-8888-888888888888",
          expiredOrphan: "99999999-9999-4999-8999-999999999999",
        } as const;

        yield* Effect.promise(async () => {
          const db = new NodeSqlite.DatabaseSync(dbPath);
          createOwnershipSchema(db);
          insertThread(db, {
            threadId: "t-pinned",
            updatedDaysAgo: 30,
            pinned: true,
            conversationId: ids.pinnedOld,
          });
          insertThread(db, {
            threadId: "t-active",
            updatedDaysAgo: 30,
            conversationId: ids.activeUnsettledOld,
          });
          insertThread(db, {
            threadId: "t-running",
            updatedDaysAgo: 30,
            settled: true,
            conversationId: ids.runningSettledOld,
          });
          db.prepare(
            "INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, status) VALUES (?, ?, ?)",
          ).run("run-1", "t-running", "running");
          insertThread(db, {
            threadId: "t-pending",
            updatedDaysAgo: 30,
            settled: true,
            conversationId: ids.pendingReqOld,
          });
          db.prepare(
            "INSERT INTO orchestration_v2_projection_runtime_requests (request_id, thread_id, status) VALUES (?, ?, ?)",
          ).run("req-1", "t-pending", "pending");
          insertThread(db, {
            threadId: "t-open",
            updatedDaysAgo: 30,
            settled: true,
            conversationId: ids.openFdOld,
          });
          insertThread(db, {
            threadId: "t-hot",
            updatedDaysAgo: 5,
            settled: true,
            conversationId: ids.hotSettledRecent,
          });
          insertThread(db, {
            threadId: "t-expired-settled",
            updatedDaysAgo: 25,
            settled: true,
            conversationId: ids.expiredSettledOldest,
          });
          insertThread(db, {
            threadId: "t-expired-archived",
            updatedDaysAgo: 18,
            archived: true,
            conversationId: ids.expiredArchived,
          });
          db.close();

          await seedConversationFiles({
            acpDir,
            conversationId: ids.pinnedOld,
            ageDays: 30,
            extraBrainFiles: {
              [`.system_generated/subagents/${ids.pinnedChildOld}.json`]: JSON.stringify({
                conversationId: ids.pinnedChildOld,
              }),
            },
          });
          await seedConversationFiles({ acpDir, conversationId: ids.pinnedChildOld, ageDays: 30 });
          await seedConversationFiles({
            acpDir,
            conversationId: ids.activeUnsettledOld,
            ageDays: 30,
          });
          await seedConversationFiles({
            acpDir,
            conversationId: ids.runningSettledOld,
            ageDays: 30,
          });
          await seedConversationFiles({ acpDir, conversationId: ids.pendingReqOld, ageDays: 30 });
          await seedConversationFiles({ acpDir, conversationId: ids.openFdOld, ageDays: 30 });
          await seedConversationFiles({
            acpDir,
            conversationId: ids.hotSettledRecent,
            ageDays: 5,
            brainBytes: 50_000,
          });
          await seedConversationFiles({
            acpDir,
            conversationId: ids.expiredSettledOldest,
            ageDays: 25,
            brainBytes: 10_000,
          });
          await seedConversationFiles({
            acpDir,
            conversationId: ids.expiredArchived,
            ageDays: 18,
            brainBytes: 10_000,
          });
          await seedConversationFiles({
            acpDir,
            conversationId: ids.expiredOrphan,
            ageDays: 20,
            brainBytes: 10_000,
          });
        });

        const detectOpen: AntigravityRetention.OpenConversationDetector = () =>
          Effect.succeed({
            openConversationIds: new Set([ids.openFdOld]),
            uncertain: false,
          });

        // 1. Dry-run must identify exact 3 reclaimables and delete NOTHING.
        const dryRunResult = yield* retention.apply({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          policy: { retainDays: 14, maxBytes: 1024 },
          detectOpenConversationIds: detectOpen,
          dryRun: true,
        });
        assert.isTrue(dryRunResult.dryRun);
        assert.equal(dryRunResult.removedConversations, 0);
        assert.equal(dryRunResult.plan.summary.totalConversations, 10);
        assert.equal(dryRunResult.plan.summary.protectedConversations, 7);
        assert.equal(dryRunResult.plan.summary.reclaimableConversations, 3);
        assert.equal(dryRunResult.plan.summary.protectedByReason.pinned, 2);
        assert.equal(dryRunResult.plan.summary.protectedByReason["active-thread"], 1);
        assert.equal(dryRunResult.plan.summary.protectedByReason["active-runtime"], 2);
        assert.equal(dryRunResult.plan.summary.protectedByReason["open-by-process"], 1);
        assert.equal(dryRunResult.plan.summary.protectedByReason["hot-window"], 1);
        assert.isTrue(yield* fs.exists(path.join(acpDir, "brain", ids.expiredSettledOldest)));
        assert.isTrue(yield* fs.exists(path.join(acpDir, "brain", ids.expiredOrphan)));

        // 2. Budget cap test: keep total under a ceiling that only needs the 2 oldest (25d, 20d) removed, keeping 18d.
        const totalBytes = dryRunResult.plan.summary.totalBytes;
        const oldestTwo = dryRunResult.plan.entries.filter(
          (entry) =>
            entry.conversationId === ids.expiredSettledOldest ||
            entry.conversationId === ids.expiredOrphan,
        );
        const oldestTwoBytes = oldestTwo.reduce((sum, entry) => sum + entry.totalBytes, 0);
        const budgetedPlan = yield* retention.inspect({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          policy: { retainDays: 14, maxBytes: totalBytes - oldestTwoBytes + 10 },
          detectOpenConversationIds: detectOpen,
        });
        assert.equal(budgetedPlan.summary.reclaimableConversations, 2);
        assert.equal(budgetedPlan.summary.keptWithinBudgetConversations, 1);
        const reclaimIds = budgetedPlan.entries
          .filter((entry) => entry.decision.action === "reclaim")
          .map((entry) => entry.conversationId);
        assert.deepEqual(reclaimIds, [ids.expiredSettledOldest, ids.expiredOrphan]);

        // 3. Apply full 14-day cleanup and verify only the 3 expired conversations vanish;
        //    all protected sessions + config/credentials/MCP/skills/rules stay intact!
        const applied = yield* retention.apply({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          policy: { retainDays: 14, maxBytes: null },
          detectOpenConversationIds: detectOpen,
          dryRun: false,
        });
        assert.equal(applied.removedConversations, 3);
        assert.equal(applied.failedConversations, 0);

        for (const removedId of [
          ids.expiredSettledOldest,
          ids.expiredArchived,
          ids.expiredOrphan,
        ]) {
          assert.isFalse(yield* fs.exists(path.join(acpDir, "brain", removedId)));
          assert.isFalse(yield* fs.exists(path.join(acpDir, "conversations", `${removedId}.db`)));
          assert.isFalse(yield* fs.exists(path.join(acpDir, "annotations", `${removedId}.pbtxt`)));
        }
        for (const keptId of [
          ids.pinnedOld,
          ids.pinnedChildOld,
          ids.activeUnsettledOld,
          ids.runningSettledOld,
          ids.pendingReqOld,
          ids.openFdOld,
          ids.hotSettledRecent,
        ]) {
          assert.isTrue(yield* fs.exists(path.join(acpDir, "brain", keptId)));
          assert.isTrue(yield* fs.exists(path.join(acpDir, "conversations", `${keptId}.db`)));
        }
        for (const protectedPath of [
          path.join(profileDir, "GEMINI.md"),
          path.join(profileDir, "t3-runtime-modes.json"),
          path.join(profileDir, "config", "config.json"),
          path.join(profileDir, "config", "mcp_config.json"),
          path.join(profileDir, "config", "skills", "custom.md"),
          path.join(profileDir, "config", "rules", "rule.md"),
          path.join(acpDir, "antigravity-oauth-token"),
          path.join(acpDir, "acp_token.json"),
          path.join(acpDir, "settings.json"),
          path.join(acpDir, "conversation_summaries.db"),
          path.join(acpDir, "mcp", "server.json"),
        ]) {
          assert.isTrue(yield* fs.exists(protectedPath), `Expected preserved: ${protectedPath}`);
        }
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("joins the ownership worker on scope close and serializes subsequent applies", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dbPath = NodePath.join(stateDir, "statev2.sqlite");
      const acpDir = NodePath.join(
        stateDir,
        "providers",
        "antigravity",
        "profile",
        "antigravity-acp",
      );
      const conversationId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
      const input = {
        stateDir,
        dbPath,
        mediaSnapshotsDir: NodePath.join(stateDir, "snapshots"),
        nowMs: NOW_MS,
        detectOpenConversationIds: NO_OPEN_CONVERSATIONS,
        dryRun: false,
      };
      const retention = yield* AntigravityRetention.AntigravityRetention;
      yield* Effect.promise(() => seedConversationFiles({ acpDir, conversationId, ageDays: 30 }));
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(dbPath)),
        (handle) => Effect.sync(() => handle.close()),
      );
      db.exec("PRAGMA journal_mode=WAL");
      createOwnershipSchema(db);
      const online = Promise.withResolvers<NodeWorkerThreads.Worker>();
      const started = (worker: NodeWorkerThreads.Worker) => {
        worker.once("online", () => online.resolve(worker));
      };
      process.once("worker", started);
      const worker = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              process.off("worker", started);
            }),
          );
          yield* retention.apply(input).pipe(Effect.forkScoped);
          const active = yield* Effect.promise(() => online.promise).pipe(
            Effect.timeout("5 seconds"),
          );
          assert.isAbove(active.threadId, 0);
          return active;
        }),
      );
      assert.equal(worker.threadId, -1);
      const file = NodePath.join(acpDir, "conversations", conversationId + ".db");
      assert.isTrue(yield* fs.exists(file));

      // An open WAL writer must neither block reads nor be blocked by the worker.
      db.exec("BEGIN IMMEDIATE");
      const independentApply = Effect.gen(function* () {
        const other = yield* AntigravityRetention.AntigravityRetention;
        return yield* other.apply(input);
      }).pipe(Effect.provide(AntigravityRetention.layer));
      const results = yield* Effect.all([retention.apply(input), independentApply], {
        concurrency: 2,
      });
      db.exec("ROLLBACK");
      assert.deepEqual(results.map((result) => result.removedConversations).sort(), [0, 1]);
      assert.isFalse(yield* fs.exists(file));
    }).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "spares a conversation pinned or referenced after scanning even when files do not change",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const dbPath = NodePath.join(stateDir, "statev2.sqlite");
        const acpDir = NodePath.join(
          stateDir,
          "providers",
          "antigravity",
          "profile",
          "antigravity-acp",
        );
        const conversationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        yield* Effect.promise(() => seedConversationFiles({ acpDir, conversationId, ageDays: 30 }));
        const db = yield* Effect.acquireRelease(
          Effect.sync(() => new NodeSqlite.DatabaseSync(dbPath)),
          (handle) => Effect.sync(() => handle.close()),
        );
        db.exec("PRAGMA journal_mode=WAL");
        createOwnershipSchema(db);
        insertThread(db, { threadId: "owner", updatedDaysAgo: 30, settled: true, conversationId });
        insertThread(db, { threadId: "other", updatedDaysAgo: 1 });
        const retention = yield* AntigravityRetention.AntigravityRetention;
        for (const write of [
          () =>
            db
              .prepare(
                "INSERT INTO orchestration_v2_projection_messages VALUES ('message', 'other', ?)",
              )
              .run(
                JSON.stringify({
                  text: NodePath.join(acpDir, "brain", conversationId, "image.png"),
                }),
              ),
          () =>
            db.exec(
              `UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.pinnedAt', '2026-12-20') WHERE thread_id = 'owner'`,
            ),
        ]) {
          let checks = 0;
          const result = yield* retention.apply({
            stateDir,
            dbPath,
            mediaSnapshotsDir: NodePath.join(stateDir, "snapshots"),
            nowMs: NOW_MS,
            dryRun: false,
            detectOpenConversationIds: (root) => {
              if (++checks === 2) write();
              return NO_OPEN_CONVERSATIONS(root);
            },
          });
          assert.equal(result.skippedAtApply, 1);
          assert.equal(result.removedConversations, 0);
          assert.isTrue(
            yield* fs.exists(NodePath.join(acpDir, "conversations", conversationId + ".db")),
          );
        }
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("fails closed when the database is missing, unreadable, or corrupt", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const retention = yield* AntigravityRetention.AntigravityRetention;
      const baseDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-ag-fail-closed-" }),
      );
      const stateDir = path.join(baseDir, "userdata");
      const dbPath = path.join(stateDir, "statev2.sqlite");
      const mediaSnapshotsDir = path.join(stateDir, "media-snapshots");
      const acpDir = path.join(
        stateDir,
        "providers",
        "antigravity",
        "profile-a",
        "antigravity-acp",
      );
      const expiredId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

      yield* Effect.promise(() =>
        seedConversationFiles({ acpDir, conversationId: expiredId, ageDays: 40 }),
      );

      // Missing DB -> fail closed.
      const missingErr = yield* retention
        .apply({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          detectOpenConversationIds: NO_OPEN_CONVERSATIONS,
          dryRun: false,
        })
        .pipe(Effect.flip);
      assert.equal(missingErr._tag, "AntigravityRetentionDbError");
      assert.isTrue(yield* fs.exists(path.join(acpDir, "brain", expiredId)));

      // Corrupt DB -> fail closed.
      yield* fs.writeFileString(dbPath, "not a sqlite database");
      const corruptErr = yield* retention
        .apply({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          detectOpenConversationIds: NO_OPEN_CONVERSATIONS,
          dryRun: false,
        })
        .pipe(Effect.flip);
      assert.equal(corruptErr._tag, "AntigravityRetentionDbError");
      assert.isTrue(yield* fs.exists(path.join(acpDir, "brain", expiredId)));

      // Valid SQLite missing ownership tables -> fail closed.
      yield* fs.remove(dbPath, { force: true });
      yield* Effect.promise(async () => {
        const db = new NodeSqlite.DatabaseSync(dbPath);
        db.exec("CREATE TABLE unrelated (id INTEGER)");
        db.close();
      });
      const schemaErr = yield* retention
        .apply({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          detectOpenConversationIds: NO_OPEN_CONVERSATIONS,
          dryRun: false,
        })
        .pipe(Effect.flip);
      assert.equal(schemaErr._tag, "AntigravityRetentionDbError");
      assert.include(schemaErr.reason, "Missing required ownership tables");
      assert.isTrue(yield* fs.exists(path.join(acpDir, "brain", expiredId)));
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "protects conversations with unsnapshotted chat media in brain/ and allows reclamation once snapshotted in media-snapshots/",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const retention = yield* AntigravityRetention.AntigravityRetention;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-ag-media-" }),
        );
        const stateDir = path.join(baseDir, "userdata");
        const dbPath = path.join(stateDir, "statev2.sqlite");
        const mediaSnapshotsDir = path.join(stateDir, "media-snapshots");
        const attachmentsDir = path.join(stateDir, "attachments");
        const acpDir = path.join(
          stateDir,
          "providers",
          "antigravity",
          "profile-a",
          "antigravity-acp",
        );
        const cid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        const imageRel = "scratch/result.png";
        const imageFullPath = path.join(acpDir, "brain", cid, imageRel);

        yield* fs.makeDirectory(attachmentsDir, { recursive: true });
        yield* fs.writeFileString(path.join(attachmentsDir, "chat-attachment.png"), "attachment");

        yield* Effect.promise(async () => {
          await seedConversationFiles({
            acpDir,
            conversationId: cid,
            ageDays: 25,
            extraBrainFiles: { [imageRel]: "png-bytes" },
          });
          const db = new NodeSqlite.DatabaseSync(dbPath);
          createOwnershipSchema(db);
          insertThread(db, {
            threadId: "t-media",
            updatedDaysAgo: 25,
            settled: true,
            conversationId: cid,
          });
          // The first two pages contain no matches. The last row uses a sparse
          // identifier outside Number's safe range and must still protect the image.
          db.exec(`WITH RECURSIVE n(i) AS (
            SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 1024
          ) INSERT INTO orchestration_v2_projection_turn_items (item_id, thread_id, payload_json)
            SELECT 'padding-' || i, 't-media', '{}' FROM n`);
          const insertMedia = db.prepare(
            "INSERT INTO orchestration_v2_projection_turn_items (rowid, item_id, thread_id, payload_json) VALUES (9007199254741001, ?, ?, ?)",
          );
          insertMedia.setReadBigInts(true);
          insertMedia.run(
            "item-1",
            "t-media",
            JSON.stringify({ type: "assistant_message", text: `![out](${imageFullPath})` }),
          );
          db.close();
        });

        // Without media snapshot: must be protected!
        const blockedPlan = yield* retention.inspect({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          detectOpenConversationIds: NO_OPEN_CONVERSATIONS,
        });
        assert.equal(blockedPlan.summary.protectedByReason["unsnapshotted-media"], 1);
        assert.equal(blockedPlan.summary.reclaimableConversations, 0);

        // Seed valid content-addressed snapshot in media-snapshots/
        const blobHash = NodeCrypto.createHash("sha256").update("png-bytes").digest("hex");
        const pathHash = NodeCrypto.createHash("sha256").update(imageFullPath).digest("hex");
        yield* fs.makeDirectory(path.join(mediaSnapshotsDir, "blobs"), { recursive: true });
        yield* fs.makeDirectory(path.join(mediaSnapshotsDir, "index"), { recursive: true });
        yield* fs.writeFileString(path.join(mediaSnapshotsDir, "blobs", blobHash), "png-bytes");
        yield* fs.writeFileString(
          path.join(mediaSnapshotsDir, "index", `${pathHash}.json`),
          JSON.stringify({
            blobHash,
            ext: ".png",
            mimeType: "image/png",
            mtimeMs: NOW_MS - 25 * DAY_MS,
            sizeBytes: 9,
            updatedAtMs: NOW_MS,
            lastAccessedAtMs: NOW_MS,
          }),
        );

        // Now reclaim succeeds while media-snapshots/ and attachments/ remain untouched!
        const applied = yield* retention.apply({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          detectOpenConversationIds: NO_OPEN_CONVERSATIONS,
          dryRun: false,
        });
        assert.equal(applied.removedConversations, 1);
        assert.isFalse(yield* fs.exists(path.join(acpDir, "brain", cid)));
        assert.isTrue(yield* fs.exists(path.join(mediaSnapshotsDir, "blobs", blobHash)));
        assert.isTrue(yield* fs.exists(path.join(attachmentsDir, "chat-attachment.png")));
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("doctor --antigravity-only --dry-run inspects without modifying files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-doctor-ag-" }),
      );
      const stateDir = path.join(baseDir, "userdata");
      const dbPath = path.join(stateDir, "statev2.sqlite");
      const acpDir = path.join(
        stateDir,
        "providers",
        "antigravity",
        "profile-a",
        "antigravity-acp",
      );
      const expiredId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

      yield* Effect.promise(async () => {
        await seedConversationFiles({ acpDir, conversationId: expiredId, ageDays: 30 });
        const db = new NodeSqlite.DatabaseSync(dbPath);
        createOwnershipSchema(db);
        insertThread(db, {
          threadId: "t-settled",
          updatedDaysAgo: 30,
          settled: true,
          conversationId: expiredId,
        });
        db.close();
      });

      yield* Command.runWith(doctorCommand, { version: "0.0.0" })([
        "--base-dir",
        baseDir,
        "--antigravity-only",
        "--dry-run",
        "--fix",
      ]).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                T3CODE_PORT: "3773",
                T3CODE_TRACE_FILE: path.join(baseDir, "trace", "trace.ndjson"),
              },
            }),
          ),
        ),
      );

      assert.isTrue(yield* fs.exists(path.join(acpDir, "brain", expiredId)));
      assert.isTrue(yield* fs.exists(path.join(acpDir, "conversations", `${expiredId}.db`)));
    }).pipe(Effect.provide([testLayer, FetchHttpClient.layerUndici])),
  );

  it.effect(
    "protects parents when a linked child is hot and fails closed when swarm roster JSON is unreadable",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const retention = yield* AntigravityRetention.AntigravityRetention;
        const baseDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-ag-swarm-" }),
        );
        const stateDir = path.join(baseDir, "userdata");
        const dbPath = path.join(stateDir, "statev2.sqlite");
        const mediaSnapshotsDir = path.join(stateDir, "media-snapshots");
        const acpDir = path.join(
          stateDir,
          "providers",
          "antigravity",
          "profile-a",
          "antigravity-acp",
        );
        const parentId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
        const hotChildId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

        yield* Effect.promise(async () => {
          await seedConversationFiles({
            acpDir,
            conversationId: parentId,
            ageDays: 25,
            extraBrainFiles: {
              ".system_generated/swarm/members.json": JSON.stringify({
                members: { worker1: { conversation_id: hotChildId } },
              }),
            },
          });
          await seedConversationFiles({ acpDir, conversationId: hotChildId, ageDays: 2 });
          const db = new NodeSqlite.DatabaseSync(dbPath);
          createOwnershipSchema(db);
          insertThread(db, {
            threadId: "t-swarm",
            updatedDaysAgo: 25,
            settled: true,
            conversationId: parentId,
          });
          db.close();
        });

        // Hot child must protect its 25-day-old settled parent via linked-protected!
        const linkedPlan = yield* retention.inspect({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          detectOpenConversationIds: NO_OPEN_CONVERSATIONS,
        });
        assert.equal(linkedPlan.summary.reclaimableConversations, 0);
        assert.equal(linkedPlan.summary.protectedByReason["hot-window"], 1);
        assert.equal(linkedPlan.summary.protectedByReason["linked-protected"], 1);

        // Corrupt swarm/members.json -> fail closed on the profile!
        const swarmFilePath = path.join(
          acpDir,
          "brain",
          parentId,
          ".system_generated",
          "swarm",
          "members.json",
        );
        yield* fs.writeFileString(swarmFilePath, "{not-json");
        yield* Effect.promise(() => setFileMtimeDaysAgo(swarmFilePath, 25));
        const corruptPlan = yield* retention.inspect({
          stateDir,
          dbPath,
          mediaSnapshotsDir,
          nowMs: NOW_MS,
          detectOpenConversationIds: NO_OPEN_CONVERSATIONS,
        });
        assert.equal(corruptPlan.summary.reclaimableConversations, 0);
        assert.isAtLeast(corruptPlan.summary.protectedByReason["unknown-ownership"], 1);
      }).pipe(Effect.provide(testLayer)),
  );
});
