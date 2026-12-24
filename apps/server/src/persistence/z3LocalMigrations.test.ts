// oxlint-disable effecttsgo/node-builtin-import -- manages isolated temporary SQLite database files for crash/restart tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  BUILD_MIGRATION_HEAD,
  hasPendingMigrations,
  migrationManifest,
  runMigrations,
} from "./Migrations.ts";
import ClearGuaguaManagerThreadPullRequests from "./Z3LocalMigrations/ClearGuaguaManagerThreadPullRequests.ts";
import RemoteDelegationIntents from "./Z3LocalMigrations/RemoteDelegationIntents.ts";

const NOW = "2026-12-10T04:09:11.147Z";

function makeTempDbPath(prefix: string): { readonly dir: string; readonly dbPath: string } {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  return { dir, dbPath: NodePath.join(dir, "statev2.sqlite") };
}

const seedLegacyFixture = (level: 133 | 134 | 135) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 133 });

    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at
      ) VALUES
        ('proj-z3-dot', 'Z3 Dot', '/Users/test/.z3-code-dot', '[]', ${NOW}, ${NOW}),
        ('proj-repo', 'emochi-android', '/Users/test/emochi-android', '[]', ${NOW}, ${NOW})
    `;

    const residualPr = {
      host: "github.com",
      repository: "flowgpt/emochi-android",
      number: 2015,
      url: "https://github.com/FlowGPT/emochi-android/pull/2015",
      source: "agent",
      linkedAt: NOW,
      snapshot: null,
      stack: null,
    };

    const guaguaPayload = {
      id: "mcp:launch:guagua-main",
      projectId: "proj-z3-dot",
      title: "呱呱",
      pinnedAt: "2026-12-07T08:09:23.953Z",
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: "mcp:launch:guagua-main",
      },
      pullRequests: [residualPr],
      linkedPullRequest: {
        projectId: "proj-repo",
        repository: "flowgpt/emochi-android",
        number: 2015,
        url: residualPr.url,
      },
      branchPullRequest: {
        projectId: "proj-repo",
        repository: "flowgpt/emochi-android",
        number: 2015,
        url: residualPr.url,
      },
    };

    const normalPayload = {
      id: "thread-normal",
      projectId: "proj-repo",
      title: "呱呱同名普通线程",
      pinnedAt: "2026-12-07T08:09:23.953Z",
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: "thread-normal",
      },
      pullRequests: [residualPr],
      linkedPullRequest: null,
      branchPullRequest: null,
    };

    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES
        ('mcp:launch:guagua-main', 'proj-z3-dot', '呱呱', 'antigravity', 'full-access', 'default', ${NOW}, ${NOW}, ${JSON.stringify(guaguaPayload)}),
        ('thread-normal', 'proj-repo', '呱呱同名普通线程', 'codex', 'full-access', 'default', ${NOW}, ${NOW}, ${JSON.stringify(normalPayload)})
    `;

    // Seed a scheduled task to verify gate_script is added as NULL without losing rows.
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id,
        workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, last_run_status, run_count
      ) VALUES (
        'task-1', 'Nightly check', 'check status', 1, '{"kind":"cron","cron":"0 9 * * *"}', 'proj-repo',
        '{"kind":"project"}', '{"provider":"antigravity","model":"gemini-4-neon"}', 'full-access', 'default',
        'user', 'ui', ${NOW}, ${NOW}, 'idle', 0
      )
    `;

    // Seed a settled message containing an escaped markdown link label for U134 search text refresh.
    const linkText = String.raw`Updated [posts.\$postId\_x.tsx](https://example.test/source)`;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, role, streaming, created_at, updated_at, payload_json, search_text
      ) VALUES (
        'msg-link-1', 'thread-normal', 'assistant', 0, ${NOW}, ${NOW},
        ${JSON.stringify({ id: "msg-link-1", role: "assistant", text: linkText })},
        ${String.raw`Updated posts.\$postId_x.tsx`}
      )
    `;

    if (level >= 134) {
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* ClearGuaguaManagerThreadPullRequests;
          yield* sql`
            INSERT INTO effect_sql_migrations (migration_id, name)
            VALUES (134, 'ClearGuaguaManagerThreadPullRequests')
          `;
        }),
      );
    }

    if (level >= 135) {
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
          'intent-1', 'mcp:launch:guagua-main', 'run-1', 'node-1', 'env-air',
          'link-id-1', 'proj-repo', 'op-key-1', 'client-req-1', 'ns-1',
          'antigravity', 'gemini-4-neon', 'Cross machine task', 'ref-1', 'wake-1', 'sent',
          'pending', 'remote-thread-1', 'remote-run-1', 'task-remote-1', ${NOW}, ${NOW}, '2026-12-12T04:09:11.147Z'
        )
      `;

      yield* sql`
        INSERT INTO remote_launch_operation_keys (
          owner_namespace, operation_key, thread_id, run_id, project_id,
          model_selection_json, created_at, updated_at
        ) VALUES (
          'owner-1', 'op-key-recv-1', 'thread-normal', 'run-recv-1', 'proj-repo',
          '{"provider":"antigravity","model":"gemini-4-neon"}', ${NOW}, ${NOW}
        )
      `;
    }
  });

describe("z3LocalMigrations end-to-end", () => {
  it.effect(
    "upgrades L135 file database, preserves intents/receipts, does not re-run L134, and is no-op on restart",
    () => {
      const { dir, dbPath } = makeTempDbPath("z3-mig-l135-");
      return Effect.gen(function* () {
        yield* seedLegacyFixture(135).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
        );

        // Seed a sentinel PR back onto the manager thread and install an UPDATE trigger
        // to prove that an already-adopted L134 does NOT re-execute ClearGuaguaManagerThreadPullRequests.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const [beforeRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads
          WHERE thread_id = 'mcp:launch:guagua-main'
        `;
          const parsed = JSON.parse(beforeRow!.payload_json) as Record<string, unknown>;
          assert.deepStrictEqual(parsed.pullRequests, []);
          const withSentinel = JSON.stringify({
            ...parsed,
            pullRequests: [{ host: "github.com", repository: "sentinel/repo", number: 9999 }],
          });
          yield* sql`
          UPDATE orchestration_v2_projection_threads
          SET payload_json = ${withSentinel}
          WHERE thread_id = 'mcp:launch:guagua-main'
        `;
          yield* sql.unsafe(`
          CREATE TRIGGER forbid_guagua_rerun
          BEFORE UPDATE OF payload_json ON orchestration_v2_projection_threads
          WHEN OLD.thread_id = 'mcp:launch:guagua-main'
          BEGIN
            SELECT RAISE(ABORT, 'L134_RERUN_DETECTED');
          END;
        `);
          assert.isTrue(yield* hasPendingMigrations());
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

        // First startup on upgraded build: T0 adopts L134/L135 -> T1 runs U134 -> T2 runs U135 -> runs the remaining local migration.
        const firstExecuted = yield* runMigrations().pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
        );
        assert.deepStrictEqual(
          firstExecuted,
          migrationManifest.filter(([id]) => id >= 134),
        );

        // Verify state after closing and reopening connection.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.isFalse(yield* hasPendingMigrations());

          const upstreamHistory = yield* sql<{
            readonly migration_id: number;
            readonly name: string;
          }>`
          SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
        `;
          assert.deepStrictEqual(
            upstreamHistory.map((row) => [row.migration_id, row.name] as const),
            migrationManifest,
          );

          const localHistory = yield* sql<{
            readonly name: string;
            readonly source: string;
            readonly legacy_id: number | null;
          }>`
          SELECT name, source, legacy_id FROM z3_local_migrations ORDER BY name
        `;
          assert.deepStrictEqual(localHistory, [
            { name: "ClearGuaguaManagerThreadPullRequests", source: "legacy", legacy_id: 134 },
            { name: "RemoteDelegationIntents", source: "legacy", legacy_id: 135 },
            { name: "RepairCancelledManagerReceipts", source: "native", legacy_id: null },
          ]);

          const tasks = yield* sql<{
            readonly task_id: string;
            readonly gate_script: string | null;
          }>`
          SELECT task_id, gate_script FROM scheduled_tasks
        `;
          assert.deepStrictEqual(tasks, [{ task_id: "task-1", gate_script: null }]);

          const [msg] = yield* sql<{ readonly search_text: string }>`
          SELECT search_text FROM orchestration_v2_projection_messages WHERE message_id = 'msg-link-1'
        `;
          assert.include(msg!.search_text, "posts.$postId_x.tsx");

          const intents = yield* sql<{ readonly intent_id: string; readonly status: string }>`
          SELECT intent_id, status FROM remote_delegation_intents
        `;
          assert.deepStrictEqual(intents, [{ intent_id: "intent-1", status: "pending" }]);

          const receipts = yield* sql<{
            readonly owner_namespace: string;
            readonly operation_key: string;
          }>`
          SELECT owner_namespace, operation_key FROM remote_launch_operation_keys
        `;
          assert.deepStrictEqual(receipts, [
            { owner_namespace: "owner-1", operation_key: "op-key-recv-1" },
          ]);

          const [normalRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = 'thread-normal'
        `;
          assert.strictEqual(JSON.parse(normalRow!.payload_json).pullRequests.length, 1);

          // Second start under query_only = ON must perform zero writes and return [].
          yield* sql`PRAGMA query_only = ON`;
          assert.deepStrictEqual(yield* runMigrations(), []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      }).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true }))),
      );
    },
  );

  it.effect(
    "upgrades L134 file database: adopts L134, runs U134/U135, executes native RemoteDelegationIntents",
    () => {
      const { dir, dbPath } = makeTempDbPath("z3-mig-l134-");
      return Effect.gen(function* () {
        yield* seedLegacyFixture(134).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
        );

        const executed = yield* runMigrations().pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
        );
        assert.deepStrictEqual(
          executed,
          migrationManifest.filter(([id]) => id >= 134),
        );

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const localHistory = yield* sql<{
            readonly name: string;
            readonly source: string;
            readonly legacy_id: number | null;
          }>`
          SELECT name, source, legacy_id FROM z3_local_migrations ORDER BY name
        `;
          assert.deepStrictEqual(localHistory, [
            { name: "ClearGuaguaManagerThreadPullRequests", source: "legacy", legacy_id: 134 },
            { name: "RemoteDelegationIntents", source: "native", legacy_id: null },
            { name: "RepairCancelledManagerReceipts", source: "native", legacy_id: null },
          ]);
          assert.deepStrictEqual(yield* runMigrations(), []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      }).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true }))),
      );
    },
  );

  it.effect(
    "rolls back T0 completely on mid-adoption failure and recovers cleanly on next start",
    () => {
      const { dir, dbPath } = makeTempDbPath("z3-mig-t0-rollback-");
      return Effect.gen(function* () {
        yield* seedLegacyFixture(135).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
        );

        // Inject failure during DELETE of 135 inside T0 after 134 has been inserted/deleted.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql.unsafe(`
          CREATE TRIGGER fail_delete_135
          BEFORE DELETE ON effect_sql_migrations
          WHEN OLD.migration_id = 135
          BEGIN
            SELECT RAISE(ABORT, 'INJECTED_T0_FAILURE');
          END;
        `);

          const current = yield* Ref.make<Progress | null>(null);
          const exit = yield* Effect.exit(
            runMigrations().pipe(
              Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, {
                current,
              }),
            ),
          );
          assert.isTrue(Exit.isFailure(exit));
          assert.isNull(yield* Ref.get(current));

          // T0 rolled back atomically: both L134 and L135 remain in effect_sql_migrations, no z3_local_migrations table.
          const tail = yield* sql<{ readonly migration_id: number; readonly name: string }>`
          SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 134 ORDER BY migration_id
        `;
          assert.deepStrictEqual(tail, [
            { migration_id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
            { migration_id: 135, name: "RemoteDelegationIntents" },
          ]);
          const localTables = yield* sql`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'z3_local_migrations'
        `;
          assert.strictEqual(localTables.length, 0);

          yield* sql.unsafe("DROP TRIGGER fail_delete_135");
          assert.deepStrictEqual(
            yield* runMigrations(),
            migrationManifest.filter(([id]) => id >= 134),
          );
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      }).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true }))),
      );
    },
  );

  it.effect(
    "emits symmetric start/finish logs when only Z3 local migrations are pending at the upstream head",
    () => {
      const { dir, dbPath } = makeTempDbPath("z3-mig-u135-logs-");
      return Effect.gen(function* () {
        yield* runMigrations({ toMigrationInclusive: BUILD_MIGRATION_HEAD }).pipe(
          Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
        );

        const messages: Array<string> = [];
        const logger = Logger.make((options) => {
          messages.push(String(options.message));
        });

        const executed = yield* runMigrations().pipe(
          Effect.provide(
            Layer.mergeAll(
              Logger.layer([logger], { mergeWithExisting: false }),
              NodeSqliteClient.layer({ filename: dbPath }),
            ),
          ),
        );

        // Upstream executed list stays empty, but local migrations ran and logs closed cleanly.
        assert.deepStrictEqual(executed, []);
        assert.include(messages, DATABASE_MIGRATIONS_STARTED_MESSAGE);
        assert.include(messages, DATABASE_MIGRATIONS_FINISHED_MESSAGE);

        // Second run emits neither start nor finish.
        const secondMessages: Array<string> = [];
        const secondLogger = Logger.make((options) => {
          secondMessages.push(String(options.message));
        });
        assert.deepStrictEqual(
          yield* runMigrations().pipe(
            Effect.provide(
              Layer.mergeAll(
                Logger.layer([secondLogger], { mergeWithExisting: false }),
                NodeSqliteClient.layer({ filename: dbPath }),
              ),
            ),
          ),
          [],
        );
        assert.notInclude(secondMessages, DATABASE_MIGRATIONS_STARTED_MESSAGE);
        assert.notInclude(secondMessages, DATABASE_MIGRATIONS_FINISHED_MESSAGE);
      }).pipe(
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true }))),
      );
    },
  );
});
