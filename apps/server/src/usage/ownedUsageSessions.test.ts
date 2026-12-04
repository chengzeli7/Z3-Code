import { assert, describe, it } from "@effect/vitest";
import type { UsageProviderKind } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { matchesOwnedTranscriptPath, readOwnedUsageSessionIds } from "./ownedUsageSessions.ts";

describe("matchesOwnedTranscriptPath", () => {
  it.each<[UsageProviderKind, string, boolean]>([
    ["codex", "2026/08/01/rollout-2026-08-01T10-00-00-owned.jsonl", true],
    ["codex", "2026/08/01/rollout-2026-08-01T10-00-00-owned.jsonl.zst", true],
    ["codex", "archives/owned.jsonl", true],
    ["codex", "2026/08/01/rollout-2026-08-01T10-00-00-foreign-owned.jsonl", false],
    ["codex", "owned/other.jsonl", false],
    ["codex", "2026\\08\\01\\rollout-2026-08-01T10-00-00-owned.jsonl", true],
    ["claude", "project/owned.jsonl", true],
    ["claude", "project/owned/subagents/agent-helper.jsonl", true],
    ["claude", "project\\owned\\subagents\\agent-helper.jsonl", true],
    ["claude", "project/other/subagents/agent-owned.jsonl", false],
    ["claude", "project/timestamp_owned.jsonl", false],
    ["pi", "project/2026-08-01T10-00-00-000Z_owned.jsonl", true],
    ["pi", "project/2026-08-01T10-00-00-000Z_owned-extra.jsonl", false],
    ["grok", "owned/updates.jsonl", true],
    ["grok", "other/updates.jsonl", false],
  ])("matches %s transcript %s as %s", (provider, relativePath, expected) => {
    assert.strictEqual(
      matchesOwnedTranscriptPath(provider, relativePath, new Set(["owned"])),
      expected,
    );
  });

  it("excludes transcripts with an empty ownership set", () => {
    assert.isFalse(matchesOwnedTranscriptPath("claude", "project/owned.jsonl", new Set()));
  });
});

describe("readOwnedUsageSessionIds", () => {
  it.effect("returns no owned sessions when the projections are absent", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.strictEqual((yield* readOwnedUsageSessionIds(sql)).size, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
