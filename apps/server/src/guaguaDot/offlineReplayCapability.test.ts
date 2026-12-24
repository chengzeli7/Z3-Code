import { expect, it } from "vite-plus/test";
import { runOfflineReplayCapability } from "./offlineReplayCapability.ts";
import { parseWork } from "./workDelegation.ts";
import { lookup } from "./readOnly.ts";

const selector = {
  capability: "offline_replay_fixture_v1",
  projectScope: "emochi-android",
  dataset: "synthetic_triage_v1",
};

it("executes fixed synthetic replay and returns only aggregate proposals, not events or actions", () => {
  const result = runOfflineReplayCapability(JSON.stringify(selector));
  expect(result).toEqual({
    status: "completed",
    dataset: "synthetic_triage_v1",
    total: 10,
    proposals: {
      ignore: 2,
      investigate: 2,
      check_requirement: 1,
      check_package: 1,
      needs_owner: 3,
      duplicate: 1,
    },
    actualActions: 0,
  });
  expect(runOfflineReplayCapability(JSON.stringify(selector))).toEqual(result);
  expect(JSON.stringify(result)).not.toContain("APP-");
});

it("rejects foreign target, selector and dataset; rejects all arbitrary extra parameters", () => {
  const invalid = [
    { ...selector, projectScope: "z3-code" },
    { ...selector, capability: "work_request" },
    { ...selector, dataset: "real" },
    { ...selector, path: "/tmp" },
    { ...selector, query: "all" },
    { ...selector, prompt: "do something" },
    { ...selector, command: "ls" },
    { ...selector, url: "https://example.invalid" },
    { ...selector, events: [] },
    { ...selector, action: "deploy" },
    { ...selector, explicitActions: ["read_only"] },
    { ...selector, callback: "test" },
    { ...selector, auth: "fake" },
    { ...selector, ["__proto__"]: {} },
  ];
  for (const attempt of invalid) {
    expect(runOfflineReplayCapability(JSON.stringify(attempt))).toEqual({
      status: "blocked",
      error: "unsupported_capability",
    });
  }
  for (const attempt of [
    selector,
    null,
    false,
    "[]",
    "{",
    "x".repeat(257),
    JSON.stringify(selector).replace("{", '{"dataset":"real",'),
  ]) {
    expect(runOfflineReplayCapability(attempt)).toEqual({
      status: "blocked",
      error: "unsupported_capability",
    });
  }
});

it("leaves live read-only mapping and production write gate untouched", () => {
  expect(lookup(selector.projectScope, selector.capability)).toBeUndefined();
  expect(
    parseWork({
      requestId: "demo",
      projectScope: "emochi-android",
      goal: "Deploy production",
      explicitActions: ["deploy_production"],
    }),
  ).toEqual({ error: "production_blocked" });
});
