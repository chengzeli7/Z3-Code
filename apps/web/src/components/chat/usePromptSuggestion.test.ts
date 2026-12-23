import { RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { isCurrentSuggestion } from "./usePromptSuggestion";

const runId = RunId.make("current");
const thread = {
  latestUserMessageAt: "2026-01-01T00:00:00.000Z",
  latestRun: {
    runId,
    status: "completed" as const,
    requestedAt: null,
    startedAt: null,
    completedAt: "2026-01-01T00:01:00.000Z",
    assistantMessageId: null,
  },
};

it("rejects late results even if the latest run produced no suggestion", () => {
  expect(isCurrentSuggestion(RunId.make("old"), thread, [])).toBe(false);
  expect(isCurrentSuggestion(runId, thread, [])).toBe(true);
});

it("hides a stale shell suggestion when the message or projection advances first", () => {
  expect(
    isCurrentSuggestion(runId, { ...thread, latestUserMessageAt: "2026-01-01T00:02:00.000Z" }, []),
  ).toBe(false);
  expect(isCurrentSuggestion(runId, thread, [{ id: RunId.make("next"), status: "running" }])).toBe(
    false,
  );
});

it.each(["cancelled", "rolled_back", "failed"] as const)(
  "does not restore a suggestion after %s",
  (status) => {
    expect(
      isCurrentSuggestion(runId, { ...thread, latestRun: { ...thread.latestRun, status } }, []),
    ).toBe(false);
  },
);
