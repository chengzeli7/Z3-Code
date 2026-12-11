import { isGuaguaControlProject, isGuaguaManagerThread } from "@t3tools/shared/guaguaManagerThread";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

interface StoredThreadPayload {
  readonly id?: string;
  readonly title?: string | null;
  readonly pinnedAt?: string | null;
  readonly lineage?: { readonly relationshipToParent?: string | null } | null;
  readonly pullRequests?: ReadonlyArray<unknown> | null;
  readonly linkedPullRequest?: unknown;
  readonly branchPullRequest?: unknown;
  readonly [key: string]: unknown;
}

function stripPullRequestBindings(
  payloadJson: string,
  project: {
    readonly title: string;
    readonly workspaceRoot: string;
  },
): string | undefined {
  const payload = JSON.parse(payloadJson) as StoredThreadPayload;
  if (!isGuaguaManagerThread({ project, thread: payload })) return undefined;
  const hasPullRequests = Array.isArray(payload.pullRequests) && payload.pullRequests.length > 0;
  const hasLinked = payload.linkedPullRequest != null;
  const hasBranch = payload.branchPullRequest != null;
  if (!hasPullRequests && !hasLinked && !hasBranch) return undefined;
  const next: Record<string, unknown> = {
    ...payload,
    pullRequests: [],
    linkedPullRequest: null,
    branchPullRequest: null,
  };
  return JSON.stringify(next);
}

// Clears any historical single-PR bindings stored on pinned Guagua manager threads in Z3 Dot /
// Ze Dot control projects, including residual legacy projection tables and thread snapshot rows.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const projectRows = yield* sql<{
    readonly project_id: string;
    readonly title: string;
    readonly workspace_root: string;
  }>`
    SELECT project_id, title, workspace_root
    FROM projection_projects
    WHERE deleted_at IS NULL
  `;

  const guaguaProjects = new Map(
    projectRows
      .filter((row) =>
        isGuaguaControlProject({ title: row.title, workspaceRoot: row.workspace_root }),
      )
      .map((row) => [row.project_id, { title: row.title, workspaceRoot: row.workspace_root }]),
  );

  if (guaguaProjects.size === 0) return;

  const cleanedThreadIds: Array<string> = [];
  for (const [projectId, project] of guaguaProjects) {
    const threadRows = yield* sql<{
      readonly thread_id: string;
      readonly payload_json: string;
    }>`
      SELECT thread_id, payload_json
      FROM orchestration_v2_projection_threads
      WHERE project_id = ${projectId}
        AND deleted_at IS NULL
        AND (title LIKE '%呱呱%' OR title LIKE '%总管%')
        AND json_valid(payload_json)
    `;

    for (const row of threadRows) {
      const updatedPayload = stripPullRequestBindings(row.payload_json, project);
      if (updatedPayload === undefined) continue;
      cleanedThreadIds.push(row.thread_id);
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = ${updatedPayload}
        WHERE thread_id = ${row.thread_id}
      `;
    }
  }

  for (const threadId of cleanedThreadIds) {
    // Also clean legacy V1 projection tables when present.
    yield* sql`
      DELETE FROM projection_thread_pull_requests
      WHERE thread_id = ${threadId}
    `.pipe(Effect.catch(() => Effect.void));
    yield* sql`
      UPDATE projection_threads
      SET linked_pull_request_json = NULL,
          branch_pull_request_json = NULL
      WHERE thread_id = ${threadId}
    `.pipe(Effect.catch(() => Effect.void));
  }
});
