import {
  isGuaguaControlProject,
  isGuaguaManagerThread,
  type GuaguaManagerIdentity,
} from "@t3tools/shared/guaguaManagerThread";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveGuaguaManagerIdentity } from "../../orchestration-v2/guaguaManagerRole.ts";

interface StoredThreadPayload {
  readonly id?: string;
  readonly projectId?: string | null;
  readonly title?: string | null;
  readonly pinnedAt?: string | null;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
  readonly delegatedFrom?: unknown;
  readonly lineage?: { readonly relationshipToParent?: string | null } | null;
  readonly pullRequests?: ReadonlyArray<unknown> | null;
  readonly linkedPullRequest?: unknown;
  readonly branchPullRequest?: unknown;
  readonly [key: string]: unknown;
}

function parseStoredPayload(payloadJson: string): StoredThreadPayload | null {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    return parsed !== null && typeof parsed === "object" ? (parsed as StoredThreadPayload) : null;
  } catch {
    return null;
  }
}

function stripPullRequestBindings(
  payload: StoredThreadPayload,
  threadId: string,
  project: {
    readonly id: string;
    readonly title: string;
    readonly workspaceRoot: string;
  },
  managerIdentity: GuaguaManagerIdentity | null,
): string | undefined {
  if (
    !isGuaguaManagerThread({
      project,
      thread: {
        ...payload,
        id: payload.id ?? threadId,
        projectId: payload.projectId ?? project.id,
      },
      managerIdentity,
    })
  ) {
    return undefined;
  }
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
      .map((row) => [
        row.project_id,
        { id: row.project_id, title: row.title, workspaceRoot: row.workspace_root },
      ]),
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
        AND json_valid(payload_json)
    `;

    const parsedRows = new Map<string, StoredThreadPayload>();
    for (const row of threadRows) {
      const payload = parseStoredPayload(row.payload_json);
      if (payload !== null) {
        parsedRows.set(row.thread_id, payload);
      }
    }

    // Prefer authoritative `<workspaceRoot>/state/main_thread.json` identity when available so
    // renamed manager threads are cleaned and ordinary pinned threads mentioning Guagua are spared.
    const managerIdentity = yield* resolveGuaguaManagerIdentity({
      project,
      findThread: (candidateId) => {
        const candidate = parsedRows.get(candidateId);
        return Effect.succeed(
          candidate === undefined
            ? null
            : {
                ...candidate,
                id: candidate.id ?? candidateId,
                projectId: candidate.projectId ?? projectId,
              },
        );
      },
    });

    for (const [threadId, payload] of parsedRows) {
      const updatedPayload = stripPullRequestBindings(payload, threadId, project, managerIdentity);
      if (updatedPayload === undefined) continue;
      cleanedThreadIds.push(threadId);
      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = ${updatedPayload}
        WHERE thread_id = ${threadId}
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
