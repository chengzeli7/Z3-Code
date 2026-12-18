import {
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export type RemoteDelegationIntentStatus =
  | "pending"
  | "recovered"
  | "recorded"
  | "rejected"
  | "not_launched"
  | "stopping"
  | "stopped"
  | "unknown";

export type RemoteDelegationDispatchState = "unsent" | "sent";

export interface RemoteDelegationIntent {
  readonly intentId: string;
  readonly parentThreadId: ThreadId;
  readonly parentRunId: RunId;
  readonly parentNodeId: NodeId;
  readonly environmentId: EnvironmentId;
  /** Non-secret pairing identity at launch time so re-pairing under a new session is detected. */
  readonly linkIdentity: string | null;
  readonly targetProjectId: ProjectId;
  readonly operationKey: string;
  readonly clientRequestId: string;
  readonly requestNamespace: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly model: string;
  readonly title: string | null;
  /** Controlled digest reference (never raw prompt body or plaintext credentials). */
  readonly taskRef: string;
  readonly completionWake: "always" | "settled_only";
  /** `'unsent'` until right before outbound wire send; `'sent'` once dispatch may have left the machine. */
  readonly dispatchState: RemoteDelegationDispatchState;
  readonly status: RemoteDelegationIntentStatus;
  readonly remoteThreadId: ThreadId | null;
  readonly remoteRunId: RunId | null;
  readonly taskId: NodeId | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
}

export class RemoteDelegationIntentStoreError extends Schema.TaggedError<RemoteDelegationIntentStoreError>()(
  "RemoteDelegationIntentStoreError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {}

export class RemoteDelegationIntentStore extends Context.Service<
  RemoteDelegationIntentStore,
  {
    readonly createPending: (input: {
      readonly intentId: string;
      readonly parentThreadId: ThreadId;
      readonly parentRunId: RunId;
      readonly parentNodeId: NodeId;
      readonly environmentId: EnvironmentId;
      readonly linkIdentity: string | null;
      readonly targetProjectId: ProjectId;
      readonly operationKey: string;
      readonly clientRequestId: string;
      readonly requestNamespace: string;
      readonly providerInstanceId: ProviderInstanceId;
      readonly model: string;
      readonly title: string | null;
      readonly taskRef: string;
      readonly completionWake: "always" | "settled_only";
      readonly expiresAt: string;
    }) => Effect.Effect<RemoteDelegationIntent, RemoteDelegationIntentStoreError>;
    readonly findById: (
      intentId: string,
    ) => Effect.Effect<RemoteDelegationIntent | null, RemoteDelegationIntentStoreError>;
    readonly findByOperationKey: (input: {
      readonly environmentId: EnvironmentId;
      readonly requestNamespace: string;
      readonly operationKey: string;
    }) => Effect.Effect<RemoteDelegationIntent | null, RemoteDelegationIntentStoreError>;
    /**
     * Finds any intent for `(parentThreadId, environmentId, clientRequestId)` that is either still
     * unresolved (`pending`/`stopping`/`unknown`) or was adopted by background recovery (`recovered`)
     * and not yet claimed by a caller retry.
     */
    readonly findUnresolvedOrRecoveredByClientKey: (input: {
      readonly parentThreadId: ThreadId;
      readonly environmentId: EnvironmentId;
      readonly clientRequestId: string;
    }) => Effect.Effect<RemoteDelegationIntent | null, RemoteDelegationIntentStoreError>;
    readonly listUnresolved: (input?: {
      readonly parentThreadId?: ThreadId | undefined;
    }) => Effect.Effect<ReadonlyArray<RemoteDelegationIntent>, RemoteDelegationIntentStoreError>;
    readonly listRecoverable: () => Effect.Effect<
      ReadonlyArray<RemoteDelegationIntent>,
      RemoteDelegationIntentStoreError
    >;
    readonly updateStatus: (input: {
      readonly intentId: string;
      readonly status: RemoteDelegationIntentStatus;
      /** Optional guard: only applies the update when the current stored status matches. */
      readonly expectedStatuses?: ReadonlyArray<RemoteDelegationIntentStatus> | undefined;
      /** Optional dispatch state update (`'unsent'` vs `'sent'`). */
      readonly dispatchState?: RemoteDelegationDispatchState | undefined;
      /** Optional namespace transfer when a new provider session claims a recovered intent. */
      readonly requestNamespace?: string | undefined;
      readonly remoteThreadId?: ThreadId | null | undefined;
      readonly remoteRunId?: RunId | null | undefined;
      readonly taskId?: NodeId | null | undefined;
      readonly lastErrorCode?: string | null | undefined;
      readonly lastErrorMessage?: string | null | undefined;
    }) => Effect.Effect<boolean, RemoteDelegationIntentStoreError>;
  }
>()("t3/peer/RemoteDelegationIntentStore") {}

interface IntentRow {
  readonly intent_id: string;
  readonly parent_thread_id: string;
  readonly parent_run_id: string;
  readonly parent_node_id: string;
  readonly environment_id: string;
  readonly link_identity: string | null;
  readonly target_project_id: string;
  readonly operation_key: string;
  readonly client_request_id: string;
  readonly request_namespace: string;
  readonly provider_instance_id: string;
  readonly model: string;
  readonly title: string | null;
  readonly task_ref: string;
  readonly completion_wake: string;
  readonly dispatch_state: string;
  readonly status: string;
  readonly remote_thread_id: string | null;
  readonly remote_run_id: string | null;
  readonly task_id: string | null;
  readonly last_error_code: string | null;
  readonly last_error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly expires_at: string;
}

const VALID_STATUSES = new Set<RemoteDelegationIntentStatus>([
  "pending",
  "recovered",
  "recorded",
  "rejected",
  "not_launched",
  "stopping",
  "stopped",
  "unknown",
]);

function rowToIntent(row: IntentRow): RemoteDelegationIntent {
  const status: RemoteDelegationIntentStatus = VALID_STATUSES.has(
    row.status as RemoteDelegationIntentStatus,
  )
    ? (row.status as RemoteDelegationIntentStatus)
    : "unknown";
  return {
    intentId: row.intent_id,
    parentThreadId: ThreadId.make(row.parent_thread_id),
    parentRunId: RunId.make(row.parent_run_id),
    parentNodeId: NodeId.make(row.parent_node_id),
    environmentId: EnvironmentId.make(row.environment_id),
    linkIdentity: row.link_identity,
    targetProjectId: ProjectId.make(row.target_project_id),
    operationKey: row.operation_key,
    clientRequestId: row.client_request_id,
    requestNamespace: row.request_namespace,
    providerInstanceId: ProviderInstanceId.make(row.provider_instance_id),
    model: row.model,
    title: row.title,
    taskRef: row.task_ref,
    completionWake: row.completion_wake === "settled_only" ? "settled_only" : "always",
    dispatchState: row.dispatch_state === "sent" ? "sent" : "unsent",
    status,
    remoteThreadId: row.remote_thread_id === null ? null : ThreadId.make(row.remote_thread_id),
    remoteRunId: row.remote_run_id === null ? null : RunId.make(row.remote_run_id),
    taskId: row.task_id === null ? null : NodeId.make(row.task_id),
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const mapError =
    (operation: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((cause) => new RemoteDelegationIntentStoreError({ operation, cause })),
      );

  const findById: RemoteDelegationIntentStore["Service"]["findById"] = Effect.fn(
    "RemoteDelegationIntentStore.findById",
  )(function* (intentId) {
    const rows = yield* sql<IntentRow>`
      SELECT *
      FROM remote_delegation_intents
      WHERE intent_id = ${intentId}
      LIMIT 1
    `.pipe(mapError("findById"));
    return rows[0] === undefined ? null : rowToIntent(rows[0]);
  });

  const findByOperationKey: RemoteDelegationIntentStore["Service"]["findByOperationKey"] =
    Effect.fn("RemoteDelegationIntentStore.findByOperationKey")(function* (input) {
      const rows = yield* sql<IntentRow>`
        SELECT *
        FROM remote_delegation_intents
        WHERE environment_id = ${input.environmentId}
          AND request_namespace = ${input.requestNamespace}
          AND operation_key = ${input.operationKey}
        LIMIT 1
      `.pipe(mapError("findByOperationKey"));
      return rows[0] === undefined ? null : rowToIntent(rows[0]);
    });

  const createPending: RemoteDelegationIntentStore["Service"]["createPending"] = Effect.fn(
    "RemoteDelegationIntentStore.createPending",
  )(function* (input) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO remote_delegation_intents (
        intent_id,
        parent_thread_id,
        parent_run_id,
        parent_node_id,
        environment_id,
        link_identity,
        target_project_id,
        operation_key,
        client_request_id,
        request_namespace,
        provider_instance_id,
        model,
        title,
        task_ref,
        completion_wake,
        dispatch_state,
        status,
        remote_thread_id,
        remote_run_id,
        task_id,
        last_error_code,
        last_error_message,
        created_at,
        updated_at,
        expires_at
      )
      VALUES (
        ${input.intentId},
        ${input.parentThreadId},
        ${input.parentRunId},
        ${input.parentNodeId},
        ${input.environmentId},
        ${input.linkIdentity},
        ${input.targetProjectId},
        ${input.operationKey},
        ${input.clientRequestId},
        ${input.requestNamespace},
        ${input.providerInstanceId},
        ${input.model},
        ${input.title},
        ${input.taskRef},
        ${input.completionWake},
        'unsent',
        'pending',
        NULL,
        NULL,
        NULL,
        NULL,
        NULL,
        ${now},
        ${now},
        ${input.expiresAt}
      )
      ON CONFLICT (environment_id, request_namespace, operation_key) DO UPDATE SET
        parent_thread_id = excluded.parent_thread_id,
        parent_run_id = excluded.parent_run_id,
        parent_node_id = excluded.parent_node_id,
        link_identity = excluded.link_identity,
        target_project_id = excluded.target_project_id,
        provider_instance_id = excluded.provider_instance_id,
        model = excluded.model,
        title = excluded.title,
        task_ref = excluded.task_ref,
        completion_wake = excluded.completion_wake,
        dispatch_state = 'unsent',
        status = 'pending',
        remote_thread_id = NULL,
        remote_run_id = NULL,
        task_id = NULL,
        last_error_code = NULL,
        last_error_message = NULL,
        updated_at = excluded.updated_at,
        expires_at = excluded.expires_at
      WHERE remote_delegation_intents.status IN ('rejected', 'not_launched', 'stopped')
    `.pipe(mapError("createPending"));
    const stored = yield* findByOperationKey({
      environmentId: input.environmentId,
      requestNamespace: input.requestNamespace,
      operationKey: input.operationKey,
    });
    if (stored === null) {
      return yield* new RemoteDelegationIntentStoreError({
        operation: "createPending",
        cause: new Error(`Failed to persist remote delegation intent ${input.intentId}`),
      });
    }
    return stored;
  });

  const findUnresolvedOrRecoveredByClientKey: RemoteDelegationIntentStore["Service"]["findUnresolvedOrRecoveredByClientKey"] =
    Effect.fn("RemoteDelegationIntentStore.findUnresolvedOrRecoveredByClientKey")(
      function* (input) {
        const rows = yield* sql<IntentRow>`
        SELECT *
        FROM remote_delegation_intents
        WHERE parent_thread_id = ${input.parentThreadId}
          AND environment_id = ${input.environmentId}
          AND client_request_id = ${input.clientRequestId}
          AND status IN ('pending', 'stopping', 'unknown', 'recovered')
        ORDER BY created_at DESC
        LIMIT 1
      `.pipe(mapError("findUnresolvedOrRecoveredByClientKey"));
        return rows[0] === undefined ? null : rowToIntent(rows[0]);
      },
    );

  const listUnresolved: RemoteDelegationIntentStore["Service"]["listUnresolved"] = Effect.fn(
    "RemoteDelegationIntentStore.listUnresolved",
  )(function* (input) {
    const rows = yield* (
      input?.parentThreadId === undefined
        ? sql<IntentRow>`
          SELECT *
          FROM remote_delegation_intents
          WHERE status IN ('pending', 'stopping', 'unknown')
          ORDER BY created_at ASC
        `
        : sql<IntentRow>`
          SELECT *
          FROM remote_delegation_intents
          WHERE parent_thread_id = ${input.parentThreadId}
            AND status IN ('pending', 'stopping', 'unknown')
          ORDER BY created_at ASC
        `
    ).pipe(mapError("listUnresolved"));
    return rows.map(rowToIntent);
  });

  const listRecoverable: RemoteDelegationIntentStore["Service"]["listRecoverable"] = Effect.fn(
    "RemoteDelegationIntentStore.listRecoverable",
  )(function* () {
    const rows = yield* sql<IntentRow>`
      SELECT *
      FROM remote_delegation_intents
      WHERE status IN ('pending', 'stopping')
      ORDER BY created_at ASC
    `.pipe(mapError("listRecoverable"));
    return rows.map(rowToIntent);
  });

  const updateStatus: RemoteDelegationIntentStore["Service"]["updateStatus"] = Effect.fn(
    "RemoteDelegationIntentStore.updateStatus",
  )(function* (input) {
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<IntentRow>`
            SELECT *
            FROM remote_delegation_intents
            WHERE intent_id = ${input.intentId}
            LIMIT 1
          `;
          if (rows[0] === undefined) return false;
          const existing = rowToIntent(rows[0]);
          if (
            input.expectedStatuses !== undefined &&
            !input.expectedStatuses.includes(existing.status)
          ) {
            return false;
          }
          const requestNamespace =
            input.requestNamespace === undefined
              ? existing.requestNamespace
              : input.requestNamespace;
          const dispatchState =
            input.dispatchState === undefined ? existing.dispatchState : input.dispatchState;
          if (requestNamespace !== existing.requestNamespace) {
            // Clear any obsolete terminal sibling row in the target session so namespace migration is atomic.
            yield* sql`
              DELETE FROM remote_delegation_intents
              WHERE environment_id = ${existing.environmentId}
                AND request_namespace = ${requestNamespace}
                AND operation_key = ${existing.operationKey}
                AND intent_id != ${input.intentId}
                AND status IN ('rejected', 'not_launched', 'stopped')
            `;
          }
          const remoteThreadId =
            input.remoteThreadId === undefined ? existing.remoteThreadId : input.remoteThreadId;
          const remoteRunId =
            input.remoteRunId === undefined ? existing.remoteRunId : input.remoteRunId;
          const taskId = input.taskId === undefined ? existing.taskId : input.taskId;
          const lastErrorCode =
            input.lastErrorCode === undefined ? existing.lastErrorCode : input.lastErrorCode;
          const lastErrorMessage =
            input.lastErrorMessage === undefined
              ? existing.lastErrorMessage
              : input.lastErrorMessage;
          const updatedRows = yield* input.expectedStatuses === undefined
            ? sql<{ readonly intent_id: string }>`
                UPDATE remote_delegation_intents
                SET status = ${input.status},
                    dispatch_state = ${dispatchState},
                    request_namespace = ${requestNamespace},
                    remote_thread_id = ${remoteThreadId},
                    remote_run_id = ${remoteRunId},
                    task_id = ${taskId},
                    last_error_code = ${lastErrorCode},
                    last_error_message = ${lastErrorMessage},
                    updated_at = ${now}
                WHERE intent_id = ${input.intentId}
                RETURNING intent_id
              `
            : sql<{ readonly intent_id: string }>`
                UPDATE remote_delegation_intents
                SET status = ${input.status},
                    dispatch_state = ${dispatchState},
                    request_namespace = ${requestNamespace},
                    remote_thread_id = ${remoteThreadId},
                    remote_run_id = ${remoteRunId},
                    task_id = ${taskId},
                    last_error_code = ${lastErrorCode},
                    last_error_message = ${lastErrorMessage},
                    updated_at = ${now}
                WHERE intent_id = ${input.intentId}
                  AND status IN ${sql.in(input.expectedStatuses)}
                RETURNING intent_id
              `;
          return updatedRows.length > 0;
        }),
      )
      .pipe(mapError("updateStatus"));
  });

  return RemoteDelegationIntentStore.of({
    createPending,
    findById,
    findByOperationKey,
    findUnresolvedOrRecoveredByClientKey,
    listUnresolved,
    listRecoverable,
    updateStatus,
  });
});

export const layer = Layer.effect(RemoteDelegationIntentStore, make);
