import {
  ProjectId,
  ThreadId,
  TurnItemId,
  NodeId,
  ProviderInstanceId,
  ProviderDriverKind,
  type ManagerCompletionReceipt,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import {
  activitySummary,
  collectManagerActivity,
  needsAttention,
  splitTodoTitle,
  withManagerTasks,
  withoutManagerTasks,
} from "./guaguaActivity.logic";

const owner = { threadId: ThreadId.make("parent"), projectId: ProjectId.make("dot") };
function task(
  status: ManagerCompletionReceipt["status"],
  source: ManagerCompletionReceipt["source"] = "launch",
  time = 1,
): OrchestrationV2ProjectedTurnItem {
  const id = TurnItemId.make(source);
  const receipt = {
    parentProjectId: owner.projectId,
    parentThreadId: owner.threadId,
    parentRunId: null,
    key: "task",
    source,
    status,
  };
  const base = {
    id,
    threadId: owner.threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: "Verify changes",
    startedAt: null,
    updatedAt: DateTime.makeUnsafe(time),
    completedAt: null,
    managerCompletionReceipt: receipt,
  };
  return {
    position: 1,
    visibility: "local",
    sourceThreadId: owner.threadId,
    sourceItemId: id,
    item:
      source === "delegate"
        ? {
            ...base,
            type: "subagent",
            subagentId: NodeId.make("task"),
            origin: "app_owned",
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: ProviderInstanceId.make("codex"),
            childThreadId: null,
            prompt: "Check",
            result: "Verified 433cad55f5",
          }
        : { ...base, type: "system_notice", message: "[已完成] Verified\n433cad55f5" },
  };
}

it("keeps one result per subscription through replay, including when the request changes", () => {
  const done = task("completed", "launch", 3);
  const tasks = collectManagerActivity(
    [
      task("running"),
      task("approval_pending", "launch", 2),
      done,
      done,
      task("running"),
      task("completed", "delegate"),
    ],
    owner,
  );
  expect(tasks.map((entry) => entry.receipt.status)).toEqual(["completed", "completed"]);
  expect(tasks[1]?.evidence).toContain("433cad55f5");
  expect(withManagerTasks([], tasks)).toHaveLength(2);
  expect(
    withoutManagerTasks(
      [{ kind: "event", id: "old", createdAt: "", projectedItem: tasks[1]!.row }],
      tasks,
    ),
  ).toEqual([]);
});
it("rejects foreign parent, project and inherited thread data", () => {
  const row = task("completed");
  expect(collectManagerActivity([row], { ...owner, threadId: ThreadId.make("other") })).toEqual([]);
  expect(collectManagerActivity([row], { ...owner, projectId: ProjectId.make("other") })).toEqual(
    [],
  );
  expect(
    collectManagerActivity([{ ...row, sourceThreadId: ThreadId.make("other") }], owner),
  ).toEqual([]);
});
it("distinguishes actionable failures and questions from cancellation, updates and progress", () => {
  for (const status of [
    "failed",
    "approval_pending",
    "running",
    "updated",
    "completed",
    "cancelled",
  ] as const) {
    const [entry] = collectManagerActivity([task(status, "scheduled")], owner);
    expect(needsAttention(entry!.receipt)).toBe(
      status === "failed" || status === "approval_pending",
    );
  }
});

it("keeps receipt evidence out of the single line without losing the original", () => {
  expect(activitySummary("Build [ready](https://example.org) 433cad55f5")).toBe("Build ready");
});
it("retains the foreground reply after a historical task updates", () => {
  const active = task("running", "background");
  const done = task("completed", "background", 2);
  const reply = {
    kind: "event" as const,
    id: "foreground",
    createdAt: "",
    projectedItem: { ...active, position: 2 },
  };
  const before = withManagerTasks([reply], collectManagerActivity([active], owner));
  const after = withManagerTasks([reply], collectManagerActivity([done], owner));
  expect(before[0]?.id).toBe(after[0]?.id);
  expect(after[1]).toBe(reply);
});

it("keeps two subscriptions in place when updates replay across positions", () => {
  const launched = { ...task("running"), position: 1 };
  const delegate = { ...task("running", "delegate"), position: 3 };
  const result = { ...task("completed", "launch", 2), position: 5 };
  const reply = {
    kind: "event" as const,
    id: "foreground",
    createdAt: "",
    projectedItem: { ...launched, position: 2 },
  };
  for (const replay of [
    [launched, delegate, result],
    [result, delegate, launched],
  ]) {
    const tasks = collectManagerActivity(replay, owner);
    expect(tasks.map(({ row, receipt }) => [row.position, receipt.source, receipt.status])).toEqual(
      [
        [1, "launch", "completed"],
        [3, "delegate", "running"],
      ],
    );
    expect(withManagerTasks([reply], tasks).map((row) => row.id)).toEqual([
      tasks[0]!.id,
      reply.id,
      tasks[1]!.id,
    ]);
  }
});

it("extracts only a leading project and preserves the rest of the todo verbatim", () => {
  expect(splitTodoTitle("【 Z3 Code 】 发布：构建完成：待验证")).toEqual({
    project: "Z3 Code",
    heading: "发布：",
    detail: "构建完成：待验证",
  });
  expect(splitTodoTitle("Build: see 【logs】")).toEqual({
    project: null,
    heading: "Build:",
    detail: " see 【logs】",
  });
  for (const title of ["【only】", "【 】正文", "重试 12:30 https://example.org:9000"]) {
    expect(splitTodoTitle(title)).toEqual({ project: null, heading: title, detail: "" });
  }
});

it("keeps a terminal receipt when replayed progress has a later clock in either order", () => {
  for (const status of ["completed", "cancelled", "failed", "updated"] as const) {
    const terminal = { ...task(status, "launch", 2), position: 7 };
    const progress = { ...task("running", "launch", 3), position: 2 };
    for (const rows of [
      [terminal, progress],
      [progress, terminal],
    ]) {
      const entries = collectManagerActivity(rows, owner);
      expect(entries.map((entry) => [entry.row.position, entry.receipt.status])).toEqual([
        [2, status],
      ]);
    }
  }
});
