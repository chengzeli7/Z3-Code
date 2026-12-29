import { expect, test } from "vite-plus/test";
import { ProjectId, ThreadId, RunId } from "@t3tools/contracts";
import { matchesLaunchOwner } from "./launchOwner.ts";

test("restart accepts a persisted launch only for the exact local owner and child", () => {
  const parent = { id: ThreadId.make("main"), projectId: ProjectId.make("dot") };
  const child = { id: ThreadId.make("child"), projectId: ProjectId.make("app") };
  const saved = JSON.stringify({
    source: "launch",
    key: "run",
    status: "completed",
    parentThreadId: parent.id,
    parentProjectId: parent.projectId,
    childThreadId: child.id,
    childProjectId: child.projectId,
    requestedRunId: RunId.make("1"),
    launchNoticeLink: "child",
    parentRunId: null,
  });
  expect(matchesLaunchOwner(JSON.parse(saved), parent, child)).toBe(true);
  for (const patch of [
    { parentThreadId: "former" },
    { source: "delegate" },
    { noticeSend: {} },
    { childProjectId: "moved" },
    { environmentId: "remote" },
    { launchNoticeLink: undefined },
  ]) {
    expect(matchesLaunchOwner({ ...JSON.parse(saved), ...patch }, parent, child)).toBe(false);
  }
});
