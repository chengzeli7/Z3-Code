import { projectWork, readCompletedGoals, shortWorkTitle } from "./guaguaWork";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RuntimeRequestId,
  RunId,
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
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import {
  activitySummary,
  collectManagerActivity,
  needsAttention,
  quietManagerRows,
  splitTodoTitle,
  withManagerTasks,
  managerTimeline,
} from "./guaguaActivity.logic";

const owner = { threadId: ThreadId.make("parent"), projectId: ProjectId.make("dot") };
function task(
  status: ManagerCompletionReceipt["status"],
  source: ManagerCompletionReceipt["source"] = "launch",
  time = 1,
  outer: OrchestrationV2ProjectedTurnItem["item"]["status"] = status === "approval_pending"
    ? "waiting"
    : status === "updated"
      ? "completed"
      : status,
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
    status: outer,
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
        : {
            ...base,
            type: "system_notice",
            message:
              (status === "running"
                ? "[进行中]"
                : status === "approval_pending"
                  ? "[等待审批或答复]"
                  : "[已完成]") + " Verified\n433cad55f5",
          },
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
    managerTimeline([{ kind: "event", id: "old", createdAt: "", projectedItem: tasks[1]!.row }])
      .conversation,
  ).toEqual([]);
});
it.each([
  ["cancelled", "cancelled"],
  ["interrupted", "cancelled"],
  ["failed", "failed"],
  ["completed", "completed"],
] as const)("uses the %s notice outcome for stale active receipts", (status, expected) => {
  for (const active of ["running", "approval_pending"] as const) {
    const row = task(active);
    const split = task(active, "launch", 1, status);
    for (const rows of [
      [row, split],
      [split, row],
    ]) {
      const [entry] = collectManagerActivity(rows, owner);
      expect(entry?.receipt.status).toBe(expected);
      expect(entry?.evidence).not.toMatch(/^\[(进行中|等待审批或答复)\]/);
    }
  }
});

it("preserves final receipts and independent delegate progress", () => {
  const [done, delegate] = collectManagerActivity(
    [task("completed", "launch", 1, "cancelled"), task("running", "delegate", 1, "completed")],
    owner,
  );
  expect(done?.receipt.status).toBe("completed");
  expect(delegate?.receipt.status).toBe("running");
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

const env = EnvironmentId.make("primary");
const target = {
  id: "T12",
  group: "working" as const,
  title: "【Web】Fix layout",
  status: "Coding",
  threadId: ThreadId.make("build"),
};
const base = {
  environmentId: env,
  todos: [target],
  archive: [],
  tasks: [],
  working: [],
  shells: [],
};

function step(
  key: string,
  status: ManagerCompletionReceipt["status"],
  child: string,
  title: string,
) {
  const [entry] = collectManagerActivity([task(status)], owner);
  return {
    ...entry!,
    id: key,
    title,
    receipt: { ...entry!.receipt, key, childThreadId: ThreadId.make(child) },
  };
}

it("keeps distinct goal IDs separate even with identical titles, matching parent and reused threads", () => {
  const tasks = [
    step("a", "running", "build", "Same title"),
    step("b", "running", "build", "Same title"),
  ];
  const { active } = projectWork({ ...base, todos: [target, { ...target, id: "T13" }], tasks });
  expect(active.map((g) => g.key)).toEqual(["T12", "T13", "a", "b"]);
  expect(
    projectWork({
      ...base,
      todos: [
        { ...target, id: null },
        { ...target, id: null },
      ],
    }).active,
  ).toHaveLength(2);
});

it("groups explicitly linked review, repair and retry across threads without treating any step as success", () => {
  const tasks = [
    step("a", "completed", "build", "Built"),
    step("b", "completed", "review", "[T12] Review"),
    step("c", "running", "fix", "T12 · Retry"),
  ];
  const { active, done } = projectWork({ ...base, tasks });
  expect(active).toHaveLength(1);
  expect(active[0]?.steps).toHaveLength(3);
  expect(done).toHaveLength(0);
  const review = step("request", "approval_pending", "review", "[T12] Approve");
  const pending = projectWork({ ...base, tasks: [...tasks, review] });
  expect(pending.decisions[0]?.steps).toHaveLength(4);
  expect(pending.active).toHaveLength(0);
});

it("reconstructs only checked goals in archive order, once per ID, behind live work", () => {
  const archive = readCompletedGoals(
    "- [x] T12 | Work | Older | shipped\n- [ ] T13 | Work | pending\n- [x] T14 | Work | new | done | threadId:child\n- [x] T12 | Work | final | shipped",
  );
  expect(projectWork({ ...base, archive }).done.map((g) => g.key)).toEqual(["T14"]);
  const restored = projectWork({ ...base, archive, todos: [] });
  expect(restored.done.map((g) => g.title)).toEqual(["final", "new"]);
  expect(restored.done[1]?.todos[0]?.threadId).toBe("child");
});

it("keeps waiting reasons through step completion and does not claim unrelated remote receipts", () => {
  const other = step("remote", "running", "build", "remote");
  const groups = projectWork({
    ...base,
    todos: [{ ...target, group: "waiting", status: "Awaiting review" }],
    tasks: [
      step("local", "completed", "build", "Built"),
      { ...other, receipt: { ...other.receipt, environmentId: EnvironmentId.make("other") } },
    ],
  });
  expect(groups.waiting[0]?.status).toBe("Awaiting review");
  expect(groups.waiting[0]?.steps).toHaveLength(1);
  expect(groups.active.map((g) => g.key)).toEqual(["remote"]);
});

it("bounds the heading while leaving the brief in goal details", () => {
  expect(shortWorkTitle("【Z3 Code】修复回执（等待外部验收）：" + "说明".repeat(160))).toBe(
    "修复回执（等待外部验收）",
  );
  expect(shortWorkTitle("【Android】验证生图\n" + "只读".repeat(160))).toBe("验证生图");
  expect(shortWorkTitle("a".repeat(170))).toBe("a".repeat(47) + "…");
  expect(shortWorkTitle("Review: check the logs")).toBe("Review");
  const title = "核对构建结果，" + "检查日志".repeat(15);
  const archive = readCompletedGoals(
    `- [x] T1 | Work | ${title} | done | threadId:thread:delegated-task:command%3Amcp`,
  );
  const [goal] = projectWork({ ...base, archive }).done;
  expect(goal?.title).toBe(title);
  expect(goal?.status).toBe("done");
  expect(archive[0]?.threadId).toBe("thread:delegated-task:command%3Amcp");
  expect(shortWorkTitle(title)).toBe("核对构建结果");
});

it("reads dated and bundled completions and disambiguates reused IDs across projects", () => {
  const archive = readCompletedGoals(
    [
      "- [x] 2026-12-15 T12 | Work | 【Mobile】Ship build",
      "- [x] 2026-12-16 | T16 | 【Web】Document UI",
      "- [x] T17+T18 | Work | 【Web】Ship stack",
    ].join("\n"),
  );
  expect(projectWork({ ...base, archive }).done.map((goal) => goal.title)).toEqual([
    "【Web】Ship stack",
    "【Web】Document UI",
    "【Mobile】Ship build",
  ]);
  expect(
    shortWorkTitle("【Web】修复 launch(notifyOnCompletion:true) 子线程漏收唤醒通知（验证）"),
  ).toBe("修复 launch(notifyOnCompletion:true) 子线程漏收唤醒通知（验证）");
});

it("retains completed steps during reconnect before the live ledger appears", () => {
  const tasks = [
    step("done", "completed", "review", "T12 · Reviewed"),
    step("fix", "running", "repair", "T12 · Fix"),
  ];
  for (const replay of [tasks, tasks.toReversed()]) {
    const groups = projectWork({ ...base, todos: [], tasks: replay });
    expect(groups.active).toHaveLength(1);
    expect(groups.active[0]?.steps).toHaveLength(2);
    expect(groups.done).toHaveLength(0);
  }
});

it("attaches archived review rounds as evidence only, even if the goal is still running", () => {
  const archive = readCompletedGoals("- [x] T12-R2 | Work | 【Web】Review passed | checked");
  const groups = projectWork({ ...base, archive });
  expect(groups.active[0]?.rounds[0]?.id).toBe("T12-R2");
  expect(groups.done).toHaveLength(0);
  expect(projectWork({ ...base, archive, todos: [] }).done).toHaveLength(0);
});

it("shows link labels in work headings and binds auto-collected children to the ledger once", () => {
  const title = "[清理 5 个旧 worktree](t3-thread://v2/env/build)";
  expect(shortWorkTitle(title)).toBe("清理 5 个旧 worktree");
  expect(
    shortWorkTitle("【Web】T12 · [Fix](https://example.org/a_(b)) and [test](url)：details"),
  ).toBe("Fix and test");
  const child = {
    kind: "child-thread" as const,
    key: "child",
    code: "R1",
    title,
    threadId: target.threadId,
    environmentId: env,
    updatedAt: "2026-12-23T00:00:00Z",
  };
  for (const tasks of [[], [step("receipt", "running", "build", title)]]) {
    const groups = projectWork({ ...base, tasks, working: [child, { ...child, key: "replayed" }] });
    expect(groups.active.map((goal) => goal.key)).toEqual(["T12"]);
    expect(groups.active[0]?.steps).toHaveLength(1);
  }
});

it("allows only conversation bubbles, a task and one plain wait through repeated steers", () => {
  const { base, runId, visibleTurnItems } = makeStreamingTimelineFixture();
  const tasks = collectManagerActivity([task("running", "delegate")], owner);
  const requestId = RuntimeRequestId.make("approve");
  const command = (ordinal: number) => ({
    ...base("command-" + ordinal, runId, ordinal),
    type: "command_execution" as const,
    input: "pwd",
    output: "/repo",
    exitCode: 0,
  });
  const steer = (ordinal: number) => ({
    ...base("steer-" + ordinal, runId, ordinal),
    type: "user_message" as const,
    messageId: MessageId.make("steer-" + ordinal),
    inputIntent: "steer" as const,
    text: "Update?",
    attachments: [],
    createdBy: "user" as const,
    creationSource: "web" as const,
  });
  const items: OrchestrationV2ProjectedTurnItem["item"][] = [
    visibleTurnItems[3]!.item,
    command(6),
    command(7),
    steer(8),
    command(9),
    { ...steer(10), inputIntent: "promoted_queued_to_steer" },
  ];
  const rows = (quiet: boolean) => {
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: items.map((item, position) => ({
        ...visibleTurnItems[3]!,
        position,
        item,
        sourceItemId: item.id,
      })),
      optimisticMessages: [],
    });
    const raw = deriveMessagesTimelineRows({
      timelineEntries: quiet ? managerTimeline(timelineEntries).conversation : timelineEntries,
      isWorking: true,
      runningRunId: runId,
      hideReplyFoldHeaders: quiet,
      pendingApprovalRequestIds: new Set(
        items.some((item) => item.type === "approval_request") ? [requestId] : [],
      ),
      expandedWorkGroupIds: new Set(["work:command-6"]),
      turnDiffSummaries: [],
      supportsConversationRollback: false,
    });
    return quiet ? quietManagerRows(withManagerTasks(raw, tasks)) : raw;
  };
  const ordinary = rows(false);
  expect(ordinary.map((row) => row.kind)).toContain("work-toggle");
  expect(quietManagerRows(ordinary).map((row) => row.kind)).toEqual([
    "message",
    "message",
    "message",
    "thinking",
  ]);
  const visible = rows(true);
  expect(visible.map((row) => row.kind)).toEqual([
    "message",
    "event",
    "message",
    "message",
    "thinking",
  ]);
  expect(visible[1]).toMatchObject({ managerActivity: tasks[0] });
  expect(visible.at(-1)).not.toHaveProperty("groupId");
  items.push(command(11));
  expect(rows(true).map((row) => row.kind)).toEqual(visible.map((row) => row.kind));
  items.push({
    ...base("approval", runId, 12),
    type: "approval_request",
    status: "waiting",
    requestId,
    requestKind: "command",
    prompt: "Allow pwd?",
  });
  items.push(command(13));
  expect(rows(true).filter((row) => row.kind.startsWith("work"))).toEqual([]);
});

it("strips expanded details and keeps only the last wait after a completed wake receipt", () => {
  const tasks = collectManagerActivity([task("completed")], owner);
  const projected = withManagerTasks(
    [
      { kind: "working", id: "header", createdAt: null },
      { kind: "thinking", id: "prior", createdAt: null },
      { kind: "thinking", id: "current", createdAt: null, groupId: "group", expanded: true },
      {
        kind: "work",
        id: "group:details",
        createdAt: "",
        groupedEntries: [],
        isExpandedToolGroup: true,
      },
    ],
    tasks,
  );
  expect(quietManagerRows(projected).map((row) => row.id)).toEqual([tasks[0]!.id, "current"]);
});

it.each(["completed", "interrupted"] as const)("hides system thread wakes in %s runs", (status) => {
  const row = task("completed");
  const item = row.item;
  if (item.type !== "system_notice") throw new Error("Expected a launch notice");
  const notice = (summary: string) => ({
    kind: "work" as const,
    id: summary,
    createdAt: "",
    entry: {
      id: summary,
      createdAt: "",
      label: summary,
      tone: "info" as const,
      toolLifecycleStatus: status === "interrupted" ? ("stopped" as const) : ("completed" as const),
      projectedItem: {
        ...row,
        item: {
          ...item,
          type: "notification" as const,
          status,
          source: { kind: "system" as const },
          outcome: "completed" as const,
          summary,
        },
      },
    },
  });
  const other = notice("Build completed");
  expect(
    managerTimeline([notice("Thread completed"), notice("Launched thread completed"), other])
      .conversation,
  ).toEqual([]);
});

it("keeps Dot deliveries in history without admitting generic system notices or failed tools", () => {
  const { base, runId, visibleTurnItems } = makeStreamingTimelineFixture();
  const items: OrchestrationV2ProjectedTurnItem["item"][] = [
    ...visibleTurnItems.slice(0, 3).map((row) => row.item),
    ...["other", "dot:unknown", "dot:job:receipt", "dot:job:result", "dot:handoff:plan"].map(
      (id, i) => ({
        ...base(id, runId, i + 5),
        type: "system_notice" as const,
        message: "Dot · same label",
        level: "info" as const,
      }),
    ),
    ...["other-agent", "dot:voice:job"].map((id, i) => ({
      ...base(id, runId, i + 10),
      type: "user_message" as const,
      messageId: MessageId.make(id),
      createdBy: "agent" as const,
      creationSource: "server" as const,
      text: "voice",
      inputIntent: "turn_start" as const,
      attachments: [],
    })),
  ];
  const projected = managerTimeline(
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: items.map((item, position) => ({
        ...visibleTurnItems[0]!,
        item,
        position,
        sourceItemId: item.id,
      })),
      optimisticMessages: [],
    }),
  );
  for (const expanded of [true, false]) {
    const raw = deriveMessagesTimelineRows({
      timelineEntries: projected.conversation,
      isWorking: false,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
      expandedRunIds: new Set(expanded ? [runId] : []),
    });
    const rows = quietManagerRows(withManagerTasks(raw, [], projected.deliveries));
    expect(rows.map((row) => row.id)).toEqual([
      "history-user",
      "history-assistant",
      "dot:job:receipt",
      "dot:job:result",
      "dot:handoff:plan",
      "dot:voice:job",
    ]);
  }
});

it("shows a delivered mid-turn receipt once across history replay, without dropping distinct receipts", () => {
  const first = {
    kind: "sent-message" as const,
    id: "ack-once",
    createdAt: "2026-12-24T00:00:00Z",
    runId: RunId.make("receipt-run"),
    text: "收到，我先查一下。",
  };
  const differentDelivery = { ...first, id: "ack-next" };
  const conversation = managerTimeline([first, first, differentDelivery]).conversation;
  expect(conversation.map((entry) => entry.id)).toEqual(["ack-once", "ack-next"]);
  expect(conversation[0]).toMatchObject({
    kind: "message",
    message: { role: "assistant", text: first.text, streaming: false },
  });
});
