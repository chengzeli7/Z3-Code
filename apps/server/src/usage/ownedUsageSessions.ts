import type { UsageProviderKind } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

const usageProviders = new Map<string, UsageProviderKind>([
  ["codex", "codex"],
  ["claudeAgent", "claude"],
  ["claude", "claude"],
  ["grok", "grok"],
  ["pi", "pi"],
]);

export const readOwnedUsageSessionIds = Effect.fn("UsageService.readOwnedUsageSessionIds")(
  function* (
    sql: SqlClient.SqlClient,
  ): Effect.fn.Return<ReadonlyMap<UsageProviderKind, ReadonlySet<string>>> {
    // Imported CLI sessions keep the import: thread ID even after they are resumed in the app.
    // Current run attempts store the provider instance, so their driver comes from the provider thread.
    const rows = yield* sql<{ readonly driver: string | null; readonly native_id: string }>`
      SELECT DISTINCT driver, native_id FROM (
        SELECT
          driver,
          COALESCE(
            json_extract(payload_json, '$.nativeThreadRef.nativeId'),
            json_extract(payload_json, '$.nativeThreadId')
          ) AS native_id
        FROM orchestration_v2_projection_provider_threads
        WHERE thread_id IS NULL OR thread_id NOT GLOB 'import:*'
        UNION ALL
        SELECT
          COALESCE(
            provider_thread.driver,
            json_extract(attempt.payload_json, '$.driver'),
            json_extract(attempt.payload_json, '$.provider')
          ) AS driver,
          json_extract(attempt.payload_json, '$.nativeThreadId') AS native_id
        FROM orchestration_v2_projection_run_attempts AS attempt
        LEFT JOIN orchestration_v2_projection_provider_threads AS provider_thread
          ON provider_thread.provider_thread_id = attempt.provider_thread_id
        WHERE attempt.thread_id NOT GLOB 'import:*'
      )
      WHERE typeof(native_id) = 'text' AND native_id <> '' AND native_id NOT LIKE 'pending:%'
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.catchCause(() => Effect.succeed([])),
    );

    const sessions = new Map<UsageProviderKind, Set<string>>();
    for (const { driver, native_id } of rows) {
      const provider = driver === null ? undefined : usageProviders.get(driver);
      if (provider === undefined) continue;
      const ids = sessions.get(provider);
      if (ids === undefined) sessions.set(provider, new Set([native_id]));
      else ids.add(native_id);
    }
    return sessions;
  },
);

export function matchesOwnedTranscriptPath(
  provider: UsageProviderKind,
  relativePath: string,
  ownedSessionIds: ReadonlySet<string>,
): boolean {
  const segments = relativePath.replaceAll("\\", "/").split("/");
  const name = segments.pop() ?? "";
  const base = name.replace(/\.jsonl(?:\.zst)?$/, "");
  if (ownedSessionIds.has(base)) return true;
  if (provider === "codex") {
    const rolloutId = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)$/.exec(base)?.[1];
    return rolloutId !== undefined && ownedSessionIds.has(rolloutId);
  }
  if (segments.some((segment) => ownedSessionIds.has(segment))) return true;
  if (provider === "claude") return false;
  const separator = base.lastIndexOf("_");
  return separator !== -1 && ownedSessionIds.has(base.slice(separator + 1));
}
