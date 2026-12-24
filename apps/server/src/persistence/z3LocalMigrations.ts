import type * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import ClearGuaguaManagerThreadPullRequests from "./Z3LocalMigrations/ClearGuaguaManagerThreadPullRequests.ts";
import RemoteDelegationIntents from "./Z3LocalMigrations/RemoteDelegationIntents.ts";
import RepairCancelledManagerReceipts from "./Z3LocalMigrations/RepairCancelledManagerReceipts.ts";
import {
  planZ3Migrations,
  Z3_LEGACY_ANCHOR_ID,
  Z3_LEGACY_ANCHOR_NAME,
  Z3_LOCAL_MIGRATIONS,
  type Z3DatabaseMigrationState,
  type Z3GateScriptColumnFact,
  type Z3LocalLedgerSnapshot,
  type Z3LocalMigrationName,
  type Z3ManifestEntry,
  type Z3RemoteDelegationSchemaFact,
} from "./z3MigrationPlan.ts";

export const Z3_LOCAL_MIGRATIONS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS z3_local_migrations (
  name TEXT NOT NULL PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  source TEXT NOT NULL CHECK (source IN ('legacy','native')),
  legacy_id INTEGER UNIQUE,
  CHECK ((source='legacy' AND legacy_id IS NOT NULL AND legacy_id > 0)
      OR (source='native' AND legacy_id IS NULL))
)
`;

interface PragmaTableInfoRow {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly pk: number;
}

interface PragmaIndexListRow {
  readonly name: string;
  readonly unique: number;
  readonly partial: number;
}

interface PragmaIndexInfoRow {
  readonly seqno: number;
  readonly name: string | null;
}

const REMOTE_DELEGATION_INTENTS_REQUIRED_COLUMNS = [
  "intent_id",
  "parent_thread_id",
  "parent_run_id",
  "parent_node_id",
  "environment_id",
  "link_identity",
  "target_project_id",
  "operation_key",
  "client_request_id",
  "request_namespace",
  "provider_instance_id",
  "model",
  "title",
  "task_ref",
  "completion_wake",
  "dispatch_state",
  "status",
  "remote_thread_id",
  "remote_run_id",
  "task_id",
  "last_error_code",
  "last_error_message",
  "created_at",
  "updated_at",
  "expires_at",
] as const;

const REMOTE_LAUNCH_OPERATION_KEYS_REQUIRED_COLUMNS = [
  "owner_namespace",
  "operation_key",
  "thread_id",
  "run_id",
  "project_id",
  "model_selection_json",
  "created_at",
  "updated_at",
] as const;

const LOCAL_MIGRATION_EFFECTS: Readonly<
  Record<Z3LocalMigrationName, Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient>>
> = {
  ClearGuaguaManagerThreadPullRequests,
  RemoteDelegationIntents,
  RepairCancelledManagerReceipts,
};

function evaluateGateScriptColumn(
  columns: ReadonlyArray<PragmaTableInfoRow>,
): Z3GateScriptColumnFact {
  const matches = columns.filter((col) => col.name === "gate_script");
  if (matches.length === 0) {
    return { exists: false, count: 0, validTypeAndNullable: false };
  }
  const validTypeAndNullable =
    matches.length === 1 &&
    matches[0]!.type.trim().toUpperCase() === "TEXT" &&
    Number(matches[0]!.notnull) === 0;
  return {
    exists: true,
    count: matches.length,
    validTypeAndNullable,
  };
}

function evaluateLocalLedgerSchema(input: {
  readonly tableSql: string | null;
  readonly columns: ReadonlyArray<PragmaTableInfoRow>;
  readonly indexes: ReadonlyArray<{
    readonly name: string;
    readonly unique: number;
    readonly columns: ReadonlyArray<string>;
  }>;
}): { readonly valid: boolean; readonly issues: ReadonlyArray<string> } {
  const issues: Array<string> = [];
  const byName = new Map(input.columns.map((col) => [col.name, col]));

  const nameCol = byName.get("name");
  if (
    !nameCol ||
    nameCol.type.trim().toUpperCase() !== "TEXT" ||
    Number(nameCol.notnull) !== 1 ||
    Number(nameCol.pk) !== 1
  ) {
    issues.push("z3_local_migrations.name must be TEXT NOT NULL PRIMARY KEY");
  }

  const appliedAtCol = byName.get("applied_at");
  if (
    !appliedAtCol ||
    appliedAtCol.type.trim().toUpperCase() !== "TEXT" ||
    Number(appliedAtCol.notnull) !== 1
  ) {
    issues.push("z3_local_migrations.applied_at must be TEXT NOT NULL");
  }

  const sourceCol = byName.get("source");
  if (
    !sourceCol ||
    sourceCol.type.trim().toUpperCase() !== "TEXT" ||
    Number(sourceCol.notnull) !== 1
  ) {
    issues.push("z3_local_migrations.source must be TEXT NOT NULL");
  }

  const legacyIdCol = byName.get("legacy_id");
  if (
    !legacyIdCol ||
    legacyIdCol.type.trim().toUpperCase() !== "INTEGER" ||
    Number(legacyIdCol.notnull) !== 0
  ) {
    issues.push("z3_local_migrations.legacy_id must be nullable INTEGER");
  }

  const hasLegacyIdUniqueIndex = input.indexes.some(
    (idx) => Number(idx.unique) === 1 && idx.columns.length === 1 && idx.columns[0] === "legacy_id",
  );
  if (!hasLegacyIdUniqueIndex) {
    issues.push("z3_local_migrations.legacy_id must have a UNIQUE constraint");
  }

  const normalizedSql = (input.tableSql ?? "").replace(/\s+/g, " ").toLowerCase();
  if (
    !normalizedSql.includes("check") ||
    !normalizedSql.includes("'legacy'") ||
    !normalizedSql.includes("'native'")
  ) {
    issues.push("z3_local_migrations is missing source/legacy_id CHECK constraints");
  }

  return { valid: issues.length === 0, issues };
}

function sameColumns(actual: ReadonlyArray<string>, expected: ReadonlyArray<string>): boolean {
  return actual.length === expected.length && actual.every((col, index) => col === expected[index]);
}

function evaluateRemoteDelegationSchema(input: {
  readonly intentsTableExists: boolean;
  readonly intentsColumns: ReadonlyArray<PragmaTableInfoRow>;
  readonly intentsIndexes: ReadonlyArray<{
    readonly name: string;
    readonly unique: number;
    readonly partial: number;
    readonly columns: ReadonlyArray<string>;
  }>;
  readonly receiptsTableExists: boolean;
  readonly receiptsColumns: ReadonlyArray<PragmaTableInfoRow>;
  readonly receiptsIndexes: ReadonlyArray<{
    readonly name: string;
    readonly unique: number;
    readonly partial: number;
    readonly columns: ReadonlyArray<string>;
  }>;
}): Z3RemoteDelegationSchemaFact {
  const issues: Array<string> = [];

  if (!input.intentsTableExists) {
    issues.push("missing table remote_delegation_intents");
  } else {
    const colMap = new Map(input.intentsColumns.map((col) => [col.name, col]));
    for (const required of REMOTE_DELEGATION_INTENTS_REQUIRED_COLUMNS) {
      if (!colMap.has(required)) {
        issues.push(`missing column remote_delegation_intents.${required}`);
      }
    }
    const pkCols = input.intentsColumns
      .filter((col) => Number(col.pk) > 0)
      .toSorted((a, b) => Number(a.pk) - Number(b.pk))
      .map((col) => col.name);
    if (!sameColumns(pkCols, ["intent_id"])) {
      issues.push(
        `remote_delegation_intents primary key mismatch (expected [intent_id], got [${pkCols.join(", ")}])`,
      );
    }

    const indexMap = new Map(input.intentsIndexes.map((idx) => [idx.name, idx]));
    const opKeyIdx = indexMap.get("idx_remote_delegation_intents_op_key");
    if (
      !opKeyIdx ||
      Number(opKeyIdx.unique) !== 1 ||
      Number(opKeyIdx.partial) !== 0 ||
      !sameColumns(opKeyIdx.columns, ["environment_id", "request_namespace", "operation_key"])
    ) {
      issues.push(
        "missing or invalid non-partial unique index idx_remote_delegation_intents_op_key(environment_id, request_namespace, operation_key)",
      );
    }

    const parentClientIdx = indexMap.get("idx_remote_delegation_intents_parent_client_key");
    if (
      !parentClientIdx ||
      Number(parentClientIdx.partial) !== 0 ||
      !sameColumns(parentClientIdx.columns, [
        "parent_thread_id",
        "environment_id",
        "client_request_id",
        "status",
      ])
    ) {
      issues.push(
        "missing or invalid index idx_remote_delegation_intents_parent_client_key(parent_thread_id, environment_id, client_request_id, status)",
      );
    }

    const statusIdx = indexMap.get("idx_remote_delegation_intents_status");
    if (
      !statusIdx ||
      Number(statusIdx.partial) !== 0 ||
      !sameColumns(statusIdx.columns, ["status", "expires_at"])
    ) {
      issues.push(
        "missing or invalid index idx_remote_delegation_intents_status(status, expires_at)",
      );
    }
  }

  if (!input.receiptsTableExists) {
    issues.push("missing table remote_launch_operation_keys");
  } else {
    const colMap = new Map(input.receiptsColumns.map((col) => [col.name, col]));
    for (const required of REMOTE_LAUNCH_OPERATION_KEYS_REQUIRED_COLUMNS) {
      if (!colMap.has(required)) {
        issues.push(`missing column remote_launch_operation_keys.${required}`);
      }
    }
    const pkCols = input.receiptsColumns
      .filter((col) => Number(col.pk) > 0)
      .toSorted((a, b) => Number(a.pk) - Number(b.pk))
      .map((col) => col.name);
    if (!sameColumns(pkCols, ["owner_namespace", "operation_key"])) {
      issues.push(
        `remote_launch_operation_keys primary key mismatch (expected [owner_namespace, operation_key], got [${pkCols.join(", ")}])`,
      );
    }

    const indexMap = new Map(input.receiptsIndexes.map((idx) => [idx.name, idx]));
    const threadIdx = indexMap.get("idx_remote_launch_operation_keys_thread");
    if (
      !threadIdx ||
      Number(threadIdx.partial) !== 0 ||
      !sameColumns(threadIdx.columns, ["thread_id"])
    ) {
      issues.push("missing or invalid index idx_remote_launch_operation_keys_thread(thread_id)");
    }
  }

  return {
    intentsTableExists: input.intentsTableExists,
    receiptsTableExists: input.receiptsTableExists,
    valid: issues.length === 0,
    issues,
  };
}

function quoteSqliteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function readIndexesSync(
  db: NodeSqlite.DatabaseSync,
  tableName: string,
): Array<{
  readonly name: string;
  readonly unique: number;
  readonly partial: number;
  readonly columns: ReadonlyArray<string>;
}> {
  const list = db
    .prepare(`PRAGMA index_list(${quoteSqliteIdent(tableName)})`)
    .all() as unknown as Array<PragmaIndexListRow>;
  return list.map((idx) => {
    const info = db
      .prepare(`PRAGMA index_info(${quoteSqliteIdent(idx.name)})`)
      .all() as unknown as Array<PragmaIndexInfoRow>;
    const columns = info
      .toSorted((a, b) => Number(a.seqno) - Number(b.seqno))
      .map((row) => String(row.name ?? ""));
    return {
      name: String(idx.name),
      unique: Number(idx.unique),
      partial: Number(idx.partial ?? 0),
      columns,
    };
  });
}

export function inspectZ3DatabaseSync(db: NodeSqlite.DatabaseSync): Z3DatabaseMigrationState {
  const tables = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ readonly name: string; readonly sql: string | null }>;
  const tableSqlByName = new Map(
    tables.map((row) => [String(row.name), row.sql ? String(row.sql) : null]),
  );

  const hasEffectMigrationsTable = tableSqlByName.has("effect_sql_migrations");
  const history = hasEffectMigrationsTable
    ? (
        db
          .prepare("SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id")
          .all() as Array<{ readonly migration_id: number; readonly name: string }>
      ).map((row) => ({ id: Number(row.migration_id), name: String(row.name) }))
    : [];

  let localLedger: Z3LocalLedgerSnapshot = { exists: false };
  if (tableSqlByName.has("z3_local_migrations")) {
    const columns = db
      .prepare("PRAGMA table_info('z3_local_migrations')")
      .all() as unknown as Array<PragmaTableInfoRow>;
    const indexes = readIndexesSync(db, "z3_local_migrations");
    const check = evaluateLocalLedgerSchema({
      tableSql: tableSqlByName.get("z3_local_migrations") ?? null,
      columns,
      indexes,
    });
    const rows = check.valid
      ? (
          db
            .prepare("SELECT name, source, legacy_id FROM z3_local_migrations ORDER BY name")
            .all() as Array<{
            readonly name: string;
            readonly source: string;
            readonly legacy_id: number | null;
          }>
        ).map((row) => ({
          name: String(row.name),
          source: String(row.source),
          legacyId:
            row.legacy_id === null || row.legacy_id === undefined ? null : Number(row.legacy_id),
        }))
      : [];
    localLedger = {
      exists: true,
      schemaValid: check.valid,
      schemaIssues: check.issues,
      rows,
    };
  }

  const scheduledTasksTableExists = tableSqlByName.has("scheduled_tasks");
  const gateScriptColumn = scheduledTasksTableExists
    ? evaluateGateScriptColumn(
        db
          .prepare("PRAGMA table_info('scheduled_tasks')")
          .all() as unknown as Array<PragmaTableInfoRow>,
      )
    : { exists: false, count: 0, validTypeAndNullable: false };

  const intentsTableExists = tableSqlByName.has("remote_delegation_intents");
  const receiptsTableExists = tableSqlByName.has("remote_launch_operation_keys");
  const remoteDelegationSchema = evaluateRemoteDelegationSchema({
    intentsTableExists,
    intentsColumns: intentsTableExists
      ? (db
          .prepare("PRAGMA table_info('remote_delegation_intents')")
          .all() as unknown as Array<PragmaTableInfoRow>)
      : [],
    intentsIndexes: intentsTableExists ? readIndexesSync(db, "remote_delegation_intents") : [],
    receiptsTableExists,
    receiptsColumns: receiptsTableExists
      ? (db
          .prepare("PRAGMA table_info('remote_launch_operation_keys')")
          .all() as unknown as Array<PragmaTableInfoRow>)
      : [],
    receiptsIndexes: receiptsTableExists ? readIndexesSync(db, "remote_launch_operation_keys") : [],
  });

  return {
    hasEffectMigrationsTable,
    history,
    localLedger,
    schemaFacts: {
      scheduledTasksTableExists,
      gateScriptColumn,
      remoteDelegationSchema,
    },
  };
}

const readIndexesEffect = Effect.fn("z3LocalMigrations.readIndexes")(function* (tableName: string) {
  const sql = yield* SqlClient.SqlClient;
  const list = yield* sql.unsafe<PragmaIndexListRow>(
    `PRAGMA index_list(${quoteSqliteIdent(tableName)})`,
  );
  const results: Array<{
    readonly name: string;
    readonly unique: number;
    readonly partial: number;
    readonly columns: ReadonlyArray<string>;
  }> = [];
  for (const idx of list) {
    const info = yield* sql.unsafe<PragmaIndexInfoRow>(
      `PRAGMA index_info(${quoteSqliteIdent(idx.name)})`,
    );
    const columns = info
      .toSorted((a, b) => Number(a.seqno) - Number(b.seqno))
      .map((row) => String(row.name ?? ""));
    results.push({
      name: String(idx.name),
      unique: Number(idx.unique),
      partial: Number(idx.partial ?? 0),
      columns,
    });
  }
  return results;
});

export const inspectZ3Database = Effect.fn("z3LocalMigrations.inspectDatabase")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string; readonly sql: string | null }>`
    SELECT name, sql FROM sqlite_master WHERE type = 'table'
  `;
  const tableSqlByName = new Map(tables.map((row) => [row.name, row.sql]));

  const hasEffectMigrationsTable = tableSqlByName.has("effect_sql_migrations");
  const history = hasEffectMigrationsTable
    ? (yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `).map((row) => ({ id: Number(row.migration_id), name: String(row.name) }))
    : [];

  let localLedger: Z3LocalLedgerSnapshot = { exists: false };
  if (tableSqlByName.has("z3_local_migrations")) {
    const columns = yield* sql.unsafe<PragmaTableInfoRow>(
      "PRAGMA table_info('z3_local_migrations')",
    );
    const indexes = yield* readIndexesEffect("z3_local_migrations");
    const check = evaluateLocalLedgerSchema({
      tableSql: tableSqlByName.get("z3_local_migrations") ?? null,
      columns,
      indexes,
    });
    const rows = check.valid
      ? (yield* sql<{
          readonly name: string;
          readonly source: string;
          readonly legacy_id: number | null;
        }>`SELECT name, source, legacy_id FROM z3_local_migrations ORDER BY name`).map((row) => ({
          name: String(row.name),
          source: String(row.source),
          legacyId:
            row.legacy_id === null || row.legacy_id === undefined ? null : Number(row.legacy_id),
        }))
      : [];
    localLedger = {
      exists: true,
      schemaValid: check.valid,
      schemaIssues: check.issues,
      rows,
    };
  }

  const scheduledTasksTableExists = tableSqlByName.has("scheduled_tasks");
  const gateScriptColumn = scheduledTasksTableExists
    ? evaluateGateScriptColumn(
        yield* sql.unsafe<PragmaTableInfoRow>("PRAGMA table_info('scheduled_tasks')"),
      )
    : { exists: false, count: 0, validTypeAndNullable: false };

  const intentsTableExists = tableSqlByName.has("remote_delegation_intents");
  const receiptsTableExists = tableSqlByName.has("remote_launch_operation_keys");
  const remoteDelegationSchema = evaluateRemoteDelegationSchema({
    intentsTableExists,
    intentsColumns: intentsTableExists
      ? yield* sql.unsafe<PragmaTableInfoRow>("PRAGMA table_info('remote_delegation_intents')")
      : [],
    intentsIndexes: intentsTableExists ? yield* readIndexesEffect("remote_delegation_intents") : [],
    receiptsTableExists,
    receiptsColumns: receiptsTableExists
      ? yield* sql.unsafe<PragmaTableInfoRow>("PRAGMA table_info('remote_launch_operation_keys')")
      : [],
    receiptsIndexes: receiptsTableExists
      ? yield* readIndexesEffect("remote_launch_operation_keys")
      : [],
  });

  return {
    hasEffectMigrationsTable,
    history,
    localLedger,
    schemaFacts: {
      scheduledTasksTableExists,
      gateScriptColumn,
      remoteDelegationSchema,
    },
  } satisfies Z3DatabaseMigrationState;
});

function badStateError(message: string) {
  return new Migrator.MigrationError({
    kind: "BadState",
    message,
  });
}

/**
 * T0: Atomically adopts an exact legacy Z3 tail ([L134] or [L134, L135]) into z3_local_migrations
 * and removes only those exact rows from effect_sql_migrations so upstream U134/U135 can run cleanly.
 */
export const adoptLegacyZ3Migrations = Effect.fn("z3LocalMigrations.adoptLegacy")(function* (
  upstreamManifest: ReadonlyArray<Z3ManifestEntry>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const state = yield* inspectZ3Database();
      const plan = planZ3Migrations({
        ...state,
        upstreamManifest,
      });
      if (plan.failure !== null) {
        return yield* badStateError(
          `Cannot adopt legacy Z3 migrations (stage T0): ${plan.failure}`,
        );
      }
      if (plan.adopt.length === 0) {
        return [] as ReadonlyArray<Z3LocalMigrationName>;
      }

      const tailRows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name
        FROM effect_sql_migrations
        WHERE migration_id >= ${Z3_LEGACY_ANCHOR_ID}
        ORDER BY migration_id
      `;
      const anchor = tailRows.find((row) => row.migration_id === Z3_LEGACY_ANCHOR_ID);
      if (anchor?.name !== Z3_LEGACY_ANCHOR_NAME) {
        return yield* badStateError(
          `Cannot adopt legacy Z3 migrations (stage T0): expected migration ${Z3_LEGACY_ANCHOR_ID} to be ${Z3_LEGACY_ANCHOR_NAME}.`,
        );
      }

      yield* sql.unsafe(Z3_LOCAL_MIGRATIONS_TABLE_DDL);

      const adoptedNames: Array<Z3LocalMigrationName> = [];
      for (const item of plan.adopt) {
        const expectedEntry = Z3_LOCAL_MIGRATIONS.find(
          (entry) => entry.legacyId === item.id && entry.name === item.name,
        );
        if (!expectedEntry) {
          return yield* badStateError(
            `Cannot adopt non-whitelisted legacy migration ${item.id}_${item.name} (stage T0).`,
          );
        }

        yield* sql`
          INSERT INTO z3_local_migrations (name, source, legacy_id)
          SELECT name, 'legacy', migration_id
          FROM effect_sql_migrations
          WHERE migration_id = ${item.id} AND name = ${item.name}
          ON CONFLICT(name) DO NOTHING
        `;

        const verified = yield* sql<{
          readonly name: string;
          readonly source: string;
          readonly legacy_id: number | null;
        }>`
          SELECT name, source, legacy_id
          FROM z3_local_migrations
          WHERE name = ${item.name}
        `;
        if (
          verified.length !== 1 ||
          verified[0]!.source !== "legacy" ||
          Number(verified[0]!.legacy_id) !== item.id
        ) {
          return yield* badStateError(
            `Failed to record legacy migration ${item.id}_${item.name} in z3_local_migrations (stage T0).`,
          );
        }

        const deleted = yield* sql<{ readonly migration_id: number; readonly name: string }>`
          DELETE FROM effect_sql_migrations
          WHERE migration_id = ${item.id}
            AND name = ${item.name}
            AND EXISTS (
              SELECT 1 FROM z3_local_migrations
              WHERE name = ${item.name}
                AND source = 'legacy'
                AND legacy_id = ${item.id}
            )
          RETURNING migration_id, name
        `;
        if (
          deleted.length !== 1 ||
          Number(deleted[0]!.migration_id) !== item.id ||
          deleted[0]!.name !== item.name
        ) {
          return yield* badStateError(
            `Expected exactly 1 upstream ledger row deleted for ${item.id}_${item.name}, got ${deleted.length} (stage T0).`,
          );
        }
        adoptedNames.push(item.name);
      }

      const [headRow] = yield* sql<{ readonly head: number | null }>`
        SELECT MAX(migration_id) AS head FROM effect_sql_migrations
      `;
      if (Number(headRow?.head) !== Z3_LEGACY_ANCHOR_ID) {
        return yield* badStateError(
          `Expected effect_sql_migrations head to be ${Z3_LEGACY_ANCHOR_ID} after legacy adoption, got ${String(headRow?.head)} (stage T0).`,
        );
      }

      const [anchorAfter] = yield* sql<{ readonly name: string }>`
        SELECT name FROM effect_sql_migrations WHERE migration_id = ${Z3_LEGACY_ANCHOR_ID}
      `;
      if (anchorAfter?.name !== Z3_LEGACY_ANCHOR_NAME) {
        return yield* badStateError(
          `Anchor migration ${Z3_LEGACY_ANCHOR_ID} changed unexpectedly during legacy adoption (stage T0).`,
        );
      }

      return adoptedNames as ReadonlyArray<Z3LocalMigrationName>;
    }),
  );
});

export const verifyUpstreamGateScriptColumn = Effect.fn(
  "z3LocalMigrations.verifyUpstreamGateScriptColumn",
)(function* () {
  const state = yield* inspectZ3Database();
  if (!state.schemaFacts.scheduledTasksTableExists) {
    return yield* badStateError(
      "Expected scheduled_tasks table after upstream migration 135 (stage T2).",
    );
  }
  const col = state.schemaFacts.gateScriptColumn;
  if (!col.exists || col.count !== 1 || !col.validTypeAndNullable) {
    return yield* badStateError(
      "Post-check failed after upstream migration 135: scheduled_tasks.gate_script must be a single nullable TEXT column (stage T2).",
    );
  }
});

/**
 * T3/T4: Runs any unapplied Z3 local migrations sequentially, one transaction per migration.
 * Never issues CREATE TABLE z3_local_migrations when there is no local work pending.
 */
export const runPendingZ3LocalMigrations = Effect.fn("z3LocalMigrations.runPending")(function* (
  upstreamManifest: ReadonlyArray<Z3ManifestEntry>,
) {
  const initialState = yield* inspectZ3Database();
  const initialPlan = planZ3Migrations({
    ...initialState,
    upstreamManifest,
  });
  if (initialPlan.failure !== null) {
    return yield* badStateError(
      `Cannot run Z3 local migrations (stage T3/T4): ${initialPlan.failure}`,
    );
  }
  if (initialPlan.localPending.length === 0) {
    return [] as ReadonlyArray<Z3LocalMigrationName>;
  }

  const sql = yield* SqlClient.SqlClient;
  const executed: Array<Z3LocalMigrationName> = [];

  for (const entry of Z3_LOCAL_MIGRATIONS) {
    if (!initialPlan.localPending.includes(entry.name)) {
      continue;
    }

    const ran = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql.unsafe(Z3_LOCAL_MIGRATIONS_TABLE_DDL);
        const existing = yield* sql<{
          readonly name: string;
          readonly source: string;
          readonly legacy_id: number | null;
        }>`
          SELECT name, source, legacy_id
          FROM z3_local_migrations
          WHERE name = ${entry.name}
        `;
        if (existing.length > 0) {
          const row = existing[0]!;
          const validExisting =
            (row.source === "legacy" && Number(row.legacy_id) === entry.legacyId) ||
            (row.source === "native" && row.legacy_id === null);
          if (!validExisting) {
            return yield* badStateError(
              `Invalid existing z3_local_migrations row for ${entry.name} (stage T3/T4).`,
            );
          }
          if (entry.name === "RemoteDelegationIntents") {
            const checkState = yield* inspectZ3Database();
            if (!checkState.schemaFacts.remoteDelegationSchema.valid) {
              return yield* badStateError(
                `RemoteDelegationIntents schema validation failed: ${checkState.schemaFacts.remoteDelegationSchema.issues.join("; ")}`,
              );
            }
          }
          return false;
        }

        yield* LOCAL_MIGRATION_EFFECTS[entry.name];

        if (entry.name === "RemoteDelegationIntents") {
          const postState = yield* inspectZ3Database();
          if (!postState.schemaFacts.remoteDelegationSchema.valid) {
            return yield* badStateError(
              `Post-check failed for RemoteDelegationIntents: ${postState.schemaFacts.remoteDelegationSchema.issues.join("; ")}`,
            );
          }
        }

        yield* sql`
          INSERT INTO z3_local_migrations (name, source, legacy_id)
          VALUES (${entry.name}, 'native', NULL)
        `;
        return true;
      }),
    );

    if (ran) {
      executed.push(entry.name);
    }
  }

  return executed as ReadonlyArray<Z3LocalMigrationName>;
});
