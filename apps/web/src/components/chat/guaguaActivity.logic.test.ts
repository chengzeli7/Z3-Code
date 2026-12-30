import { adaptGuaguaRelayModel } from "./guaguaRelayAdapter";
import {
  managerAttention,
  sidebarTaskIndex,
  workDestination,
  workBlocker,
  movedOrder,
  projectWork,
  readCompletedGoals,
  localWorkWeek,
  receiptDismissKey,
  shortWorkTitle,
} from "./guaguaWork";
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
  groupOps,
  opsSource,
  opsState,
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

it("uses named delegates or renamed local children without promoting stage text or prompts", () => {
  const row = task("running", "delegate");
  if (row.item.type !== "subagent") throw new Error("expected delegate");
  const child = ThreadId.make("pipeline-child");
  const original = row.item;
  const prompt = "@pipeline implement,verify@1\n" + "仅修改指定文件。".repeat(20);
  const project = (title: string | null, body = prompt, renamed?: string) => {
    const item = {
      ...original,
      title,
      prompt: body,
      progress: "验证中 · 2/2",
      result: null,
      managerCompletionReceipt: { ...original.managerCompletionReceipt!, childThreadId: child },
    };
    return collectManagerActivity(
      [{ ...row, item }],
      owner,
      renamed ? [{ id: child, title: renamed }] : [],
    )[0]!;
  };
  const name = "Android Master 排队文案";
  for (const title of [
    null,
    "",
    "T403",
    "【T403】",
    "thread:delegated-task:command%3Amcp",
    prompt,
    prompt.slice(0, 69) + "...",
  ]) {
    expect(project(title).title).toBe("");
    expect(project(title, prompt, name).title).toBe(name);
  }
  expect(project("后台任务", prompt, name).title).toBe(name);
  expect(project(name, prompt, "旧名称").title).toBe(name);
  expect(project(null, "@pipeline implement,verify\n标题：排队提示\n仅改文案").title).toBe(
    "排队提示",
  );
  const long = "Please make the following edits to the source code. ".repeat(5);
  expect(project(long.slice(0, 69) + "...", long).title).toBe("");
  for (const title of ["T3 Code 侧栏标题", "T1000 设置", "T3-Pro 标题"]) {
    const task = project(title, title);
    expect(task.title).toBe(title);
    expect(task.ledgerId).toBeUndefined();
    expect(shortWorkTitle(title)).toBe(title);
    expect(project(prompt, prompt, title).title).toBe(title);
    expect(projectWork({ ...base, todos: [], tasks: [task] }).active).toHaveLength(1);
  }
  for (const marker of ["T403 · ", "[T403] ", "【T403】", "T403：", "T403 - ", "T403-R2 · "]) {
    const tagged = marker + "T3 Code 侧栏标题";
    expect(project(tagged)).toMatchObject({ title: "T3 Code 侧栏标题", ledgerId: "T403" });
    expect(shortWorkTitle(tagged)).toBe("T3 Code 侧栏标题");
    expect(shortWorkTitle("【Web】" + tagged + "：保留详情")).toBe("T3 Code 侧栏标题");
  }
  const entry = project("T403 · 排队提示");
  expect(entry.title).toBe("排队提示");
  expect(entry.ledgerId).toBe("T403");
  expect(entry.evidence).toBe("验证中 · 2/2");
  expect(entry.row.item).toMatchObject({ prompt });
});

it.each(["running", "completed"] as const)("titles a %s thread send from its target", (status) => {
  const row = task(status);
  if (row.item.type !== "system_notice") throw new Error("expected notice");
  const notice = row.item;
  const child = ThreadId.make("existing");
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const project = (detail: string, link?: string, environmentId = local) => {
    const item = {
      ...notice,
      message: (status === "running" ? "[进行中] " : "[已完成] ") + detail,
      managerCompletionReceipt: {
        ...notice.managerCompletionReceipt!,
        childThreadId: child,
        launchNoticeLink: link,
        environmentId: environmentId === local ? undefined : environmentId,
      },
    };
    const [entry] = collectManagerActivity([{ ...row, item }], owner, [], {
      environmentId: local,
      shells: [
        { id: child, environmentId: remote, title: "Remote work" },
        { id: child, environmentId: local, title: "Fix layout" },
      ],
    });
    return activitySummary(entry!.title);
  };
  expect(project("https://example.org/threads/local/existing")).toBe("Fix layout");
  expect(project(child, undefined, remote)).toBe("Remote work");
  expect(project(child, "[Review](t3-thread://v2/local/existing)")).toBe("Review");
  expect(project(child, undefined, EnvironmentId.make("unknown"))).toBe("");
});

it("filters protocol and internal names from waiting headings and launch notices", () => {
  const row = task("running");
  if (row.item.type !== "system_notice") throw new Error("expected notice");
  for (const raw of ["@pipeline implement,verify", "T403", "thread:delegated-task:command%3Amcp"]) {
    expect(shortWorkTitle(raw)).toBe("");
    const item = { ...row.item, message: "[进行中] " + raw };
    expect(collectManagerActivity([{ ...row, item }], owner)[0]?.title).toBe("");
  }
});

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
  const { active } = projectWork({
    ...base,
    todos: [target, { ...target, id: "T13" }],
    tasks,
  });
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

type Shell = Parameters<typeof projectWork>[0]["shells"][number];
function shell(id: string, runId: string, status = "running", more: Partial<Shell> = {}) {
  return {
    id: ThreadId.make(id),
    environmentId: env,
    projectId: ProjectId.make("web"),
    title: id,
    lineage: {},
    pullRequests: [],
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    updatedAt: "2026-12-25T00:00:00Z",
    latestRun: { runId: RunId.make(runId), status },
    ...more,
  } as unknown as Shell;
}
function failure(key: string, child: string, run: string) {
  const entry = step(key, "failed", child, "API Error");
  return { ...entry, receipt: { ...entry.receipt, requestedRunId: RunId.make(run) } };
}

it("keeps a single review action per thread and retains every subscription as evidence", () => {
  const first = step("a", "approval_pending", "build", "T12 · Build");
  const second = step("b", "approval_pending", "build", "T12 · Build");
  const latest = { ...second, updatedAt: 3, receipt: { ...second.receipt, environmentId: env } };
  const other = step("c", "approval_pending", "review", "T12 · Review");
  const tasks = [first, latest, other];
  const [goal] = projectWork({ ...base, tasks }).decisions;
  expect(goal?.attention.map((task) => task.id)).toEqual(["b", "c"]);
  expect(goal?.steps).toHaveLength(3);
});

it("binds repeated unnumbered approvals to their todo even before the run loads", () => {
  const tasks = ["launch", "watch"].map((key) => step(key, "approval_pending", "build", "Build"));
  const { decisions } = projectWork({ ...base, tasks });
  expect(decisions.map((goal) => goal.key)).toEqual(["T12"]);
  expect(decisions[0]?.attention).toHaveLength(1);
  expect(decisions[0]?.steps).toHaveLength(2);
});

it("retires invalid approvals while preserving live, nested, unloaded and remote requests", () => {
  const task = step("a", "approval_pending", "build", "T12 · Build");
  const project = (shells: Shell[], receipt: ManagerCompletionReceipt = task.receipt) =>
    projectWork({ ...base, tasks: [{ ...task, receipt }], shells }).decisions;
  const ended = shell("build", "old", "completed", {
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  });
  const { childThreadId: _child, ...missing } = task.receipt;
  expect(project([], missing)).toEqual([]);
  expect(project([ended])).toEqual([]);
  expect(project([{ ...ended, updatedAt: "1970-01-01T00:00:00Z" }])).toHaveLength(1);
  expect(project([{ ...ended, pendingSubagentRequest: "approval" }])).toHaveLength(1);
  expect(project([{ ...ended, settledOverride: "settled" }])).toEqual([]);
  expect(project([{ ...ended, archivedAt: ended.updatedAt }])).toEqual([]);
  expect(project([{ ...ended, hasPendingUserInput: true }])).toHaveLength(1);
  expect(project([{ ...ended, hasPendingApprovals: true }])).toHaveLength(1);
  const pipeline: ManagerCompletionReceipt = {
    ...task.receipt,
    followUpOwnership: {
      index: 0,
      round: 1,
      fixing: false,
      runtimeMode: "full-access",
      interactionMode: "default",
    },
  };
  expect(project([ended], pipeline)).toEqual([]);
  expect(project([{ ...ended, updatedAt: "1970-01-01T00:00:00Z" }], pipeline)).toEqual([]);
  expect(
    project([{ ...ended, updatedAt: "1970-01-01T00:00:00Z" }], { ...pipeline, requestId: "new" }),
  ).toHaveLength(1);
  expect(project([{ ...ended, pendingSubagentRequest: "approval" }], pipeline)).toHaveLength(1);
  // A reconnect can include the manager but omit its paused, idle pipeline child.
  expect(project([shell("manager", "other")], pipeline)).toHaveLength(1);
  expect(project([{ ...ended, archivedAt: ended.updatedAt }], pipeline)).toEqual([]);
  expect(project([{ ...ended, settledOverride: "settled" }], pipeline)).toEqual([]);
  expect(project([])).toHaveLength(1);
  expect(
    project([ended], { ...task.receipt, environmentId: EnvironmentId.make("air") }),
  ).toHaveLength(1);
});

it("retires a failed run once its thread moves on, settles, is archived or is dismissed", () => {
  const failed = failure("old", "child", "run-1");
  const project = (shells: Shell[], dismissed = {}) =>
    projectWork({ ...base, todos: [], tasks: [failed], shells, dismissed });
  const [goal] = project([shell("child", "run-1", "failed")]).decisions;
  expect(goal?.attention).toEqual([failed]);
  // The failing thread names the project the card belongs to.
  expect(goal?.threads[0]?.projectId).toBe("web");
  for (const shells of [
    [shell("child", "run-2", "running")],
    [shell("child", "run-2", "completed")],
    [shell("child", "run-1", "failed", { archivedAt: "2026-12-25T00:00:00Z" })],
    [shell("child", "run-1", "failed", { settledOverride: "settled" })],
    [shell("other", "run-9")],
  ]) {
    expect(project(shells).decisions).toEqual([]);
  }
  // Nothing has loaded yet, which says nothing about the thread.
  expect(project([]).decisions).toHaveLength(1);
  const live = [shell("child", "run-1", "failed")];
  const key = receiptDismissKey(failed);
  expect(project(live, { [key]: String(failed.updatedAt) }).decisions).toEqual([]);
  expect(project(live, { [key]: String(failed.updatedAt - 1) }).decisions).toHaveLength(1);
});

it("shows one card when several runs of the same thread failed", () => {
  const tasks = [failure("a", "child", "run-1"), failure("b", "child", "run-2")];
  const groups = projectWork({
    ...base,
    todos: [],
    tasks,
    shells: [shell("child", "run-2", "failed")],
  });
  expect(groups.decisions.map((goal) => goal.key)).toEqual(["b"]);
  expect(groups.decisions[0]?.title).toBe("API Error");
});

const ledger = {
  phase: "dispatch" as const,
  overdue: false,
  note: null,
  waitKind: null,
  waitFor: null,
  changedAt: null,
  question: null,
  facts: [],
};

it("places ledger tasks where the ledger says, whatever receipts and threads suggest", () => {
  const todo = (id: string, group: "decision" | "working" | "waiting" | "memo", phase: string) => ({
    ...target,
    id,
    group,
    status: null,
    threadId: ThreadId.make("thread-" + id),
    ledger: { ...ledger, phase: phase as typeof ledger.phase },
  });
  const groups = projectWork({
    ...base,
    todos: [
      todo("T4", "working", "failed"),
      todo("T1", "working", "running"),
      todo("T2", "working", "dispatch"),
      todo("T3", "waiting", "waiting"),
      todo("T5", "memo", "memo"),
      todo("T6", "decision", "question"),
    ],
    tasks: [failure("f", "thread-T4", "run-1"), step("w", "running", "thread-T3", "Running")],
    shells: [shell("thread-T4", "run-1", "failed"), shell("thread-T3", "run-3")],
  });
  const keys = (goals: { key: string }[]) => goals.map((goal) => goal.key);
  expect(keys(groups.active)).toEqual(["T4", "T1", "T2"]);
  expect(groups.active.map((goal) => goal.phase)).toEqual(["queued", "running", "queued"]);
  expect(keys(groups.waiting)).toEqual(["T3"]);
  expect(keys(groups.memos)).toEqual(["T5"]);
  expect(keys(groups.decisions)).toEqual(["T6"]);
});

it("moves one task within bounds and reports when nothing changes", () => {
  const ids = ["T1", "T2", "T3"];
  expect(movedOrder(ids, "T3", 0)).toEqual(["T3", "T1", "T2"]);
  expect(movedOrder(ids, "T1", 9)).toEqual(["T2", "T3", "T1"]);
  expect(movedOrder(ids, "T1", -1)).toBeNull();
  expect(movedOrder(ids, "T9", 1)).toBeNull();
});

const approvalTodo = {
  ...target,
  group: "decision" as const,
  ledger: { ...ledger, phase: "approval" as const },
};
const stuck = {
  kind: "orphan-child" as const,
  key: "orphan:build",
  threadId: target.threadId,
  environmentId: env,
  title: "Build",
  state: "stuck" as const,
  updatedAt: "2026-12-25T00:00:00Z",
  errorDetail: null,
};

it("does not turn a coordinator pause into a request after the ledger closes", () => {
  const entry = step("pause", "approval_pending", "build", "T12 · Build");
  const pausedRunId = RunId.make("pause");
  const paused = {
    ...entry,
    updatedAt: Date.parse("2026-12-25T00:00:01Z"),
    receipt: {
      ...entry.receipt,
      source: "delegate" as const,
      followUpOwnership: {
        index: 1,
        round: 0,
        fixing: false,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        pausedRunId,
      },
    },
  };
  const input = { ...base, todos: [], tasks: [paused], archive: [target] };
  const replay = (status: "updated" | "approval_pending", time: number) => {
    const row = task(status, "delegate", time, "waiting");
    if (row.item.type !== "subagent") throw new Error("Expected a delegate");
    return {
      ...row,
      item: { ...row.item, managerCompletionReceipt: { ...paused.receipt, status } },
    };
  };
  const dormant = replay("updated", 1);
  const liveRequest = replay("approval_pending", 2);
  for (const rows of [
    [dormant, liveRequest],
    [liveRequest, dormant],
  ]) {
    expect(collectManagerActivity(rows, owner)[0]?.receipt.status).toBe("approval_pending");
  }
  for (const run of [pausedRunId, "later"]) {
    const ended = shell("build", run, "completed");
    expect(projectWork({ ...input, shells: [ended] }).decisions).toEqual([]);
    for (const pending of [
      { hasPendingApprovals: true },
      { hasPendingUserInput: true },
      { pendingSubagentRequest: "approval" as const },
    ]) {
      const live = { ...ended, ...pending, settledOverride: "settled" as const };
      expect(projectWork({ ...input, shells: [live] }).decisions[0]?.attention).toEqual([paused]);
    }
  }
  expect(projectWork({ ...input, shells: [shell("manager", "other")] }).decisions).toEqual([]);
  const question = {
    ...approvalTodo,
    ledger: {
      ...ledger,
      phase: "question" as const,
      question: { id: 1, text: "Ship?", options: ["Yes", "No"], recommended: "No" },
    },
  };
  const groups = projectWork({
    ...input,
    todos: [question],
    shells: [shell("build", "pause", "completed")],
  });
  expect(groups.decisions.map((g) => g.todos)).toEqual([[question]]);
  expect(groups.decisions[0]?.attention).toEqual([]);
});

it("withdraws only confirmed stale ledger approvals and checks every requesting binding", () => {
  const fact = {
    kind: "thread" as const,
    ref: "build",
    state: "approval",
    title: null,
    url: null,
    observedAt: "2026-12-24T23:59:59Z",
    stale: false,
  };
  const todo = {
    ...approvalTodo,
    ledger: { ...approvalTodo.ledger, facts: [fact, { ...fact, ref: "review" }] },
  };
  const build = shell("build", "first", "completed");
  const review = shell("review", "second", "completed");
  const project = (...shells: Shell[]) => projectWork({ ...base, todos: [todo], shells });
  expect(project(build).decisions).toHaveLength(1);
  expect(project(build, { ...review, hasPendingApprovals: true }).decisions).toHaveLength(1);
  expect(project(build, { ...review, updatedAt: fact.observedAt }).decisions).toHaveLength(1);
  expect(project(build, review).decisions).toEqual([]);
  expect(project(build, review).active[0]?.todos[0]?.id).toBe("T12");
});

it("joins the live approval destination even when its subscription started on an earlier run", () => {
  const request = step("review", "approval_pending", "build", "Build");
  const input = {
    ...base,
    todos: [approvalTodo],
    shells: [shell("build", "retry", "waiting", { hasPendingUserInput: true })],
    tasks: [{ ...request, receipt: { ...request.receipt, requestedRunId: RunId.make("first") } }],
    orphans: [stuck],
  };
  const groups = projectWork(input);
  expect(groups.decisions.map((goal) => goal.key)).toEqual(["T12"]);
  expect(groups.decisions[0]?.attention).toEqual(input.tasks);
  expect(groups.decisions[0]?.orphans).toEqual([stuck]);
  expect(groups.orphans).toEqual([]);
  const finished = projectWork({
    ...input,
    todos: [target],
    shells: [shell("build", "retry", "completed")],
    orphans: [],
  });
  expect(finished.decisions).toEqual([]);
  expect(finished.active[0]?.attention).toEqual([]);
});

it("keeps a remote approval separate and leaves unrelated stuck threads actionable", () => {
  const request = step("remote", "approval_pending", "build", "Build");
  const other = { ...stuck, threadId: ThreadId.make("another"), key: "orphan:another" };
  const groups = projectWork({
    ...base,
    todos: [approvalTodo],
    tasks: [
      { ...request, receipt: { ...request.receipt, environmentId: EnvironmentId.make("air") } },
    ],
    orphans: [stuck, other],
  });
  expect(groups.decisions.map((goal) => goal.key)).toEqual(["T12", "remote"]);
  expect(groups.decisions[0]?.attention).toEqual([]);
  expect(groups.orphans).toEqual([other]);
});

it("keeps one copy of each action when a retry, failure and multiple reminders overlap", () => {
  const request = step("review", "approval_pending", "build", "Build");
  const tasks = [
    step("retry", "running", "build", "Build"),
    failure("failed", "build", "first"),
    request,
  ];
  const groups = projectWork({
    ...base,
    todos: [approvalTodo, { ...approvalTodo, id: "T13" }],
    tasks,
    orphans: [stuck, stuck],
  });
  expect(groups.decisions).toHaveLength(1);
  expect(groups.decisions[0]?.todos.map((todo) => todo.id)).toEqual(["T12", "T13"]);
  expect(groups.decisions[0]?.steps).toHaveLength(3);
  expect(groups.decisions[0]?.attention).toEqual([request]);
  expect(groups.decisions[0]?.orphans).toEqual([stuck]);
  expect(groups.active).toEqual([]);
});

it("ignores only the current stuck snapshot and never consumes a pending approval", () => {
  const dismissed = { [env + ":" + target.threadId]: stuck.updatedAt };
  const input = { ...base, dismissed, orphans: [stuck] };
  expect(projectWork(input).active).toHaveLength(1);
  const request = step("review", "approval_pending", "build", "Build");
  const groups = projectWork({ ...input, tasks: [request] });
  expect(groups.decisions[0]?.attention).toEqual([request]);
  expect(groups.decisions[0]?.orphans).toEqual([]);
  const newer = { ...stuck, updatedAt: "2026-12-26T00:00:00Z" };
  expect(projectWork({ ...input, orphans: [newer] }).decisions[0]?.orphans).toEqual([newer]);
});

it("keeps internal receipts on the rail, surfacing each failure or approval once", () => {
  for (const status of ["running", "completed", "approval_pending", "failed", "updated"] as const) {
    const row = task(status, "background");
    if (row.item.type !== "system_notice" || !row.item.managerCompletionReceipt)
      throw new Error("missing receipt");
    const marked = {
      ...row,
      item: {
        ...row.item,
        managerCompletionReceipt: {
          ...row.item.managerCompletionReceipt,
          internalDelivery: { origin: "ledger" as const, visibility: "attention" as const },
        },
      },
    };
    const activity = collectManagerActivity([marked, marked], owner);
    expect(activity).toHaveLength(1);
    expect(withManagerTasks([], activity)).toHaveLength(
      status === "failed" || status === "approval_pending" ? 1 : 0,
    );
    expect(
      withManagerTasks([], collectManagerActivity([task(status, "scheduled")], owner)),
    ).toHaveLength(1);
  }
});

it("lights the manager toolbar only for actionable decisions and unresolved failures", () => {
  const empty = adaptGuaguaRelayModel({ snapshot: null });
  const failed = failure("stale", "build", "before");
  const ended = shell("build", "after", "completed");
  const input = { ...base, todos: [], tasks: [failed], shells: [ended] };
  expect(managerAttention(empty, input).outstanding).toBe(0);
  const blocked = { ...input, shells: [shell("build", "before", "failed")] };
  expect(managerAttention(empty, blocked).outstanding).toBe(1);
  expect(
    managerAttention(empty, {
      ...blocked,
      dismissed: { [receiptDismissKey(failed)]: String(failed.updatedAt) },
    }).outstanding,
  ).toBe(0);
  const question = {
    ...approvalTodo,
    ledger: {
      ...ledger,
      phase: "question" as const,
      question: { id: 2, text: "Ship?", options: ["Yes", "No"], recommended: "No" },
    },
  };
  const attention = managerAttention(empty, { ...input, todos: [question] });
  expect(attention.outstanding).toBe(1);
  expect(attention.questionTodo).toBe(question);
  expect(attention.firstDecision).toBe(question);
  expect(managerAttention({ ...empty, needs: [stuck] }, input).outstanding).toBe(1);
  expect(
    managerAttention({ ...empty, counts: { ...empty.counts, unlistedOpenQuestions: 1 } }, input)
      .outstanding,
  ).toBe(1);
});

it("folds only quiet operations by source and environment and counts the current local day", () => {
  const today = new Date(2026, 11, 29, 8).getTime();
  const items = (
    ["completed", "completed", "running", "failed", "approval_pending", "completed"] as const
  ).map((status, i) => {
    const item = step("batch" + i, status, "thread" + i, "台账跟进");
    return {
      ...item,
      updatedAt: i === 0 ? today - 86400000 : today + i,
      receipt: {
        ...item.receipt,
        environmentId: i === 5 ? EnvironmentId.make("other") : env,
        internalDelivery: { origin: "ledger" as const, visibility: "attention" as const },
      },
    };
  });
  const grouped = groupOps(items, new Date(today).toDateString(), (item) => ({
    timestamp: item.updatedAt,
    environmentId: item.receipt.environmentId,
    state: opsState(item.receipt),
    source: opsSource(item.receipt, item.title),
  }));
  expect(grouped.pinned.map((item) => item.receipt.status)).toEqual([
    "approval_pending",
    "failed",
    "running",
  ]);
  expect(grouped.groups.map((g) => [g.today, g.items.length])).toEqual([
    [1, 1],
    [1, 2],
  ]);
  expect(grouped.groups[1]?.items.map((i) => i.id)).toEqual(["batch1", "batch0"]);
  expect(opsSource(undefined, "台账跟进")).toBe("ledger");
  expect(opsSource(undefined, "定时巡检 · 上午")).toBe("inspection");
  expect(opsSource(undefined, "修复台账跟进")).toBeNull();
});

it("counts running goals separately from queued work and indexes explicit task bindings", () => {
  const index = sidebarTaskIndex(
    {
      ...base,
      todos: [target, { ...target, id: "T13", threadId: ThreadId.make("later"), status: "queued" }],
    },
    2,
  );
  expect(index.running).toBe(1);
  expect(index.outstanding).toBe(2);
  expect(index.bindings.get("primary:build")).toEqual({ id: "T12", phase: "running" });
  expect(index.bindings.get("primary:later")?.phase).toBe("queued");
  expect(index.bindings.has("other:build")).toBe(false);
});

it("opens the requesting run and directs native agents through their writable parent", () => {
  const child = shell("native", "run");
  const lineage = {
    ...child.lineage,
    relationshipToParent: "subagent" as const,
    parentThreadId: ThreadId.make("parent"),
  };
  const native = {
    ...child,
    lineage,
    source: { ...child.source, lineage, creationSource: "provider" as const },
  };
  const goal = projectWork({
    ...base,
    todos: [{ ...target, group: "waiting", status: "Waiting on CI" }],
  }).waiting[0]!;
  expect(workBlocker(goal)).toBe("Waiting on CI");
  expect(workDestination(goal, env, new Map())?.threadId).toBe("build");
  const approval = step("approve", "approval_pending", "native", "Review");
  const map = new Map([[JSON.stringify([env, child.id]), native]]);
  expect(workDestination({ ...goal, attention: [approval] }, env, map)).toMatchObject({
    threadId: "parent",
    parent: true,
  });
  const remote = {
    ...approval,
    receipt: { ...approval.receipt, environmentId: EnvironmentId.make("remote") },
  };
  expect(workDestination({ ...goal, attention: [remote] }, env, map)).toMatchObject({
    threadId: "native",
    environmentId: "remote",
    parent: false,
  });
});

it("owns every bound thread and keeps its PR watch on the same task", () => {
  const url = "https://github.com/test/project/pull/42";
  const facts = ["research", "review", "build"].map((ref) => ({
    kind: "thread" as const,
    ref,
    state: "running",
    title: null,
    url: null,
    observedAt: null,
    stale: false,
  }));
  const groups = projectWork({
    ...base,
    todos: [{ ...target, ledger: { ...ledger, phase: "running", facts } }],
    tasks: [step("a", "running", "research", "Explore"), step("b", "running", "review", "Check")],
    shells: [
      shell("research", "one"),
      shell("review", "two", "completed", {
        pullRequests: [{ url } as Shell["pullRequests"][number]],
      }),
      shell("build", "three"),
    ],
    working: [
      {
        kind: "workflow-run",
        key: "pr",
        code: "R1",
        runId: "follow",
        workflow: "guagua-pr-watch",
        workflowKind: "pr_watch",
        title: "PR #42",
        subtitle: null,
        detail: "checks",
        stepKind: "ci_checks",
        statusTone: "info",
        shadowMode: false,
        status: "waiting",
        updatedAt: "2026-12-23T02:00:00Z",
        subjectUrl: url,
      },
    ],
  });
  expect(groups.active[0]?.threads.map((s) => s.id)).toEqual(["research", "review", "build"]);
  expect(groups.active[0]?.steps).toHaveLength(3);
  expect(groups.active).toHaveLength(1);
  expect(groups.waiting).toEqual([]);
});

it("keeps a single running subscription through later runs without absorbing history", () => {
  const receipt = step("launch", "running", "build", "Fix");
  const resumed = {
    ...receipt,
    receipt: { ...receipt.receipt, requestedRunId: RunId.make("first") },
  };
  const previous = {
    ...resumed,
    id: "previous",
    receipt: { ...resumed.receipt, status: "completed" as const },
  };
  const input = { ...base, shells: [shell("build", "later")], tasks: [resumed, previous] };
  const groups = projectWork({
    ...input,
    working: [
      {
        kind: "child-thread",
        key: "child",
        code: "R1",
        title: "Fix",
        threadId: target.threadId,
        environmentId: env,
        updatedAt: "2026-12-23T00:00:00Z",
      },
    ],
  });
  expect(groups.active[0]?.steps).toEqual([resumed]);
  expect(groups.active).toHaveLength(1);
  const competing = projectWork({ ...input, tasks: [resumed, { ...resumed, id: "second" }] });
  expect(competing.active[0]?.steps).toEqual([]);
});

it("includes temporary research in progress without creating a ledger entry", () => {
  const research = step("temp", "running", "scratch", "Research");
  const groups = projectWork({ ...base, tasks: [research] });
  expect(groups.active.map((g) => g.key)).toEqual(["T12", "temp"]);
  expect(groups.active[1]?.todos).toEqual([]);
});

it("rolls the local completed view over at Monday midnight without changing the archive", () => {
  const log = [
    "- [x] T1 | 2026-12-27 | Sunday",
    "- [x] 2026-12-28 T2 | Work | Monday",
    "- [x] 2027-01-03 | T3 | New year",
    "- [x] T4 | 2027-01-04 | Next Monday",
    "- [x] T5 | Work | Undated",
  ].join("\n");
  const ids = (date: string) =>
    readCompletedGoals(log, localWorkWeek(new Date(date))).map((todo) => todo.id);
  expect(ids("2026-12-27T23:59:59.999")).toEqual(["T1"]);
  expect(ids("2026-12-28T00:00:00")).toEqual(["T3", "T2"]);
  expect(ids("2027-01-03T23:59:59.999")).toEqual(["T3", "T2"]);
  expect(ids("2027-01-04T00:00:00")).toEqual(["T4"]);
  expect(readCompletedGoals(log)).toHaveLength(5);
});

function runningChild(id: string) {
  return {
    kind: "child-thread" as const,
    key: "thread-working:" + id,
    code: "R1",
    threadId: ThreadId.make(id),
    environmentId: env,
    title: "Same title",
    updatedAt: "2026-12-30T11:09:00Z",
  };
}

function agentShell(id: string, parent: string, root = "build") {
  return shell(id, "live", "running", {
    lineage: {
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make(root),
    },
  });
}

it("keeps one active goal when an archived task reused the thread and two launches lag behind", () => {
  const title = "Comic";
  const tasks = [3, 5].map((ordinal) => {
    const task = step("send-" + ordinal, "running", "build", title);
    return { ...task, receipt: { ...task.receipt, requestedRunId: RunId.make("run-" + ordinal) } };
  });
  const todos = ["T471", "T472", "T473"].map((id, index) => ({
    ...target,
    id,
    title: index ? id : title,
    threadId: index ? null : target.threadId,
    ledger: { ...ledger, phase: "running" as const },
  }));
  const input = {
    ...base,
    todos,
    tasks,
    archive: [{ ...target, id: "T391" }],
    shells: [shell("build", "run-7")],
    working: [runningChild("build")],
  };
  for (const entries of [tasks, tasks.toReversed()]) {
    const groups = projectWork({ ...input, tasks: entries });
    expect(groups.active.map((goal) => goal.key)).toEqual(["T471", "T472", "T473"]);
    expect(groups.active[0]?.threads).toEqual(input.shells);
    expect(groups.done.map((goal) => goal.key)).toEqual(["T391"]);
    expect(sidebarTaskIndex({ ...input, tasks: entries }, 0).running).toBe(3);
  }
  expect(projectWork({ ...input, todos: [] }).active).toHaveLength(1);
});

it("keeps deep agents together through out-of-order delivery and a missing intermediate shell", () => {
  const shells = [
    shell("build", "live"),
    agentShell("a", "build"),
    agentShell("b", "a"),
    agentShell("c", "b"),
  ];
  const working = ["c", "b", "a", "build"].map(runningChild);
  const tasks = [
    step("nested", "running", "c", "Review"),
    step("main", "running", "build", "Build"),
  ];
  for (const directory of [shells, shells.toReversed(), shells.filter((s) => s.id !== "b")]) {
    for (const todos of [[], [target]]) {
      const groups = projectWork({ ...base, todos, shells: directory, working, tasks });
      expect(groups.active).toHaveLength(1);
      expect(groups.active[0]?.steps).toHaveLength(4);
    }
  }
  const groups = projectWork({
    ...base,
    shells,
    working,
    todos: [target, { ...target, id: "T13", threadId: ThreadId.make("b") }],
  });
  expect(groups.active.map((g) => [g.key, g.steps.length])).toEqual([
    ["T12", 2],
    ["T13", 2],
  ]);
});

it("keeps independent same-name siblings and remote executions separate and terminates cycles", () => {
  const remote = step("remote", "running", "a", "Same title");
  const shells = [
    agentShell("a", "parent", "parent"),
    agentShell("b", "parent", "parent"),
    agentShell("c", "d", "d"),
    agentShell("d", "c", "d"),
  ];
  const groups = projectWork({
    ...base,
    todos: [],
    shells,
    working: ["a", "b", "c", "d"].map(runningChild),
    tasks: [
      { ...remote, receipt: { ...remote.receipt, environmentId: EnvironmentId.make("remote") } },
    ],
  });
  expect(groups.active.map((g) => g.steps.length).sort()).toEqual([1, 1, 1, 2]);
});

it("keeps nested approvals and failures actionable when they share a running parent", () => {
  const review = step("approval", "approval_pending", "a", "Review");
  const failed = failure("failure", "b", "live");
  const shells = [
    shell("build", "live"),
    { ...agentShell("a", "build"), hasPendingApprovals: true },
    { ...agentShell("b", "a"), latestRun: shell("b", "live", "failed").latestRun },
  ];
  const orphan = { ...stuck, threadId: ThreadId.make("b") };
  const input = {
    ...base,
    shells,
    working: [runningChild("build")],
    tasks: [review, failed],
    orphans: [orphan],
  };
  const groups = projectWork(input);
  expect(groups.active).toEqual([]);
  expect(groups.decisions.map((goal) => goal.key)).toEqual(["T12"]);
  expect(groups.decisions[0]?.attention).toEqual([review, failed]);
  expect(groups.decisions[0]?.orphans).toEqual([orphan]);
  expect(groups.orphans).toEqual([]);
  expect(projectWork({ ...input, tasks: [], orphans: [] }).active.map((goal) => goal.key)).toEqual([
    "T12",
  ]);
});
