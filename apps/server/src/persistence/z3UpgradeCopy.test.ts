// oxlint-disable effecttsgo/node-builtin-import -- validates isolated rehearsal database file safety before running migrations.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";
import ClearGuaguaManagerThreadPullRequests from "./Z3LocalMigrations/ClearGuaguaManagerThreadPullRequests.ts";
import RemoteDelegationIntents from "./Z3LocalMigrations/RemoteDelegationIntents.ts";

const NOW = "2026-12-10T04:09:11.147Z";

function assertSafeRegularFile(filePath: string, expectedDirRealPath: string | null): string {
  const lstat = NodeFS.lstatSync(filePath);
  if (lstat.isSymbolicLink()) {
    throw new Error(`Refusing symlink for rehearsal file: ${filePath}`);
  }
  if (!lstat.isFile()) {
    throw new Error(`Rehearsal path is not a regular file: ${filePath}`);
  }
  if (lstat.nlink !== 1) {
    throw new Error(`Refusing hardlinked rehearsal file (nlink=${lstat.nlink}): ${filePath}`);
  }
  const realPath = NodeFS.realpathSync(filePath);
  if (expectedDirRealPath !== null && NodePath.dirname(realPath) !== expectedDirRealPath) {
    throw new Error(`Refusing rehearsal file outside ${expectedDirRealPath}: ${realPath}`);
  }
  return realPath;
}

function validateExternalRehearsalPath(copyPath: string): string {
  const realPath = assertSafeRegularFile(copyPath, null);
  if (NodePath.basename(realPath) !== "statev2.sqlite") {
    throw new Error(`Z3_UPGRADE_COPY must point to statev2.sqlite: ${realPath}`);
  }
  const rehearsalDir = NodePath.dirname(realPath);
  if (NodePath.basename(rehearsalDir) !== "rehearsal") {
    throw new Error(
      `Z3_UPGRADE_COPY must reside directly inside a rehearsal directory: ${realPath}`,
    );
  }
  const backupRoot = NodePath.dirname(rehearsalDir);
  const explicitRoot = process.env.Z3_UPGRADE_REHEARSAL_ROOT?.trim();
  if (explicitRoot) {
    const resolvedRoot = NodeFS.realpathSync(explicitRoot);
    if (
      rehearsalDir !== resolvedRoot &&
      !rehearsalDir.startsWith(`${resolvedRoot}${NodePath.sep}`)
    ) {
      throw new Error(
        `Z3_UPGRADE_COPY (${realPath}) is outside Z3_UPGRADE_REHEARSAL_ROOT (${resolvedRoot}).`,
      );
    }
  } else {
    const backupName = NodePath.basename(backupRoot);
    if (!backupName.startsWith(".z3-code-v0116-cold.")) {
      throw new Error(
        `Z3_UPGRADE_COPY must reside inside a .z3-code-v0116-cold.* backup root (or set Z3_UPGRADE_REHEARSAL_ROOT): ${realPath}`,
      );
    }
  }
  const home = NodeOS.homedir();
  const forbiddenDirs = [
    NodePath.join(home, ".z3-code", "userdata"),
    NodePath.join(home, ".ze-code", "userdata"),
    NodePath.join(home, ".t3", "userdata"),
  ];
  for (const forbidden of forbiddenDirs) {
    if (realPath === forbidden || realPath.startsWith(`${forbidden}${NodePath.sep}`)) {
      throw new Error(`Refusing live userdata path for Z3_UPGRADE_COPY: ${realPath}`);
    }
  }
  const segments = realPath.split(NodePath.sep);
  if (segments.includes("raw")) {
    throw new Error(`Refusing cold-backup raw directory for Z3_UPGRADE_COPY: ${realPath}`);
  }
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecarPath = `${copyPath}${suffix}`;
    try {
      assertSafeRegularFile(sidecarPath, rehearsalDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }
  return realPath;
}

const createSyntheticL135Copy = (dbPath: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA journal_mode = WAL`;
    yield* runMigrations({ toMigrationInclusive: 133 });

    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at
      ) VALUES
        ('proj-z3-dot', 'Z3 Dot', '/Users/test/.z3-code-dot', '[]', ${NOW}, ${NOW}),
        ('proj-repo', 'z3-code', '/Users/test/z3-code', '[]', ${NOW}, ${NOW})
    `;

    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id,
        workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, last_run_status, run_count
      ) VALUES (
        'sched-1', 'Daily sync', 'sync', 1, '{"kind":"cron","cron":"0 8 * * *"}', 'proj-repo',
        '{"kind":"project"}', '{"provider":"antigravity","model":"gemini-4-neon"}', 'full-access', 'default',
        'user', 'ui', ${NOW}, ${NOW}, 'idle', 0
      )
    `;

    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, role, streaming, created_at, updated_at, payload_json, search_text
      ) VALUES (
        'msg-1', 'thread-1', 'assistant', 0, ${NOW}, ${NOW},
        ${JSON.stringify({ id: "msg-1", role: "assistant", text: String.raw`Open [routes.\$id\_x.tsx](https://example.com/r)` })},
        ${String.raw`Open routes.\$id_x.tsx`}
      )
    `;

    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* ClearGuaguaManagerThreadPullRequests;
        yield* sql`
          INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (134, 'ClearGuaguaManagerThreadPullRequests')
        `;
      }),
    );

    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* RemoteDelegationIntents;
        yield* sql`
          INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (135, 'RemoteDelegationIntents')
        `;
      }),
    );

    yield* sql`
      INSERT INTO remote_delegation_intents (
        intent_id, parent_thread_id, parent_run_id, parent_node_id, environment_id,
        link_identity, target_project_id, operation_key, client_request_id, request_namespace,
        provider_instance_id, model, title, task_ref, completion_wake, dispatch_state,
        status, remote_thread_id, remote_run_id, task_id, created_at, updated_at, expires_at
      ) VALUES (
        'intent-copy-1', 'parent-1', 'run-1', 'node-1', 'env-air',
        'link-1', 'proj-repo', 'op-copy-1', 'req-1', 'ns-1',
        'antigravity', 'gemini-4-neon', 'Copy test', 'ref-1', 'wake-1', 'sent',
        'pending', 'rthread-1', 'rrun-1', 'rtask-1', ${NOW}, ${NOW}, '2026-12-12T04:09:11.147Z'
      )
    `;

    yield* sql`
      INSERT INTO remote_launch_operation_keys (
        owner_namespace, operation_key, thread_id, run_id, project_id,
        model_selection_json, created_at, updated_at
      ) VALUES (
        'owner-copy-1', 'op-recv-copy-1', 'thread-1', 'run-recv-1', 'proj-repo',
        '{"provider":"antigravity","model":"gemini-4-neon"}', ${NOW}, ${NOW}
      )
    `;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

describe("z3UpgradeCopy rehearsal", () => {
  it.effect(
    "upgrades an isolated L135 database copy twice and preserves baseline counts and integrity",
    () => {
      const externalCopy = process.env.Z3_UPGRADE_COPY;
      const tempDir =
        externalCopy === undefined
          ? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-upgrade-rehearsal-"))
          : null;
      const dbPath =
        externalCopy !== undefined
          ? validateExternalRehearsalPath(externalCopy)
          : NodePath.join(tempDir!, "statev2.sqlite");

      return Effect.gen(function* () {
        if (externalCopy === undefined) {
          yield* createSyntheticL135Copy(dbPath);
        }

        // Read pre-upgrade baseline using raw NodeSqliteClient without triggering migrations.
        const baseline = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const [taskCountRow] = yield* sql<{ readonly c: number }>`
          SELECT COUNT(*) AS c FROM scheduled_tasks
        `;
          const intentsTable = yield* sql`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'remote_delegation_intents'
        `;
          const receiptsTable = yield* sql`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'remote_launch_operation_keys'
        `;
          const intents =
            intentsTable.length > 0
              ? yield* sql<{
                  readonly intent_id: string;
                  readonly operation_key: string;
                  readonly status: string;
                  readonly dispatch_state: string;
                }>`
                SELECT intent_id, operation_key, status, dispatch_state
                FROM remote_delegation_intents
                ORDER BY intent_id
              `
              : [];
          const receipts =
            receiptsTable.length > 0
              ? yield* sql<{
                  readonly owner_namespace: string;
                  readonly operation_key: string;
                  readonly thread_id: string;
                }>`
                SELECT owner_namespace, operation_key, thread_id
                FROM remote_launch_operation_keys
                ORDER BY owner_namespace, operation_key
              `
              : [];
          return {
            taskCount: Number(taskCountRow?.c ?? 0),
            intents,
            receipts,
          };
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

        // First startup via full SqlitePersistence.layerFromPath.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.isFalse(yield* hasPendingMigrations());

          const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
          SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
        `;
          assert.deepStrictEqual(
            history.map((row) => [row.migration_id, row.name] as const),
            migrationManifest,
          );

          const localRows = yield* sql<{
            readonly name: string;
            readonly source: string;
            readonly legacy_id: number | null;
          }>`
          SELECT name, source, legacy_id FROM z3_local_migrations ORDER BY name
        `;
          assert.strictEqual(localRows.length, 3);
          assert.deepStrictEqual(
            localRows.map((row) => row.name),
            [
              "ClearGuaguaManagerThreadPullRequests",
              "RemoteDelegationIntents",
              "RepairCancelledManagerReceipts",
            ],
          );

          const gateCols = yield* sql<{
            readonly name: string;
            readonly type: string;
            readonly notnull: number;
          }>`
          SELECT name, type, "notnull" FROM pragma_table_info('scheduled_tasks') WHERE name = 'gate_script'
        `;
          assert.strictEqual(gateCols.length, 1);
          assert.strictEqual(gateCols[0]!.type.toUpperCase(), "TEXT");
          assert.strictEqual(Number(gateCols[0]!.notnull), 0);

          const [taskCountAfter] = yield* sql<{ readonly c: number }>`
          SELECT COUNT(*) AS c FROM scheduled_tasks
        `;
          assert.strictEqual(Number(taskCountAfter?.c ?? 0), baseline.taskCount);

          const intentsAfter = yield* sql<{
            readonly intent_id: string;
            readonly operation_key: string;
            readonly status: string;
            readonly dispatch_state: string;
          }>`
          SELECT intent_id, operation_key, status, dispatch_state
          FROM remote_delegation_intents
          ORDER BY intent_id
        `;
          assert.deepStrictEqual(intentsAfter, baseline.intents);

          const receiptsAfter = yield* sql<{
            readonly owner_namespace: string;
            readonly operation_key: string;
            readonly thread_id: string;
          }>`
          SELECT owner_namespace, operation_key, thread_id
          FROM remote_launch_operation_keys
          ORDER BY owner_namespace, operation_key
        `;
          assert.deepStrictEqual(receiptsAfter, baseline.receipts);
        }).pipe(
          Effect.provide(
            SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
          ),
        );

        // Second startup after closing connection: zero pending work, integrity ok.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.isFalse(yield* hasPendingMigrations());
          assert.deepStrictEqual(yield* runMigrations(), []);
          const [quickCheck] = yield* sql<{ readonly quick_check: string }>`PRAGMA quick_check`;
          assert.strictEqual(quickCheck?.quick_check, "ok");
        }).pipe(
          Effect.provide(
            SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
          ),
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (tempDir !== null) {
              NodeFS.rmSync(tempDir, { recursive: true, force: true });
            }
          }),
        ),
      );
    },
  );
});
