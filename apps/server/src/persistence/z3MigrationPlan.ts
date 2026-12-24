import { reconciledV2PreviewHistory } from "./reconcileV2PreviewMigration.ts";

export type Z3MigrationRow = { readonly id: number; readonly name: string };
export type Z3ManifestEntry = readonly [id: number, name: string];

export const Z3_FIRST_V2_MIGRATION_ID = 55;
export const Z3_LEGACY_ANCHOR_ID = 133;
export const Z3_LEGACY_ANCHOR_NAME = "StripStoredToolOutputImageBytes";
export const Z3_UPSTREAM_GATE_SCRIPT_MIGRATION_ID = 135;
export const Z3_UPSTREAM_GATE_SCRIPT_MIGRATION_NAME = "ScheduledTaskGateScript";

export const Z3_LOCAL_MIGRATIONS = [
  {
    name: "ClearGuaguaManagerThreadPullRequests",
    legacyId: 134,
    minUpstreamId: 135,
  },
  {
    name: "RemoteDelegationIntents",
    legacyId: 135,
    minUpstreamId: 135,
  },
  {
    name: "RepairCancelledManagerReceipts",
    legacyId: null,
    minUpstreamId: 135,
  },
] as const;

export type Z3LocalMigrationEntry = (typeof Z3_LOCAL_MIGRATIONS)[number];
export type Z3LocalMigrationName = Z3LocalMigrationEntry["name"];

export const Z3_LOCAL_MIGRATION_NAMES: ReadonlySet<string> = new Set(
  Z3_LOCAL_MIGRATIONS.map((entry) => entry.name),
);

export const Z3_LEGACY_TAIL_BY_ID = new Map<number, Z3LocalMigrationEntry>(
  Z3_LOCAL_MIGRATIONS.filter((entry) => entry.legacyId !== null).map((entry) => [
    entry.legacyId,
    entry,
  ]),
);

export const Z3_LOCAL_MIGRATION_BY_NAME = new Map<Z3LocalMigrationName, Z3LocalMigrationEntry>(
  Z3_LOCAL_MIGRATIONS.map((entry) => [entry.name, entry]),
);

export interface Z3LocalLedgerRow {
  readonly name: string;
  readonly source: string;
  readonly legacyId: number | null;
}

export type Z3LocalLedgerSnapshot =
  | { readonly exists: false }
  | {
      readonly exists: true;
      readonly schemaValid: boolean;
      readonly schemaIssues: ReadonlyArray<string>;
      readonly rows: ReadonlyArray<Z3LocalLedgerRow>;
    };

export interface Z3GateScriptColumnFact {
  readonly exists: boolean;
  readonly count: number;
  readonly validTypeAndNullable: boolean;
}

export interface Z3RemoteDelegationSchemaFact {
  readonly intentsTableExists: boolean;
  readonly receiptsTableExists: boolean;
  readonly valid: boolean;
  readonly issues: ReadonlyArray<string>;
}

export interface Z3SchemaFacts {
  readonly scheduledTasksTableExists: boolean;
  readonly gateScriptColumn: Z3GateScriptColumnFact;
  readonly remoteDelegationSchema: Z3RemoteDelegationSchemaFact;
}

export interface Z3DatabaseMigrationState {
  readonly hasEffectMigrationsTable: boolean;
  readonly history: ReadonlyArray<Z3MigrationRow>;
  readonly localLedger: Z3LocalLedgerSnapshot;
  readonly schemaFacts: Z3SchemaFacts;
}

export interface Z3LegacyAdoption {
  readonly id: number;
  readonly name: Z3LocalMigrationName;
}

export interface Z3MigrationPlanInput extends Z3DatabaseMigrationState {
  readonly upstreamManifest: ReadonlyArray<Z3ManifestEntry>;
  readonly toMigrationInclusive?: number | undefined;
}

export interface Z3MigrationPlan {
  readonly failure: string | null;
  readonly hasPreviewReconciliation: boolean;
  readonly normalizedHistory: ReadonlyArray<Z3MigrationRow>;
  readonly adopt: ReadonlyArray<Z3LegacyAdoption>;
  readonly upstreamPending: ReadonlyArray<Z3ManifestEntry>;
  readonly localPending: ReadonlyArray<Z3LocalMigrationName>;
  readonly hasWork: boolean;
}

export function findSkippedV2Migrations(
  upstreamManifest: ReadonlyArray<Z3ManifestEntry>,
  recorded: ReadonlyArray<Z3MigrationRow>,
  throughId?: number,
): string[] {
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.id));
  const recordedNames = new Map(recorded.map((row) => [row.id, row.name]));
  return upstreamManifest.flatMap(([id, name]) => {
    if (
      id < Z3_FIRST_V2_MIGRATION_ID ||
      id > latestRecordedId ||
      (throughId !== undefined && id > throughId)
    ) {
      return [];
    }
    const recordedName = recordedNames.get(id);
    return recordedName === name ? [] : [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
}

function failPlan(
  failure: string,
  normalizedHistory: ReadonlyArray<Z3MigrationRow> = [],
): Z3MigrationPlan {
  return {
    failure,
    hasPreviewReconciliation: false,
    normalizedHistory,
    adopt: [],
    upstreamPending: [],
    localPending: [],
    hasWork: false,
  };
}

function isLocalMigrationName(name: string): name is Z3LocalMigrationName {
  return Z3_LOCAL_MIGRATION_NAMES.has(name);
}

export function planZ3Migrations(input: Z3MigrationPlanInput): Z3MigrationPlan {
  const {
    upstreamManifest,
    hasEffectMigrationsTable,
    history,
    localLedger,
    schemaFacts,
    toMigrationInclusive,
  } = input;

  if (!hasEffectMigrationsTable) {
    if (localLedger.exists) {
      return failPlan(
        "Database contains z3_local_migrations without effect_sql_migrations; refusing to treat it as a fresh database.",
      );
    }
    if (schemaFacts.scheduledTasksTableExists && schemaFacts.gateScriptColumn.exists) {
      return failPlan(
        "Database already has scheduled_tasks.gate_script without effect_sql_migrations; refusing to migrate inconsistent schema.",
      );
    }
    const upstreamPending = upstreamManifest.filter(
      ([id]) => toMigrationInclusive === undefined || id <= toMigrationInclusive,
    );
    const localPending: ReadonlyArray<Z3LocalMigrationName> =
      toMigrationInclusive === undefined ? Z3_LOCAL_MIGRATIONS.map((entry) => entry.name) : [];
    return {
      failure: null,
      hasPreviewReconciliation: false,
      normalizedHistory: [],
      adopt: [],
      upstreamPending,
      localPending,
      hasWork: upstreamPending.length > 0 || localPending.length > 0,
    };
  }

  // Validate existing local ledger schema and entries first.
  const localLedgerByName = new Map<Z3LocalMigrationName, Z3LocalLedgerRow>();
  if (localLedger.exists) {
    if (!localLedger.schemaValid) {
      return failPlan(
        `Invalid z3_local_migrations schema: ${localLedger.schemaIssues.join("; ") || "missing required columns or constraints"}.`,
      );
    }
    for (const row of localLedger.rows) {
      if (!isLocalMigrationName(row.name)) {
        return failPlan(`Unknown local migration recorded in z3_local_migrations: ${row.name}.`);
      }
      const expected = Z3_LOCAL_MIGRATION_BY_NAME.get(row.name)!;
      if (row.source === "legacy") {
        if (expected.legacyId === null || row.legacyId !== expected.legacyId) {
          return failPlan(
            `Invalid legacy_id for z3_local_migrations(${row.name}): expected ${expected.legacyId}, got ${String(row.legacyId)}.`,
          );
        }
      } else if (row.source === "native") {
        if (row.legacyId !== null) {
          return failPlan(
            `Invalid legacy_id for native z3_local_migrations(${row.name}): expected NULL, got ${String(row.legacyId)}.`,
          );
        }
      } else {
        return failPlan(
          `Invalid source for z3_local_migrations(${row.name}): ${String(row.source)}.`,
        );
      }
      localLedgerByName.set(row.name, row);
    }
  }

  // Reconcile V2 preview history in memory before examining the Z3 tail.
  const hasPreviewReconciliation = history.some(
    (row) => row.name === "OrchestrationV2" && (row.id === 53 || row.id === 54),
  );
  const reconciled = reconciledV2PreviewHistory(history);
  if (reconciled === null) {
    return failPlan("an unexpected V2 preview history");
  }

  const maxReconciledId = Math.max(0, ...reconciled.map((row) => row.id));
  const rowById = new Map(reconciled.map((row) => [row.id, row]));
  const legacyRowsPresent = reconciled.filter((row) => isLocalMigrationName(row.name));

  const adopt: Array<Z3LegacyAdoption> = [];
  let normalizedHistory: ReadonlyArray<Z3MigrationRow> = reconciled;

  if (legacyRowsPresent.length > 0) {
    if (hasPreviewReconciliation) {
      return failPlan(
        "Database contains both V2 preview history and legacy Z3 tail migrations; refusing automatic reconciliation.",
      );
    }

    const row133 = rowById.get(Z3_LEGACY_ANCHOR_ID);
    const row134 = rowById.get(134);
    const row135 = rowById.get(135);

    const isExactL134 =
      row134?.name === "ClearGuaguaManagerThreadPullRequests" &&
      row135 === undefined &&
      maxReconciledId === 134 &&
      legacyRowsPresent.length === 1;

    const isExactL135 =
      row134?.name === "ClearGuaguaManagerThreadPullRequests" &&
      row135?.name === "RemoteDelegationIntents" &&
      maxReconciledId === 135 &&
      legacyRowsPresent.length === 2;

    if (!isExactL134 && !isExactL135) {
      const recordedSummary = reconciled
        .filter((row) => row.id >= Z3_LEGACY_ANCHOR_ID || isLocalMigrationName(row.name))
        .map((row) => `${row.id}_${row.name}`)
        .join(", ");
      return failPlan(
        `Unsupported legacy Z3 migration tail (${recordedSummary}); only an exact [134_ClearGuaguaManagerThreadPullRequests] or [134_ClearGuaguaManagerThreadPullRequests, 135_RemoteDelegationIntents] tail after 133 can be reconciled.`,
      );
    }

    if (row133?.name !== Z3_LEGACY_ANCHOR_NAME) {
      return failPlan(
        `Cannot reconcile legacy Z3 tail because migration ${Z3_LEGACY_ANCHOR_ID} is ${row133 ? row133.name : "missing"} instead of ${Z3_LEGACY_ANCHOR_NAME}.`,
      );
    }

    if (toMigrationInclusive !== undefined) {
      return failPlan(
        `Cannot run bounded upstream migration to ${toMigrationInclusive} on a database with unreconciled legacy Z3 tail migrations.`,
      );
    }

    adopt.push({ id: 134, name: "ClearGuaguaManagerThreadPullRequests" });
    if (isExactL135) {
      adopt.push({ id: 135, name: "RemoteDelegationIntents" });
    }

    for (const item of adopt) {
      const existingLocal = localLedgerByName.get(item.name);
      if (
        existingLocal !== undefined &&
        (existingLocal.source !== "legacy" || existingLocal.legacyId !== item.id)
      ) {
        return failPlan(
          `Conflicting z3_local_migrations row for ${item.name} (source=${existingLocal.source}, legacy_id=${String(existingLocal.legacyId)}) while adopting legacy migration ${item.id}.`,
        );
      }
    }

    const adoptedIds = new Set(adopt.map((item) => item.id));
    normalizedHistory = reconciled.filter((row) => !adoptedIds.has(row.id));
  }

  // Reject databases ahead of this build's upstream migration manifest so neither preflight nor
  // boot attempts to schedule local writes against an unknown future schema.
  const maxUpstreamManifestId = upstreamManifest.reduce((max, [id]) => Math.max(max, id), 0);
  const aheadOfManifest = normalizedHistory.filter((row) => row.id > maxUpstreamManifestId);
  if (aheadOfManifest.length > 0) {
    const summary = aheadOfManifest.map((row) => `${row.id}_${row.name}`).join(", ");
    return failPlan(
      `Database contains migrations ahead of this build (${summary}); refusing automatic reconciliation or local writes.`,
      normalizedHistory,
    );
  }

  // Validate upstream V2 history after stripping an adoptable legacy tail.
  const skipped = findSkippedV2Migrations(
    upstreamManifest,
    normalizedHistory,
    adopt.length > 0 ? Z3_LEGACY_ANCHOR_ID : toMigrationInclusive,
  );
  if (skipped.length > 0) {
    return failPlan(skipped.join(", "), normalizedHistory);
  }

  // Validate scheduled_tasks.gate_script consistency with upstream migration 135.
  const hasUpstream135 = normalizedHistory.some(
    (row) =>
      row.id === Z3_UPSTREAM_GATE_SCRIPT_MIGRATION_ID &&
      row.name === Z3_UPSTREAM_GATE_SCRIPT_MIGRATION_NAME,
  );
  if (hasUpstream135) {
    if (!schemaFacts.scheduledTasksTableExists) {
      return failPlan(
        "Migration 135_ScheduledTaskGateScript is recorded, but table scheduled_tasks is missing.",
        normalizedHistory,
      );
    }
    if (
      !schemaFacts.gateScriptColumn.exists ||
      schemaFacts.gateScriptColumn.count !== 1 ||
      !schemaFacts.gateScriptColumn.validTypeAndNullable
    ) {
      return failPlan(
        "Migration 135_ScheduledTaskGateScript is recorded, but scheduled_tasks.gate_script is missing or has an unexpected definition.",
        normalizedHistory,
      );
    }
  } else if (schemaFacts.scheduledTasksTableExists && schemaFacts.gateScriptColumn.exists) {
    return failPlan(
      "Column scheduled_tasks.gate_script already exists even though 135_ScheduledTaskGateScript is not recorded; refusing to duplicate or assume migration state.",
      normalizedHistory,
    );
  }

  // Validate RemoteDelegationIntents schema whenever L135 is being adopted or already recorded locally.
  const requiresRemoteDelegationSchema =
    adopt.some((item) => item.name === "RemoteDelegationIntents") ||
    localLedgerByName.has("RemoteDelegationIntents");
  if (requiresRemoteDelegationSchema && !schemaFacts.remoteDelegationSchema.valid) {
    return failPlan(
      `RemoteDelegationIntents is recorded or pending adoption, but its required tables/indexes are incomplete: ${schemaFacts.remoteDelegationSchema.issues.join("; ") || "invalid schema"}.`,
      normalizedHistory,
    );
  }

  const latestNormalizedId = Math.max(0, ...normalizedHistory.map((row) => row.id));
  const upstreamPending = upstreamManifest.filter(
    ([id]) =>
      id > latestNormalizedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );

  let localPending: Array<Z3LocalMigrationName> = [];
  if (toMigrationInclusive === undefined) {
    const coveredLocal = new Set<Z3LocalMigrationName>([
      ...localLedgerByName.keys(),
      ...adopt.map((item) => item.name),
    ]);
    localPending = Z3_LOCAL_MIGRATIONS.map((entry) => entry.name).filter(
      (name) => !coveredLocal.has(name),
    );
  }

  const hasWork =
    hasPreviewReconciliation ||
    adopt.length > 0 ||
    upstreamPending.length > 0 ||
    localPending.length > 0;

  return {
    failure: null,
    hasPreviewReconciliation,
    normalizedHistory,
    adopt,
    upstreamPending,
    localPending,
    hasWork,
  };
}
