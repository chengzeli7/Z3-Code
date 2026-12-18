import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Adds lightweight persistence tables for cross-machine delegation intents (outbound side)
 * and idempotent launch operation-key receipts (receiver side). Neither table stores
 * plaintext credentials or raw task bodies.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS remote_delegation_intents (
      intent_id TEXT PRIMARY KEY,
      parent_thread_id TEXT NOT NULL,
      parent_run_id TEXT NOT NULL,
      parent_node_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      link_identity TEXT,
      target_project_id TEXT NOT NULL,
      operation_key TEXT NOT NULL,
      client_request_id TEXT NOT NULL,
      request_namespace TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      model TEXT NOT NULL,
      title TEXT,
      task_ref TEXT NOT NULL,
      completion_wake TEXT NOT NULL,
      dispatch_state TEXT NOT NULL DEFAULT 'unsent',
      status TEXT NOT NULL,
      remote_thread_id TEXT,
      remote_run_id TEXT,
      task_id TEXT,
      last_error_code TEXT,
      last_error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_delegation_intents_op_key
      ON remote_delegation_intents (environment_id, request_namespace, operation_key)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_remote_delegation_intents_parent_client_key
      ON remote_delegation_intents (parent_thread_id, environment_id, client_request_id, status)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_remote_delegation_intents_status
      ON remote_delegation_intents (status, expires_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS remote_launch_operation_keys (
      owner_namespace TEXT NOT NULL,
      operation_key TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      project_id TEXT NOT NULL,
      model_selection_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_namespace, operation_key)
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_remote_launch_operation_keys_thread
      ON remote_launch_operation_keys (thread_id)
  `;
});
