import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import RepairCancelledManagerReceipts from "./RepairCancelledManagerReceipts.ts";
import { BUILD_MIGRATION_HEAD, runMigrations } from "../Migrations.ts";

it.effect("repairs only cancelled system notices with active receipts once", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: BUILD_MIGRATION_HEAD });
    const cases = [
      [
        "system_notice",
        "cancelled",
        "running",
        "[进行中] Build [进行中]",
        "[已取消] Build [进行中]",
      ],
      [
        "system_notice",
        "cancelled",
        "approval_pending",
        "[等待审批或答复] Review",
        "[已取消] Review",
      ],
      ["system_notice", "cancelled", "running", "Custom", "Custom"],
      ["system_notice", "running", "running", "[进行中] Active"],
      ["system_notice", "cancelled", "completed", "[已完成] Final"],
      ["system_notice", "cancelled", null, "Ordinary"],
      ["subagent", "cancelled", "running", "Delegate"],
    ] as const;
    const expected = [];
    for (const [index, [type, status, inner, message, repaired]] of cases.entries()) {
      const payload = {
        type,
        status,
        message,
        ...(inner && { managerCompletionReceipt: { key: "task", status: inner } }),
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (${String(index)}, 'manager', ${index}, ${type}, ${status}, 'now', ${JSON.stringify(payload)})
      `;
      expected.push(
        repaired === undefined
          ? payload
          : {
              ...payload,
              message: repaired,
              managerCompletionReceipt: { key: "task", status: "cancelled" },
            },
      );
    }
    yield* runMigrations();
    const read = sql<{ payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_turn_items ORDER BY ordinal
    `;
    const rows = yield* read;
    assert.deepEqual(
      rows.map((row) => JSON.parse(row.payload_json)),
      expected,
    );
    yield* RepairCancelledManagerReceipts;
    const [writes] = yield* sql<{ count: number }>`SELECT changes() AS count`;
    assert.equal(writes?.count, 0);
    assert.deepEqual(yield* read, rows);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
