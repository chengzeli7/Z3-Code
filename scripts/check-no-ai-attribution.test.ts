import { assert, describe, it } from "@effect/vitest";

import { findAiAttributionViolations } from "./check-no-ai-attribution.ts";

describe("findAiAttributionViolations", () => {
  it("allows normal commit messages and product discussion in body", () => {
    const message = [
      "fix(provider): preserve reconnect backoff on Claude adapter timeout",
      "",
      "The adapter previously reset the backoff timer when the stream closed early.",
    ].join("\n");

    assert.deepEqual(findAiAttributionViolations(message), []);
  });

  it("rejects AI Co-authored-by trailers", () => {
    const message = [
      "feat(web): tighten toolbar spacing",
      "",
      "Co-Authored-By: Claude Opus <noreply@anthropic.com>",
    ].join("\n");

    const violations = findAiAttributionViolations(message);
    assert.equal(violations.length, 1);
    assert.equal(violations[0]?.label, "AI co-author trailer");
  });

  it("rejects Generated-with attribution lines", () => {
    const message = ["chore(lint): enforce subpath imports", "", "Generated with Claude Code"].join(
      "\n",
    );

    const violations = findAiAttributionViolations(message);
    assert.equal(violations.length, 1);
    assert.equal(violations[0]?.label, "AI generation marker");
  });
});
