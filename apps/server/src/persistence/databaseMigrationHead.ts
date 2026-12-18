// oxlint-disable effecttsgo/node-builtin-import -- read synchronously by the preflight subprocess and at startup.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";

import { migrationManifest } from "./Migrations.ts";
import { inspectZ3DatabaseSync } from "./z3LocalMigrations.ts";
import type { Z3DatabaseMigrationState } from "./z3MigrationPlan.ts";

export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));

/** Migrations the database records, read-only. A missing or new database records none; one that
 * exists but cannot be read is null, since its history is unknown. */
export function recordedMigrations(
  databasePath: string,
): ReadonlyArray<{ readonly id: number; readonly name: string }> | null {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  } catch {
    return NodeFS.existsSync(databasePath) ? null : [];
  }
  try {
    const hasTable = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'",
      )
      .get();
    if (hasTable === undefined) return [];
    return db
      .prepare("SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id")
      .all()
      .map((row) => ({ id: Number(row.migration_id), name: String(row.name) }));
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // A read-only handle has nothing to flush; the result above already stands.
    }
  }
}

/**
 * Inspects migration ledgers and required Z3/upstream schema facts read-only for service preflight.
 * A missing database returns an empty fresh state; an existing unreadable database returns null.
 */
export function inspectDatabaseMigrationState(
  databasePath: string,
): Z3DatabaseMigrationState | null {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  } catch {
    return NodeFS.existsSync(databasePath)
      ? null
      : {
          hasEffectMigrationsTable: false,
          history: [],
          localLedger: { exists: false },
          schemaFacts: {
            scheduledTasksTableExists: false,
            gateScriptColumn: { exists: false, count: 0, validTypeAndNullable: false },
            remoteDelegationSchema: {
              intentsTableExists: false,
              receiptsTableExists: false,
              valid: false,
              issues: [
                "missing table remote_delegation_intents",
                "missing table remote_launch_operation_keys",
              ],
            },
          },
        };
  }
  try {
    return inspectZ3DatabaseSync(db);
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // A read-only handle has nothing to flush; the result above already stands.
    }
  }
}

/** Highest migration the database holds once this build's startup migrations have run. A newer
 * build may have recorded more than this build knows. Undefined when the database is unreadable. */
export function databaseMigrationHead(databasePath: string): number | undefined {
  const recorded = recordedMigrations(databasePath);
  return recorded === null
    ? undefined
    : Math.max(BUILD_MIGRATION_HEAD, ...recorded.map(({ id }) => id));
}
