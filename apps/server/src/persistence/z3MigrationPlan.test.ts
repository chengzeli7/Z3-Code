import { assert, describe, it } from "@effect/vitest";

import { BUILD_MIGRATION_HEAD, migrationManifest } from "./Migrations.ts";
import {
  planZ3Migrations,
  type Z3DatabaseMigrationState,
  type Z3MigrationRow,
  type Z3SchemaFacts,
} from "./z3MigrationPlan.ts";

function manifestRowsThrough(maxId: number): Array<Z3MigrationRow> {
  return migrationManifest.filter(([id]) => id <= maxId).map(([id, name]) => ({ id, name }));
}

function validSchemaFacts(overrides?: Partial<Z3SchemaFacts>): Z3SchemaFacts {
  return {
    scheduledTasksTableExists: true,
    gateScriptColumn: { exists: false, count: 0, validTypeAndNullable: false },
    remoteDelegationSchema: {
      intentsTableExists: true,
      receiptsTableExists: true,
      valid: true,
      issues: [],
    },
    ...overrides,
  };
}

function stateWith(overrides: Partial<Z3DatabaseMigrationState>): Z3DatabaseMigrationState {
  return {
    hasEffectMigrationsTable: true,
    history: manifestRowsThrough(133),
    localLedger: { exists: false },
    schemaFacts: validSchemaFacts(),
    ...overrides,
  };
}

describe("planZ3Migrations", () => {
  it("plans a fresh database with all upstream and local migrations", () => {
    const plan = planZ3Migrations({
      upstreamManifest: migrationManifest,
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
          issues: ["missing tables"],
        },
      },
    });
    assert.isNull(plan.failure);
    assert.deepStrictEqual(plan.adopt, []);
    assert.strictEqual(plan.upstreamPending.length, migrationManifest.length);
    assert.deepStrictEqual(plan.localPending, [
      "ClearGuaguaManagerThreadPullRequests",
      "RemoteDelegationIntents",
      "RepairCancelledManagerReceipts",
    ]);
    assert.isTrue(plan.hasWork);
  });

  it("plans L133 to run U134/U135 and all local migrations natively", () => {
    const plan = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: manifestRowsThrough(133),
        schemaFacts: validSchemaFacts({
          remoteDelegationSchema: {
            intentsTableExists: false,
            receiptsTableExists: false,
            valid: false,
            issues: ["missing tables"],
          },
        }),
      }),
    });
    assert.isNull(plan.failure);
    assert.deepStrictEqual(plan.adopt, []);
    assert.deepStrictEqual(
      plan.upstreamPending,
      migrationManifest.filter(([id]) => id >= 134),
    );
    assert.deepStrictEqual(plan.localPending, [
      "ClearGuaguaManagerThreadPullRequests",
      "RemoteDelegationIntents",
      "RepairCancelledManagerReceipts",
    ]);
    assert.isTrue(plan.hasWork);
  });

  it("adopts exact [L134] tail, runs U134/U135, skips ClearGuagua, runs RemoteDelegationIntents", () => {
    const plan = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: [
          ...manifestRowsThrough(133),
          { id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
        ],
        schemaFacts: validSchemaFacts({
          remoteDelegationSchema: {
            intentsTableExists: false,
            receiptsTableExists: false,
            valid: false,
            issues: ["missing tables"],
          },
        }),
      }),
    });
    assert.isNull(plan.failure);
    assert.deepStrictEqual(plan.adopt, [{ id: 134, name: "ClearGuaguaManagerThreadPullRequests" }]);
    assert.deepStrictEqual(
      plan.upstreamPending,
      migrationManifest.filter(([id]) => id >= 134),
    );
    assert.deepStrictEqual(plan.localPending, [
      "RemoteDelegationIntents",
      "RepairCancelledManagerReceipts",
    ]);
    assert.isTrue(plan.hasWork);
  });

  it("adopts exact [L134, L135] tail when remote delegation schema is valid", () => {
    const plan = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: [
          ...manifestRowsThrough(133),
          { id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
          { id: 135, name: "RemoteDelegationIntents" },
        ],
      }),
    });
    assert.isNull(plan.failure);
    assert.deepStrictEqual(plan.adopt, [
      { id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
      { id: 135, name: "RemoteDelegationIntents" },
    ]);
    assert.deepStrictEqual(
      plan.upstreamPending,
      migrationManifest.filter(([id]) => id >= 134),
    );
    assert.deepStrictEqual(plan.localPending, ["RepairCancelledManagerReceipts"]);
    assert.isTrue(plan.hasWork);
  });

  it("rejects L135 adoption when remote delegation tables or indexes are incomplete", () => {
    const plan = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: [
          ...manifestRowsThrough(133),
          { id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
          { id: 135, name: "RemoteDelegationIntents" },
        ],
        schemaFacts: validSchemaFacts({
          remoteDelegationSchema: {
            intentsTableExists: true,
            receiptsTableExists: false,
            valid: false,
            issues: ["missing table remote_launch_operation_keys"],
          },
        }),
      }),
    });
    assert.isNotNull(plan.failure);
    assert.include(plan.failure!, "remote_launch_operation_keys");
  });

  it("plans pure U134 and pure U135 without adopting or deleting upstream rows", () => {
    const u134 = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: manifestRowsThrough(134),
      }),
    });
    assert.isNull(u134.failure);
    assert.deepStrictEqual(u134.adopt, []);
    assert.deepStrictEqual(
      u134.upstreamPending,
      migrationManifest.filter(([id]) => id >= 135),
    );
    assert.deepStrictEqual(u134.localPending, [
      "ClearGuaguaManagerThreadPullRequests",
      "RemoteDelegationIntents",
      "RepairCancelledManagerReceipts",
    ]);

    const u135 = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: manifestRowsThrough(135),
        schemaFacts: validSchemaFacts({
          gateScriptColumn: { exists: true, count: 1, validTypeAndNullable: true },
        }),
      }),
    });
    assert.isNull(u135.failure);
    assert.deepStrictEqual(u135.adopt, []);
    assert.deepStrictEqual(
      u135.upstreamPending,
      migrationManifest.filter(([id]) => id > 135),
    );
    assert.deepStrictEqual(u135.localPending, [
      "ClearGuaguaManagerThreadPullRequests",
      "RemoteDelegationIntents",
      "RepairCancelledManagerReceipts",
    ]);
    assert.isTrue(u135.hasWork);
  });

  it("reports no pending work when the upstream head and all local migrations are applied", () => {
    const plan = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: manifestRowsThrough(BUILD_MIGRATION_HEAD),
        localLedger: {
          exists: true,
          schemaValid: true,
          schemaIssues: [],
          rows: [
            { name: "ClearGuaguaManagerThreadPullRequests", source: "legacy", legacyId: 134 },
            { name: "RemoteDelegationIntents", source: "legacy", legacyId: 135 },
            { name: "RepairCancelledManagerReceipts", source: "native", legacyId: null },
          ],
        },
        schemaFacts: validSchemaFacts({
          gateScriptColumn: { exists: true, count: 1, validTypeAndNullable: true },
        }),
      }),
    });
    assert.isNull(plan.failure);
    assert.isFalse(plan.hasWork);
  });

  it("rejects legacy provenance for the native-only receipt repair", () => {
    const plan = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        localLedger: {
          exists: true,
          schemaValid: true,
          schemaIssues: [],
          rows: [{ name: "RepairCancelledManagerReceipts", source: "legacy", legacyId: null }],
        },
      }),
    });
    assert.include(plan.failure!, "Invalid legacy_id");
  });

  it("rejects dangling L135, L/U mixes, trailing ids after legacy tail, and V2 gaps", () => {
    const cases: Array<{ readonly label: string; readonly history: Array<Z3MigrationRow> }> = [
      {
        label: "dangling L135 without L134",
        history: [...manifestRowsThrough(133), { id: 135, name: "RemoteDelegationIntents" }],
      },
      {
        label: "U134 + L135 mix",
        history: [...manifestRowsThrough(134), { id: 135, name: "RemoteDelegationIntents" }],
      },
      {
        label: "L134 + U135 mix",
        history: [
          ...manifestRowsThrough(133),
          { id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
          { id: 135, name: "ScheduledTaskGateScript" },
        ],
      },
      {
        label: "trailing 136 after legacy tail",
        history: [
          ...manifestRowsThrough(133),
          { id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
          { id: 135, name: "RemoteDelegationIntents" },
          { id: 136, name: "SomeLaterMigration" },
        ],
      },
      {
        label: "V2 gap before legacy tail",
        history: [
          ...manifestRowsThrough(133).filter((row) => row.id !== 100),
          { id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
        ],
      },
    ];

    for (const testCase of cases) {
      const plan = planZ3Migrations({
        upstreamManifest: migrationManifest,
        ...stateWith({ history: testCase.history }),
      });
      assert.isNotNull(plan.failure, `expected failure for ${testCase.label}`);
    }
  });

  it("rejects gate_script column mismatches against upstream 135", () => {
    const missingColumn = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: manifestRowsThrough(135),
        schemaFacts: validSchemaFacts({
          gateScriptColumn: { exists: false, count: 0, validTypeAndNullable: false },
        }),
      }),
    });
    assert.isNotNull(missingColumn.failure);

    const strayColumn = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: manifestRowsThrough(134),
        schemaFacts: validSchemaFacts({
          gateScriptColumn: { exists: true, count: 1, validTypeAndNullable: true },
        }),
      }),
    });
    assert.isNotNull(strayColumn.failure);

    const missingTableWithU135 = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: manifestRowsThrough(135),
        schemaFacts: validSchemaFacts({
          scheduledTasksTableExists: false,
          gateScriptColumn: { exists: false, count: 0, validTypeAndNullable: false },
        }),
      }),
    });
    assert.isNotNull(missingTableWithU135.failure);

    const aheadOfManifest = planZ3Migrations({
      upstreamManifest: migrationManifest,
      ...stateWith({
        history: [...manifestRowsThrough(135), { id: 136, name: "FutureUpstreamMigration" }],
        schemaFacts: validSchemaFacts({
          gateScriptColumn: { exists: true, count: 1, validTypeAndNullable: true },
        }),
      }),
    });
    assert.isNotNull(aheadOfManifest.failure);
  });

  it("never schedules local migrations for bounded toMigrationInclusive and rejects legacy tail", () => {
    const bounded = planZ3Migrations({
      upstreamManifest: migrationManifest,
      toMigrationInclusive: 134,
      ...stateWith({
        history: manifestRowsThrough(133),
      }),
    });
    assert.isNull(bounded.failure);
    assert.deepStrictEqual(bounded.localPending, []);
    assert.deepStrictEqual(bounded.upstreamPending, [[134, "RefreshLinkLabelSearchText"]]);

    const boundedWithLegacyTail = planZ3Migrations({
      upstreamManifest: migrationManifest,
      toMigrationInclusive: 134,
      ...stateWith({
        history: [
          ...manifestRowsThrough(133),
          { id: 134, name: "ClearGuaguaManagerThreadPullRequests" },
        ],
      }),
    });
    assert.isNotNull(boundedWithLegacyTail.failure);
  });
});
