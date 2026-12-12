import { ModelSelection, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export interface RemoteLaunchReceipt {
  readonly ownerNamespace: string;
  readonly operationKey: string;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export class RemoteLaunchReceiptStore extends Context.Service<
  RemoteLaunchReceiptStore,
  {
    readonly record: (input: {
      readonly ownerNamespace: string;
      readonly operationKey: string;
      readonly threadId: ThreadId;
      readonly runId: RunId | null;
      readonly projectId: ProjectId;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<void>;
    readonly lookup: (input: {
      readonly ownerNamespace: string;
      readonly operationKey: string;
    }) => Effect.Effect<RemoteLaunchReceipt | null>;
    /** Serializes in-flight launch and lookup for the same `(ownerNamespace, operationKey)`. */
    readonly withOperationLock: <A, E, R>(
      ownerNamespace: string,
      operationKey: string,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
  }
>()("t3/peer/RemoteLaunchReceiptStore") {}

const decodeModelSelection = Schema.decodeUnknownEffect(Schema.fromJsonString(ModelSelection));
const encodeModelSelection = Schema.encodeUnknownEffect(Schema.fromJsonString(ModelSelection));

interface ReceiptRow {
  readonly owner_namespace: string;
  readonly operation_key: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly project_id: string;
  readonly model_selection_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const operationLocks = yield* KeyedLock.make<string>();

  const withOperationLock: RemoteLaunchReceiptStore["Service"]["withOperationLock"] = (
    ownerNamespace,
    operationKey,
    effect,
  ) => operationLocks.withLock(`${ownerNamespace}\0${operationKey}`, effect);

  const record: RemoteLaunchReceiptStore["Service"]["record"] = Effect.fn(
    "RemoteLaunchReceiptStore.record",
  )(function* (input) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const modelSelectionJson = yield* encodeModelSelection(input.modelSelection).pipe(
      Effect.catchCause(() => Effect.succeed(null)),
    );
    if (modelSelectionJson === null) return;
    yield* sql`
      INSERT INTO remote_launch_operation_keys (
        owner_namespace,
        operation_key,
        thread_id,
        run_id,
        project_id,
        model_selection_json,
        created_at,
        updated_at
      )
      VALUES (
        ${input.ownerNamespace},
        ${input.operationKey},
        ${input.threadId},
        ${input.runId},
        ${input.projectId},
        ${modelSelectionJson},
        ${now},
        ${now}
      )
      ON CONFLICT (owner_namespace, operation_key) DO UPDATE SET
        thread_id = excluded.thread_id,
        run_id = COALESCE(remote_launch_operation_keys.run_id, excluded.run_id),
        project_id = excluded.project_id,
        model_selection_json = excluded.model_selection_json,
        updated_at = excluded.updated_at
    `.pipe(Effect.ignoreCause({ log: true }));
  });

  const lookup: RemoteLaunchReceiptStore["Service"]["lookup"] = Effect.fn(
    "RemoteLaunchReceiptStore.lookup",
  )(function* (input) {
    const rows = yield* sql<ReceiptRow>`
      SELECT
        owner_namespace,
        operation_key,
        thread_id,
        run_id,
        project_id,
        model_selection_json,
        created_at,
        updated_at
      FROM remote_launch_operation_keys
      WHERE owner_namespace = ${input.ownerNamespace}
        AND operation_key = ${input.operationKey}
      LIMIT 1
    `.pipe(Effect.catchCause(() => Effect.succeed([] as ReadonlyArray<ReceiptRow>)));
    const row = rows[0];
    if (row === undefined) return null;
    const modelSelection = yield* decodeModelSelection(row.model_selection_json).pipe(
      Effect.option,
    );
    if (Option.isNone(modelSelection)) return null;
    return {
      ownerNamespace: row.owner_namespace,
      operationKey: row.operation_key,
      threadId: ThreadId.make(row.thread_id),
      runId: row.run_id === null ? null : RunId.make(row.run_id),
      projectId: ProjectId.make(row.project_id),
      modelSelection: modelSelection.value,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });

  return RemoteLaunchReceiptStore.of({ record, lookup, withOperationLock });
});

export const layer = Layer.effect(RemoteLaunchReceiptStore, make);
