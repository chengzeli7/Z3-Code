import { describe, it, assert } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationV2ProviderFailure,
} from "@t3tools/contracts";
import { quotaBucketKey } from "@t3tools/shared/usageLimits";
import { ModelCooldowns, fallbackReason } from "./ModelCooldowns.ts";

const provider = {
  instanceId: ProviderInstanceId.make("shared"),
  driver: ProviderDriverKind.make("antigravity"),
  models: [],
};
const key = quotaBucketKey(provider, "gemini-test");
const reason = (
  failure: Partial<OrchestrationV2ProviderFailure>,
  exhausted = true,
  scheduled = false,
) =>
  fallbackReason(
    {
      driver: provider.driver,
      threadDisposition: "broken",
      isScheduledRun: scheduled,
      hadProgress: true,
      nowMs: 0,
      failure: {
        class: "provider_error",
        code: null,
        message: "failure",
        retryable: false,
        ...failure,
      },
    },
    exhausted,
  );

describe("automatic model fallback", () => {
  it("admits billing and long limits independently of retryability and respects hard stops", () => {
    assert.equal(reason({ code: "402" }), "billing");
    assert.equal(reason({ class: "usage_limit", code: "QUOTA_EXHAUSTED" }), "quota");
    assert.equal(reason({ code: "503" }, false), null);
    assert.equal(reason({ code: "503" }), "unavailable");
    assert.equal(reason({ code: "402" }, true, true), null);
    for (const code of ["401", "403", "400", "SAFETY", "CANCELLED"])
      assert.isNull(reason({ code }));
  });
  it("keeps short throttles out of cooldown", () => {
    const table = new ModelCooldowns();
    const resetAt = "1970-01-01T00:00:30.000Z";
    table.record(key, reason({ class: "usage_limit", code: "429", resetAt }), resetAt, 0);
    assert.equal(table.snapshot(0).size, 0);
  });
  it("releases an abandoned probe without undoing a later claim or finish", () => {
    const table = new ModelCooldowns();
    table.record(key, "billing", null, 0);
    const first = table.claim(key, 300000);
    if (!first.allowed) return assert.fail("expected probe");
    first.release();
    const second = table.claim(key, 300001);
    if (!second.allowed) return assert.fail("expected immediate probe");
    assert.isTrue(second.probe);
    first.release();
    assert.isFalse(table.claim(key, 300002).allowed);
    second.finish(false, 300003);
    second.release();
    assert.isFalse(table.claim(key, 300004).allowed);
    const last = table.claim(key, 600003);
    if (!last.allowed) return assert.fail("expected probe");
    last.finish(true, 600004);
    last.release();
    assert.deepInclude(table.claim(key, 600005), { allowed: true, probe: false });
  });
  it("isolates pools and instances, grants one probe, and ignores stale successes", () => {
    const table = new ModelCooldowns();
    table.record(key, "quota", "1970-01-01T00:02:00.000Z", 0);
    assert.isFalse(table.claim(quotaBucketKey(provider, "gemini-other"), 1).allowed);
    assert.isTrue(table.claim(quotaBucketKey(provider, "claude-test"), 1).allowed);
    assert.isTrue(
      table.claim(
        quotaBucketKey(
          { ...provider, instanceId: ProviderInstanceId.make("other") },
          "gemini-test",
        ),
        1,
      ).allowed,
    );
    const attempts = Array.from({ length: 32 }, () => table.claim(key, 120000));
    assert.lengthOf(
      attempts.filter((a) => a.allowed),
      1,
    );
    const first = attempts[0]!;
    assert.isTrue(first.allowed);
    if (!first.allowed) return;
    table.record(key, "billing", null, 120001);
    first.finish(true, 120002);
    assert.isFalse(table.claim(key, 120003).allowed);
    const next = table.claim(key, 420001);
    if (!next.allowed) return assert.fail("expected probe");
    next.finish(false, 420002);
    assert.isFalse(table.claim(key, 420003).allowed);
    const last = table.claim(key, 720002);
    if (!last.allowed) return assert.fail("expected another probe");
    last.finish(true, 720003);
    assert.isTrue(table.claim(key, 720004).allowed && table.claim(key, 720004).allowed);
  });
});
