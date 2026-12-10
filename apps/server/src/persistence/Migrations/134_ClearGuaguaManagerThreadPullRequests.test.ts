import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));
const now = "2026-12-10T04:09:11.147Z";

layer("134_ClearGuaguaManagerThreadPullRequests", (it) => {
  it.effect(
    "clears residual pull requests on pinned Guagua manager threads while keeping normal repo threads intact",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 133 });

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at
          ) VALUES
            ('proj-z3-dot', 'Z3 Dot', '/Users/test/.z3-code-dot', '[]', ${now}, ${now}),
            ('proj-repo', 'emochi-android', '/Users/test/emochi-android', '[]', ${now}, ${now})
        `;

        const residualPr = {
          host: "github.com",
          repository: "flowgpt/emochi-android",
          number: 2015,
          url: "https://github.com/FlowGPT/emochi-android/pull/2015",
          source: "agent",
          linkedAt: now,
          snapshot: null,
          stack: null,
        };

        const guaguaPayload = {
          id: "mcp:launch:guagua-main",
          projectId: "proj-z3-dot",
          title: "呱呱",
          pinnedAt: "2026-12-07T08:09:23.953Z",
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: "mcp:launch:guagua-main",
          },
          pullRequests: [residualPr],
          linkedPullRequest: {
            projectId: "proj-repo",
            repository: "flowgpt/emochi-android",
            number: 2015,
            url: residualPr.url,
          },
          branchPullRequest: {
            projectId: "proj-repo",
            repository: "flowgpt/emochi-android",
            number: 2015,
            url: residualPr.url,
          },
        };

        const normalPayload = {
          id: "thread-normal",
          projectId: "proj-repo",
          title: "Fix chat backport",
          pinnedAt: "2026-12-07T08:09:23.953Z",
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: "thread-normal",
          },
          pullRequests: [residualPr],
          linkedPullRequest: null,
          branchPullRequest: null,
        };

        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json
          ) VALUES
            ('mcp:launch:guagua-main', 'proj-z3-dot', '呱呱', 'antigravity', 'full-access', 'default', ${now}, ${now}, ${JSON.stringify(guaguaPayload)}),
            ('thread-normal', 'proj-repo', 'Fix chat backport', 'codex', 'full-access', 'default', ${now}, ${now}, ${JSON.stringify(normalPayload)})
        `;

        yield* runMigrations({ toMigrationInclusive: 134 });

        const [guaguaRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads
          WHERE thread_id = 'mcp:launch:guagua-main'
        `;
        const [normalRow] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_threads
          WHERE thread_id = 'thread-normal'
        `;

        const cleanedGuagua = JSON.parse(guaguaRow!.payload_json) as {
          pullRequests: unknown[];
          linkedPullRequest: unknown;
          branchPullRequest: unknown;
        };
        const untouchedNormal = JSON.parse(normalRow!.payload_json) as {
          pullRequests: unknown[];
        };

        assert.deepStrictEqual(cleanedGuagua.pullRequests, []);
        assert.strictEqual(cleanedGuagua.linkedPullRequest, null);
        assert.strictEqual(cleanedGuagua.branchPullRequest, null);
        assert.strictEqual(untouchedNormal.pullRequests.length, 1);

        // Idempotent re-run succeeds with no changes.
        assert.deepStrictEqual(yield* runMigrations(), []);
      }),
  );
});
