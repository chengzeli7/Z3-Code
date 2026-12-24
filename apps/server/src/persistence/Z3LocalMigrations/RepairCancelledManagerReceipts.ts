import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Older runtime recovery cancelled the parent notice but left the receipt active.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items
    SET payload_json = json_set(
      payload_json,
      '$.managerCompletionReceipt.status', 'cancelled',
      '$.message', CASE
        WHEN json_extract(payload_json, '$.message') LIKE '[进行中]%'
          THEN '[已取消]' || substr(json_extract(payload_json, '$.message'), length('[进行中]') + 1)
        WHEN json_extract(payload_json, '$.message') LIKE '[等待审批或答复]%'
          THEN '[已取消]' || substr(json_extract(payload_json, '$.message'), length('[等待审批或答复]') + 1)
        ELSE json_extract(payload_json, '$.message')
      END
    )
    WHERE type = 'system_notice' AND status = 'cancelled'
      AND CASE WHEN json_valid(payload_json) THEN
        json_extract(payload_json, '$.managerCompletionReceipt.status') IN ('running', 'approval_pending')
      ELSE 0 END
  `;
});
