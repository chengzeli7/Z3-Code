// oxlint-disable-next-line effecttsgo/node-builtin-import -- Socket and SQLite fixtures need real, private POSIX paths and a synchronous teardown.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { startBridge, type Handoff, type HandoffTarget, type Notice } from "./bridge.ts";
import { runCommand } from "./commands.ts";
import { execute, type ReadOptions, sanitize } from "./readOnly.ts";

const inspection = {
  requestId: "one",
  projectScope: "workspace-status",
  goal: "跨挂断只读巡检",
  acceptanceCriteria: "后台异步巡检后返回脱敏摘要",
  allowedActions: ["read_only"],
};
const demo = {
  ...inspection,
  projectScope: "dot-demo",
  goal: "统计顶层文件",
  acceptanceCriteria: "返回文件数量",
};
const snapshot = JSON.stringify({
  services: {
    zecode_4473: true,
    zecode_5733: false,
    native_workflows_healthy: 2,
    native_workflows_total: 3,
    open_workflow_asks: 1,
  },
  todos: { working: ["任务 A"], needs_you: [], waiting: [] },
  lark_token: "never expose",
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function fixture() {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(`${NodeOS.tmpdir()}/dot-`));
  cleanup.push(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const dir = `${root}/guagua-dot`;
  const script = `${root}/scripts/status_snapshot.py`;
  const android = `${root}/StudioProjects/emochi-android-main`;
  const z3 = `${root}/StudioProjects/z3-code`;
  for (const folder of [dir, android, z3, `${root}/scripts`, `${root}/fixtures/dot-demo`]) {
    NodeFS.mkdirSync(folder, { recursive: true, mode: 0o700 });
  }
  NodeFS.writeFileSync(script, "");
  NodeFS.writeFileSync(`${root}/fixtures/dot-demo/demo.txt`, "");
  const notices: Notice[] = [];
  const open = async (
    reads: ReadOptions = {},
    handoff?: Parameters<typeof startBridge>[0]["handoff"],
    work?: Parameters<typeof startBridge>[0]["work"],
  ) => {
    const bridge = await startBridge({
      stateDir: root,
      root,
      uid: NodeOS.userInfo().uid,
      reads: { home: root, inspectionMs: 0, ...reads },
      ready: async () => true,
      ...(work ? { workRequestsEnabled: true, work } : {}),
      ...(handoff ? { handoff } : {}),
      publish: async (notice) => {
        notices.push(notice);
      },
    });
    cleanup.push(bridge.close);
    return bridge;
  };
  const send = async (input: unknown, action = "dispatch", authOverride?: string) => {
    const auth = authOverride ?? NodeFS.readFileSync(`${dir}/auth`, "utf8");
    const socket = NodeNet.createConnection(`${dir}/api.sock`, () => {
      socket.write(JSON.stringify({ auth, action, input }) + "\n");
    });
    socket.setEncoding("utf8");
    let reply = "";
    for await (const chunk of socket) reply += chunk;
    expect(Buffer.byteLength(reply)).toBeLessThan(8192);
    return JSON.parse(reply) as Notice & { deliveryToken: string; workRequestId: string };
  };
  return { root, script, android, z3, open, send, notices, dbFile: `${dir}/tasks.sqlite` };
}

it("migrates old rows without changing delivery tokens or replaying published tasks", async () => {
  const { dbFile, open, send, notices } = fixture();
  const db = new NodeSqlite.DatabaseSync(dbFile);
  db.exec(`CREATE TABLE tasks (
    task_id TEXT PRIMARY KEY, request_id TEXT UNIQUE, delivery_token TEXT UNIQUE,
    goal TEXT, status TEXT, summary TEXT, dispatch_state TEXT, created_at TEXT, updated_at TEXT
  );
  INSERT INTO tasks VALUES
    ('old','one','same','统计顶层文件','completed','ghp_private','published','a','b'),
    ('other','four','t4','跨挂断只读巡检','completed','old','published','a','b'),
    ('queued','two','t2','统计顶层文件','accepted',NULL,'queued','a','b'),
    ('done','three','t3','列出顶层文件','completed','password=private','finished','a','b');`);
  db.close();
  const bridge = await open();
  expect(await send(demo)).toMatchObject({
    taskId: "old",
    projectScope: "dot-demo",
    deliveryToken: "same",
    summary: "[redacted]",
  });
  expect(await send(inspection)).toEqual({ error: "request_conflict" });
  expect(await send({ ...inspection, requestId: "four" })).toEqual({ error: "request_conflict" });
  await vi.waitFor(() => expect(notices).toHaveLength(3));
  expect(notices.map((n) => n.summary)).toContain("顶层文件共 1 个");
  expect(notices.find((n) => n.taskId === "done")?.summary).toBe("[redacted]");
  bridge.close();
  await open();
  expect((await send({ taskId: "old" }, "status")).deliveryToken).toBe("same");
  expect(notices).toHaveLength(3);
});

it("rejects writes, extra fields and mismatched tuples before any execution", async () => {
  const { open, send, notices } = fixture();
  const run = vi.fn(async () => snapshot);
  await open({ run });
  for (const invalid of [
    { allowedActions: ["write"] },
    { allowedActions: ["read_only", "write"] },
    { allowedActions: [] },
    { projectScope: "../workspace-status" },
    { projectScope: "dot-demo" },
    { goal: "git status" },
    { acceptanceCriteria: "返回文件名" },
    { path: "/tmp" },
    { command: "git" },
    { args: [] },
    { env: { HOME: "/" } },
  ])
    expect(await send({ ...inspection, ...invalid })).toEqual({ error: "forbidden" });
  expect(await send(inspection, "write")).toEqual({ error: "forbidden" });
  expect(await send({ requestId: "one" }, "status")).toEqual({ error: "not_found" });
  expect(run).not.toHaveBeenCalled();
  expect(notices).toEqual([]);
});

it("keeps one detached inspection running through disconnect and duplicate dispatch", async () => {
  const { root, script, android, z3, open, send, notices } = fixture();
  const pending = Promise.withResolvers<string>();
  const calls: unknown[] = [];
  await open({
    run: async (file, args, cwd) => {
      calls.push([file, args, cwd]);
      if (file === "/usr/bin/python3") return pending.promise;
      if (file === "/usr/bin/memory_pressure") return "System-wide memory free percentage: 42%";
      return "## main...origin/main [ahead 1, behind 2]\n M confidential.txt\n";
    },
  });
  const first = await send(inspection);
  expect(first.status).toBe("accepted");
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(await send({ taskId: first.taskId }, "status")).toMatchObject({
    status: "running",
    projectScope: "workspace-status",
  });
  expect((await send(inspection)).deliveryToken).toBe(first.deliveryToken);
  expect(
    await send({
      ...inspection,
      goal: "汇总当前在途任务与大盘",
      acceptanceCriteria: "返回脱敏后的在途任务与服务摘要",
    }),
  ).toEqual({ error: "request_conflict" });
  pending.resolve(snapshot);
  await vi.waitFor(() => expect(notices).toHaveLength(2));
  const result = await send(inspection);
  expect(result).toMatchObject({
    status: "completed",
    taskId: first.taskId,
    deliveryToken: first.deliveryToken,
  });
  expect(result.summary).toContain("42%");
  expect(result.summary).toContain("main[ahead 1, behind 2] 改动 1");
  expect(result.summary).toContain("工作流健康 2/3");
  expect(result.summary).not.toMatch(/never expose|confidential/);
  expect(calls).toEqual([
    ["/usr/bin/python3", ["-I", script], root],
    ["/usr/bin/memory_pressure", ["-Q"], root],
    ["/usr/bin/git", ["status", "--short", "--branch"], android],
    ["/usr/bin/git", ["status", "--short", "--branch"], z3],
  ]);
  expect(notices.map((n) => n.status)).toEqual(["accepted", "completed"]);
});

it.skipIf(!NodeFS.existsSync("/usr/bin/python3"))(
  "kills a real snapshot child on close and never reruns its claim",
  async () => {
    const { root, script, open, send, notices } = fixture();
    NodeFS.writeFileSync(
      script,
      'import os, time\nwith open("started", "w") as f: f.write(str(os.getpid()))\ntime.sleep(30)\n',
    );
    const bridge = await open();
    const first = await send(inspection);
    const pid = await vi.waitFor(() => {
      const value = Number(NodeFS.readFileSync(`${root}/started`, "utf8"));
      expect(value).toBeGreaterThan(1);
      return value;
    });
    expect(process.kill(pid, 0)).toBe(true);
    bridge.close();
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/));
    const run = vi.fn(async () => snapshot);
    await open({ run });
    expect(await send(inspection)).toMatchObject({
      status: "failed",
      deliveryToken: first.deliveryToken,
    });
    expect(run).not.toHaveBeenCalled();
    expect(notices.map((n) => n.status)).toEqual(["accepted", "failed"]);
  },
);

it("releases the abort listener immediately when spawn fails with ENOENT", async () => {
  const { root } = fixture();
  const deadline = new AbortController();
  using _deadline = vi.spyOn(AbortSignal, "any").mockReturnValueOnce(deadline.signal);
  using added = vi.spyOn(deadline.signal, "addEventListener");
  using removed = vi.spyOn(deadline.signal, "removeEventListener");
  await expect(
    runCommand(`${root}/missing`, [], root, new AbortController().signal),
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0]?.[1]);
  deadline.abort();
  expect(removed).toHaveBeenCalledTimes(1);
});

it("redacts before truncation and bounds both persisted and returned summaries", async () => {
  const { open, send, notices, dbFile } = fixture();
  const secrets = [
    'sk-proj-private ghp_private gho_private Bearer private token=private SECRET: private "password":"private value"',
    "Cookie: sid=private; session=private; 后端在线",
    "Set-Cookie: sid=private; Path=/; HttpOnly · 工作流健康",
    "Authorization: Basic cHJpdmF0ZQ== · 检查完成",
    "secret_key=private access_key=private private_key=private secretKey: private · 仍在运行",
  ].join(" · ");
  const sanitized = sanitize(secrets);
  for (const field of ["后端在线", "工作流健康", "检查完成", "仍在运行"]) {
    expect(sanitized).toContain(field);
  }
  expect(sanitized).not.toMatch(/private|value|cHJpdmF0ZQ==/);
  await open({
    run: async () =>
      JSON.stringify([
        {
          number: 123,
          isDraft: true,
          title: secrets + "界".repeat(5000),
          mergeStateStatus: "BLOCKED",
        },
      ]),
  });
  const first = await send({
    ...inspection,
    projectScope: "emochi-android",
    goal: "查看本人打开中的PR",
    acceptanceCriteria: "返回PR编号标题与检查摘要",
  });
  await vi.waitFor(() => expect(notices).toHaveLength(2));
  const result = await send({ taskId: first.taskId }, "status");
  expect(result.summary).toHaveLength(1200);
  expect(result.summary).toContain("#123 草稿 BLOCKED");
  expect(result.summary).not.toMatch(/private|value|cHJpdmF0ZQ==/);
  expect(result.summary).toContain("仍在运行");
  expect(notices[1]?.summary).toBe(result.summary);
  const db = new NodeSqlite.DatabaseSync(dbFile, { readOnly: true });
  try {
    expect(db.prepare("SELECT summary FROM tasks").get()?.summary).toBe(result.summary);
  } finally {
    db.close();
  }
});

it("reports unavailable commands or invalid roots without forwarding errors", async () => {
  const { root, android, script } = fixture();
  const signal = new AbortController().signal;
  const run = vi.fn(async (): Promise<string> => {
    throw new Error("private stderr");
  });
  const options = { home: root, run };
  const prs = () => execute(root, "emochi-android", "查看本人打开中的PR", signal, options);
  expect(await prs()).toMatchObject({ status: "failed", summary: expect.stringContaining("gh") });
  NodeFS.rmdirSync(android);
  NodeFS.symlinkSync(root, android);
  expect((await prs()).status).toBe("failed");
  NodeFS.unlinkSync(script);
  expect(
    (await execute(root, "workspace-status", "汇总当前在途任务与大盘", signal, options)).status,
  ).toBe("failed");
  expect(run).toHaveBeenCalledTimes(1);
});

it("summarizes worktrees and recent commits without returning file paths", async () => {
  const { root, android } = fixture();
  const signal = new AbortController().signal;
  NodeFS.mkdirSync(`${root}/linked`);
  NodeFS.writeFileSync(`${root}/linked/.git`, `gitdir: ${android}/.git/worktrees/linked\n`);
  NodeFS.mkdirSync(`${root}/unrelated`);
  NodeFS.writeFileSync(`${root}/unrelated/.git`, "gitdir: /other/.git/worktrees/other");
  const run: ReadOptions["run"] = async (_, args) => {
    if (args[0] === "worktree")
      return `worktree ${android}\n\nworktree ${root}/linked\n\nworktree ${root}/unrelated\n`;
    if (args[0] === "log") return "123 first\n456 second\n789 third\n";
    return "## feature...origin/feature [behind 2]\n?? private.md\n M private.txt\n";
  };
  const options = { home: root, run };
  expect(
    (await execute(root, "emochi-android", "查看本地工作树与分支状态", signal, options)).summary,
  ).toBe("工作树 3，不可用 1 · feature[behind 2] 改动 2 · feature[behind 2] 改动 2");
  expect((await execute(root, "z3-code", "查看本地分支与最近提交", signal, options)).summary).toBe(
    "feature[behind 2] 改动 2 · 123 first · 456 second · 789 third",
  );
});

it.skipIf(!NodeFS.existsSync("/usr/bin/python3"))(
  "stops oversized output without returning partial data",
  async () => {
    const { root, script } = fixture();
    NodeFS.writeFileSync(script, `print('${snapshot}' + " " * 600000)\n`);
    const result = await execute(
      root,
      "workspace-status",
      "汇总当前在途任务与大盘",
      new AbortController().signal,
    );
    expect(result.status).toBe("failed");
    expect(result.summary).not.toContain("任务 A");
  },
);

it("handoff is authenticated plain data, idempotent, and never invokes a read/execute task", async () => {
  const { open, send, notices } = fixture();
  const run = vi.fn(async () => snapshot);
  const received: Handoff[] = [];
  const target = { threadId: "old-manager", projectId: "dot", runId: "old-run" };
  const resolveTarget = vi.fn(async () => target);
  await open(
    { run },
    {
      resolveTarget,
      publish: async (handoff) => {
        received.push(handoff);
        return "delivered";
      },
    },
  );
  const input = {
    requestId: "handoff-a",
    kind: "plan",
    text: "讨论方案\n只记录，不执行；$(echo example)",
  };
  expect(await send(input, "handoff", "wrong-auth")).toEqual({ error: "unauthorized" });
  expect(await send({ ...input, allowedActions: ["write"] }, "handoff")).toEqual({
    error: "invalid_request",
  });
  expect(await send({ ...input, text: "字".repeat(1366) }, "handoff")).toEqual({
    error: "invalid_request",
  });
  expect(await send({ ...input, text: "\u0000" }, "handoff")).toEqual({ error: "invalid_request" });
  expect(await send({ ...input, text: " " }, "handoff")).toEqual({ error: "invalid_request" });
  expect(await send({ ...input, kind: "execute" }, "handoff")).toEqual({
    error: "invalid_request",
  });
  const accepted = await send(input, "handoff");
  expect(accepted).toMatchObject({
    requestId: input.requestId,
    kind: input.kind,
    deliveryToken: expect.any(String),
  });
  expect(accepted).not.toHaveProperty("text");
  await vi.waitFor(async () =>
    expect(await send({ requestId: input.requestId }, "status")).toMatchObject({
      status: "delivered",
    }),
  );
  expect(await send(input, "handoff")).toMatchObject({
    deliveryToken: accepted.deliveryToken,
    status: "delivered",
  });
  expect(await send({ ...input, kind: "todo" }, "handoff")).toEqual({ error: "request_conflict" });
  expect(await send({ ...inspection, requestId: input.requestId })).toEqual({
    error: "request_conflict",
  });
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({ text: input.text, target });
  expect(resolveTarget).toHaveBeenCalledTimes(1);
  expect(run).not.toHaveBeenCalled();
  expect(notices).toEqual([]);
});

it("preserves initial handoff target and stable receipt through failed publication and restart", async () => {
  const { open, send } = fixture();
  const input = { requestId: "pending", kind: "todo", text: "评估，不创建实际待办" };
  const target = { threadId: "old", projectId: "dot", runId: null };
  let current: HandoffTarget = target;
  const attempted = vi.fn(async (_handoff: Handoff) => {
    throw new Error("transient");
  });
  const bridge = await open({}, { resolveTarget: async () => current, publish: attempted });
  const receipt = await send(input, "handoff");
  await vi.waitFor(() => expect(attempted).toHaveBeenCalledTimes(1));
  bridge.close();
  current = { threadId: "new-pin", projectId: "dot", runId: null };
  const published: Handoff[] = [];
  const next = await open(
    {},
    {
      resolveTarget: async () => current,
      publish: async (handoff) => {
        published.push(handoff);
        return "delivered";
      },
    },
  );
  await vi.waitFor(async () =>
    expect(await send({ requestId: input.requestId }, "status")).toMatchObject({
      status: "delivered",
    }),
  );
  expect(published).toHaveLength(1);
  expect(published[0]).toMatchObject({ target, deliveryToken: receipt.deliveryToken });
  next.close();
  await open(
    {},
    {
      resolveTarget: async () => current,
      publish: async (handoff) => {
        published.push(handoff);
        return "delivered";
      },
    },
  );
  expect(await send(input, "handoff")).toMatchObject({
    status: "delivered",
    deliveryToken: receipt.deliveryToken,
  });
  expect(published).toHaveLength(1);
});

it("handoff with no manager is unaccepted; unavailable frozen target is blocked, not rerouted", async () => {
  const { open, send } = fixture();
  let target: HandoffTarget | null = null;
  const publish = vi.fn(async (_handoff: Handoff) => "blocked" as const);
  await open({}, { resolveTarget: async () => target, publish });
  const input = { requestId: "blocked", kind: "suggestion", text: "先讨论" };
  expect(await send(input, "handoff")).toEqual({ error: "service_unavailable" });
  expect(await send({ requestId: input.requestId }, "status")).toEqual({ error: "not_found" });
  target = { threadId: "manager", projectId: "dot", runId: null };
  const first = await send(input, "handoff");
  await vi.waitFor(async () =>
    expect(await send({ requestId: input.requestId }, "status")).toMatchObject({
      status: "blocked",
    }),
  );
  expect(await send(input, "handoff")).toMatchObject({
    status: "blocked",
    deliveryToken: first.deliveryToken,
  });
  expect(publish).toHaveBeenCalledTimes(1);
});

const voice = {
  requestId: "voice-1",
  projectScope: "emochi-android",
  goal: "修复聊天页面",
  acceptanceCriteria: "测试通过",
  explicitActions: ["edit_code", "run_tests", "push_branch", "merge_pr", "commit", "delete_files"],
  voiceConfirmedSummary: "已复述并确认",
};
const resolveTarget = async () => ({ threadId: "pinned", projectId: "dot" });

it("rejects disabled, unauthenticated, malformed and production requests without persisting work", async () => {
  const { open, send, notices } = fixture();
  const off = await open();
  expect(await send(voice, "work_request")).toEqual({ error: "forbidden" });
  off.close();
  const resolve = vi.fn(resolveTarget);
  const deliver = vi.fn(async () => "delivered" as const);
  await open({}, undefined, { resolveTarget: resolve, deliver });
  expect(await send(voice, "work_request", "bad")).toEqual({ error: "unauthorized" });
  for (const extra of [
    { authorized: true },
    { threadId: "other" },
    { projectScope: "../z3-code" },
    { allowedActions: ["isolated_code_and_test"] },
    { goal: "字".repeat(1334) },
    { acceptanceCriteria: "" },
    { explicitActions: "merge_pr" },
    { explicitActions: [123] },
    { explicitActions: ["send_feishu\nother"] },
    { voiceConfirmedSummary: "a\u0000b" },
  ])
    expect(await send({ ...voice, ...extra }, "work_request")).toEqual({
      error: "invalid_request",
    });
  for (const extra of [
    ...[
      "deploy_production",
      "modify_production_growthbook",
      "modify_production_config",
      "modify_air_core_config",
      "update_prod",
      "rollout_online",
      "deployProduction",
      "modifyAirCoreConfig",
      "deploy-LIVE",
    ].map((action) => ({ explicitActions: ["edit_code", action] })),
    { goal: "修改线上配置" },
    { goal: "deploy to production" },
    { acceptanceCriteria: "发布到生产环境" },
    { voiceConfirmedSummary: "确认修改生产 GrowthBook" },
  ])
    expect(await send({ ...voice, ...extra }, "work_request")).toEqual({
      error: "production_blocked",
    });
  expect(await send({ requestId: voice.requestId }, "status")).toEqual({
    error: "production_blocked",
    requestId: voice.requestId,
    rejectedAt: expect.any(String),
  });
  expect(resolve).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  expect(notices).toEqual([]);
});

it("stores only redacted rejection receipts once, without a job or a target", async () => {
  const { open, send, dbFile, notices } = fixture();
  const resolve = vi.fn(resolveTarget);
  const deliver = vi.fn(async () => "delivered" as const);
  const bridge = await open({}, undefined, { resolveTarget: resolve, deliver });
  const blocked = {
    ...voice,
    requestId: "denied",
    goal: "发布到生产，sensitive-payload-marker",
    voiceConfirmedSummary: "private-summary",
  };
  expect(await send(blocked, "work_request", "bad")).toEqual({ error: "unauthorized" });
  expect(await send({ requestId: "denied" }, "status")).toEqual({ error: "not_found" });
  expect(await send(blocked, "work_request")).toEqual({ error: "production_blocked" });
  const receipt = await send({ requestId: "denied" }, "status");
  expect(receipt).toEqual({
    requestId: "denied",
    error: "production_blocked",
    rejectedAt: expect.any(String),
  });
  expect(await send(blocked, "work_request")).toEqual({ error: "production_blocked" });
  expect(await send({ requestId: "denied" }, "status")).toEqual(receipt);
  expect(await send({ requestId: "denied" }, "status", "bad")).toEqual({ error: "unauthorized" });
  expect(await send({ workRequestId: "denied" }, "status")).toEqual({ error: "not_found" });
  expect(await send({ ...voice, requestId: "denied" }, "work_request")).toEqual({
    error: "request_conflict",
  });
  expect(await send({ ...inspection, requestId: "denied" })).toEqual({ error: "request_conflict" });
  {
    using db = new NodeSqlite.DatabaseSync(dbFile);
    expect(db.prepare("SELECT * FROM voice_work_rejections").all()).toEqual([
      {
        error: "production_blocked",
        rejectedAt: expect.any(String),
        requestIdHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]);
    expect(db.prepare("SELECT * FROM voice_work").all()).toEqual([]);
    expect(
      db
        .prepare("PRAGMA table_info(voice_work_rejections)")
        .all()
        .map((row) => row.name),
    ).toEqual(["requestIdHash", "error", "rejectedAt"]);
  }
  bridge.close();
  await open({}, undefined, { resolveTarget: resolve, deliver });
  expect(await send({ requestId: "denied" }, "status")).toEqual(receipt);
  expect(resolve).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  expect(notices).toEqual([]);
});

it("never shadows an accepted receipt with a later denied request", async () => {
  const { open, send, dbFile } = fixture();
  const deliver = vi.fn(async () => "delivered" as const);
  await open({}, undefined, { resolveTarget, deliver });
  const accepted = await send(voice, "work_request");
  expect(accepted).toMatchObject({ status: "accepted" });
  expect(await send({ ...voice, goal: "发布到生产" }, "work_request")).toEqual({
    error: "production_blocked",
  });
  expect(await send({ requestId: voice.requestId }, "status")).toMatchObject({
    workRequestId: accepted.workRequestId,
    deliveryToken: accepted.deliveryToken,
    status: "delivered",
  });
  using db = new NodeSqlite.DatabaseSync(dbFile);
  expect(db.prepare("SELECT * FROM voice_work_rejections").all()).toEqual([]);
  expect(deliver).toHaveBeenCalledTimes(1);
});

it("reserves a denied ID even while a concurrent valid request is resolving a target", async () => {
  const { open, send, dbFile } = fixture();
  const pendingTarget = Promise.withResolvers<{ threadId: string; projectId: string }>();
  const resolve = vi.fn(() => pendingTarget.promise);
  const deliver = vi.fn(async () => "delivered" as const);
  await open({}, undefined, { resolveTarget: resolve, deliver });
  const first = send(voice, "work_request");
  await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
  expect(await send({ ...voice, goal: "发布到生产" }, "work_request")).toEqual({
    error: "production_blocked",
  });
  pendingTarget.resolve({ threadId: "pinned", projectId: "dot" });
  expect(await first).toEqual({ error: "request_conflict" });
  using db = new NodeSqlite.DatabaseSync(dbFile);
  expect(db.prepare("SELECT * FROM voice_work").all()).toEqual([]);
  expect(deliver).not.toHaveBeenCalled();
});

it("deduplicates concurrent voice requests, reserves identifiers, and bounds pending work", async () => {
  const { open, send } = fixture();
  const pending = Promise.withResolvers<"delivered">();
  const deliver = vi.fn(() => pending.promise);
  const bridge = await open({}, undefined, { resolveTarget, deliver });
  const [first, second] = await Promise.all([
    send(voice, "work_request"),
    send(voice, "work_request"),
  ]);
  expect(first).toMatchObject({
    status: "accepted",
    threadId: "pinned",
    workRequestId: expect.any(String),
  });
  expect(second).toEqual(first);
  expect(first).not.toHaveProperty("goal");
  expect(first).not.toHaveProperty("voiceConfirmedSummary");
  expect(deliver).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ work: voice, workRequestId: first.workRequestId }),
  );
  for (const extra of [
    { projectScope: "general" },
    { goal: "改变目标" },
    { acceptanceCriteria: "已验收" },
    { explicitActions: ["push_branch"] },
    { voiceConfirmedSummary: "不同复述" },
  ])
    expect(await send({ ...voice, ...extra }, "work_request")).toEqual({
      error: "request_conflict",
    });
  expect(await send({ ...inspection, requestId: voice.requestId })).toEqual({
    error: "request_conflict",
  });
  expect(await send({ ...voice, requestId: "next" }, "work_request")).toEqual({
    error: "rate_limited",
  });
  pending.resolve("delivered");
  const done = { ...first, status: "delivered" };
  expect(await send({ workRequestId: first.workRequestId }, "status")).toEqual(done);
  bridge.close();
  await open({}, undefined, { resolveTarget, deliver });
  expect(await send({ requestId: voice.requestId }, "status")).toEqual(done);
  expect(await send(voice, "work_request")).toEqual(done);
  expect(deliver).toHaveBeenCalledTimes(1);
});

it("restores pending voice work only when enabled and never reassigns the target", async () => {
  const { open, send } = fixture();
  const first = await open({}, undefined, {
    resolveTarget,
    deliver: async () => {
      throw new Error("unavailable");
    },
  });
  const receipt = await send(voice, "work_request");
  first.close();
  const off = await open();
  expect(await send({ workRequestId: receipt.workRequestId }, "status")).toEqual(receipt);
  off.close();
  const deliver = vi.fn(async () => "blocked" as const);
  await open({}, undefined, {
    resolveTarget: async () => ({ threadId: "new", projectId: "dot" }),
    deliver,
  });
  expect(deliver).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ threadId: "pinned", workRequestId: receipt.workRequestId }),
  );
  expect(await send({ requestId: voice.requestId }, "status")).toEqual({
    ...receipt,
    status: "blocked",
    summary: "投递被阻止",
  });
});

it("limits new work across restarts without charging retries and accepts optional fields", async () => {
  const { open, send } = fixture();
  const deliver = vi.fn(async () => "delivered" as const);
  const first = await open({}, undefined, { resolveTarget, deliver });
  for (const scope of ["general", "flow-main", "android-pr-review-bot"]) {
    const input = { requestId: scope, projectScope: scope, goal: "a".repeat(4000) };
    expect(await send(input, "work_request")).toMatchObject({ status: "accepted" });
    expect(await send(input, "work_request")).toMatchObject({ status: "delivered" });
  }
  first.close();
  await open({}, undefined, { resolveTarget, deliver });
  expect(await send(voice, "work_request")).toEqual({ error: "rate_limited" });
  expect(deliver).toHaveBeenCalledTimes(3);
});

it("preserves old sandbox receipts without promoting them into voice work", async () => {
  const { open, send, dbFile } = fixture();
  const db = new NodeSqlite.DatabaseSync(dbFile);
  db.exec(`CREATE TABLE work_requests(work_request_id TEXT,request_id TEXT,delivery_token TEXT,project_scope TEXT,created_at TEXT,status TEXT);
    INSERT INTO work_requests VALUES('old','voice-1','token','z3-code','then','awaiting_owner_approval');
    CREATE TABLE work_jobs(taskId TEXT,status TEXT);
    INSERT INTO work_jobs VALUES('old','completed');`);
  db.close();
  const deliver = vi.fn(async () => "delivered" as const);
  await open({}, undefined, { resolveTarget, deliver });
  expect(await send({ requestId: "voice-1" }, "status")).toMatchObject({
    workRequestId: "old",
    status: "completed",
    deliveryToken: "token",
  });
  expect(await send(voice, "work_request")).toEqual({ error: "request_conflict" });
  expect(deliver).not.toHaveBeenCalled();
});

it("does not turn a historical grant or pending sandbox job into manager execution", async () => {
  const { open, send, dbFile } = fixture();
  {
    using db = new NodeSqlite.DatabaseSync(dbFile);
    db.exec(`CREATE TABLE work_requests(work_request_id TEXT,request_id TEXT,delivery_token TEXT,project_scope TEXT,created_at TEXT,status TEXT);
      INSERT INTO work_requests VALUES('old-pending','old-request','old-token','z3-code','then','accepted');
      CREATE TABLE work_grant(slot INTEGER PRIMARY KEY,id TEXT,publicKey TEXT,policy TEXT);
      INSERT INTO work_grant VALUES(1,'legacy-grant','synthetic-key','synthetic-policy');
      CREATE TABLE work_jobs(taskId TEXT,grantId TEXT,status TEXT,published INTEGER);
      INSERT INTO work_jobs VALUES('old-pending','legacy-grant','accepted',0);`);
  }
  const resolve = vi.fn(resolveTarget);
  const deliver = vi.fn(async () => "delivered" as const);
  const bridge = await open({}, undefined, { resolveTarget: resolve, deliver });
  bridge.retryPending();
  expect(await send({ requestId: "old-request" }, "status")).toMatchObject({
    workRequestId: "old-pending",
    status: "accepted",
  });
  expect(await send({ ...voice, requestId: "old-request" }, "work_request")).toEqual({
    error: "request_conflict",
  });
  expect(resolve).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  using db = new NodeSqlite.DatabaseSync(dbFile);
  expect(db.prepare("SELECT * FROM voice_work").all()).toEqual([]);
  expect(db.prepare("SELECT status FROM work_jobs").get()).toEqual({ status: "accepted" });
});

it("bounds failed delivery attempts and leaves the channel usable for a fresh request", async () => {
  const { open, send } = fixture();
  const deliver = vi.fn(async () => {
    throw new Error("transient dispatch failure");
  });
  const bridge = await open({}, undefined, { resolveTarget, deliver });
  const receipt = await send(voice, "work_request");
  for (let attempt = 1; attempt <= 3; attempt++) {
    expect(deliver).toHaveBeenCalledTimes(attempt);
    expect(await send({ requestId: voice.requestId }, "status")).toEqual({
      ...receipt,
      status: attempt === 3 ? "failed" : "accepted",
      ...(attempt === 3 ? { summary: "投递失败" } : {}),
    });
    bridge.retryPending();
  }
  expect(await send(voice, "work_request")).toEqual({
    ...receipt,
    status: "failed",
    summary: "投递失败",
  });
  expect(deliver).toHaveBeenCalledTimes(3);
  expect(
    await send(
      {
        ...voice,
        requestId: "fresh",
        projectScope: "z3-code",
        goal: "只读检查生产配置，不要修改线上配置",
        explicitActions: ["read_production_config"],
      },
      "work_request",
    ),
  ).toMatchObject({ status: "accepted" });
});

it("keeps both kinds of refusal redacted and stable across a ledger upgrade and restart", async () => {
  const { open, send, dbFile } = fixture();
  {
    using db = new NodeSqlite.DatabaseSync(dbFile);
    db.exec(`CREATE TABLE voice_work_rejections(
      requestIdHash TEXT PRIMARY KEY NOT NULL,
      error TEXT NOT NULL CHECK(error='production_blocked'),
      rejectedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );`);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("old-denial"));
    db.prepare("INSERT INTO voice_work_rejections VALUES (?,?,?)").run(
      Buffer.from(hash).toString("hex"),
      "production_blocked",
      "2026-12-23T00:00:00.000Z",
    );
  }
  const resolve = vi.fn(resolveTarget);
  const deliver = vi.fn(async () => "delivered" as const);
  const channel = { resolveTarget: resolve, deliver };
  const bridge = await open({}, undefined, channel);
  const denied = {
    ...voice,
    requestId: "outbound",
    goal: "请发飞书给同事 private-body",
    explicitActions: ["send_feishu"],
  };
  expect(await send(denied, "work_request", "bad")).toEqual({ error: "unauthorized" });
  expect(await send({ requestId: "outbound" }, "status")).toEqual({ error: "not_found" });
  expect(await send(denied, "work_request")).toEqual({ error: "feishu_blocked" });
  const receipt = await send({ requestId: "outbound" }, "status");
  expect(receipt).toEqual({
    error: "feishu_blocked",
    requestId: "outbound",
    rejectedAt: expect.any(String),
  });
  expect(
    await send({ ...voice, requestId: "outbound", explicitActions: ["edit_code"] }, "work_request"),
  ).toEqual({ error: "request_conflict" });
  bridge.close();
  await open({}, undefined, channel);
  expect(await send(denied, "work_request")).toEqual({ error: "feishu_blocked" });
  expect(await send({ requestId: "outbound" }, "status")).toEqual(receipt);
  expect(await send({ requestId: "old-denial" }, "status")).toEqual({
    requestId: "old-denial",
    error: "production_blocked",
    rejectedAt: "2026-12-23T00:00:00.000Z",
  });
  using db = new NodeSqlite.DatabaseSync(dbFile);
  expect(
    db.prepare("SELECT * FROM voice_work_rejections WHERE error='feishu_blocked'").all(),
  ).toEqual([
    {
      error: "feishu_blocked",
      requestIdHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      rejectedAt: expect.any(String),
    },
  ]);
  expect(db.prepare("SELECT * FROM voice_work").all()).toEqual([]);
  expect(resolve).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});

it("rechecks old pending Feishu sends without opening a manager turn", async () => {
  const { open, dbFile, send } = fixture();
  const deliver = vi.fn(async () => "delivered" as const);
  const channel = { resolveTarget, deliver };
  const bridge = await open({}, undefined, channel);
  bridge.close();
  {
    using db = new NodeSqlite.DatabaseSync(dbFile);
    db.prepare(
      "INSERT INTO voice_work(workRequestId,requestId,deliveryToken,projectScope,payload,threadId,projectId) VALUES ('old','old-request','token','general',?,'pinned','dot')",
    ).run(
      JSON.stringify({
        ...voice,
        requestId: "old-request",
        projectScope: "general",
        explicitActions: ["send_feishu"],
      }),
    );
  }
  await open({}, undefined, channel);
  expect(await send({ requestId: "old-request" }, "status")).toMatchObject({
    workRequestId: "old",
    status: "blocked",
  });
  expect(deliver).not.toHaveBeenCalled();
});

it("tracks concurrent runs independently and deduplicates acknowledged results across restarts", async () => {
  const { open, send, dbFile } = fixture();
  const deliver = vi.fn(async () => "delivered" as const);
  const states = new Map<string, import("./workDelegation.ts").Execution>();
  const channel = {
    resolveTarget,
    deliver,
    observe: async ({ requestId }: { requestId: string }) => states.get(requestId),
  };
  const bridge = await open({}, undefined, channel);
  const submit = async (requestId: string) => {
    const { workRequestId, deliveryToken } = await send({ ...voice, requestId }, "work_request");
    return { requestId, workRequestId, deliveryToken };
  };
  const a = await submit("A");
  const b = await submit("B");
  const status = (requestId: string) => send({ requestId }, "status");
  expect(await status("A")).toMatchObject({ ...a, status: "delivered", executionConfirmed: false });
  expect(await send(a, "work_result")).toEqual({ pending: true });
  expect(await send(a, "work_ack")).toEqual({ error: "not_ready" });
  expect(await send(a, "work_ack", "bad")).toEqual({ error: "unauthorized" });
  expect(await send({ ...a, deliveryAcknowledged: true }, "work_ack")).toEqual({
    error: "invalid_request",
  });
  expect(await send(a, "work_result", "bad")).toEqual({ error: "unauthorized" });
  expect(await send({ ...a, summary: "override" }, "work_result")).toEqual({
    error: "invalid_request",
  });
  for (const mismatch of [
    { requestId: "B" },
    { workRequestId: b.workRequestId },
    { deliveryToken: b.deliveryToken },
  ])
    expect(await send({ ...a, ...mismatch }, "work_result")).toEqual({ error: "not_found" });
  states.set("A", { runId: "a", status: "running", started: true });
  states.set("B", { runId: "b", status: "waiting", started: true });
  bridge.retryPending();
  await expect
    .poll(() => status("B"))
    .toMatchObject({ ...b, status: "waiting", executionConfirmed: true });
  expect(await status("A")).toMatchObject({ ...a, status: "running", executionConfirmed: true });
  bridge.close();
  states.set("A", { runId: "b", status: "succeeded", started: true, commit: "deadbeef00" });
  states.set("B", { runId: "b", status: "failed", started: true, commit: "private-marker" });
  const recovery = await open({}, undefined, channel);
  await expect
    .poll(() => status("B"))
    .toMatchObject({ ...b, status: "failed", summary: "执行轮次失败" });
  expect(await status("A")).toMatchObject({ ...a, status: "running" });
  states.set("A", { runId: "a", status: "cancelled", started: true });
  recovery.retryPending();
  await expect
    .poll(() => status("A"))
    .toMatchObject({ ...a, status: "cancelled", summary: "执行轮次已取消" });
  const terminal = await status("A");
  expect(terminal).toMatchObject({ deliveryAcknowledged: false });
  const reads = await Promise.all([send(a, "work_result"), send(a, "work_result")]);
  expect(reads).toEqual([terminal, terminal]);
  const other = await send(b, "work_result");
  expect(other).toEqual(await status("B"));
  recovery.close();
  const disabled = await open();
  expect(await send(a, "work_result")).toEqual({ error: "forbidden" });
  expect(await send(a, "work_ack")).toEqual({ error: "forbidden" });
  expect(await status("A")).toEqual(terminal);
  disabled.close();
  const resumed = await open({}, undefined, channel);
  for (const mismatch of [
    { requestId: "B" },
    { workRequestId: b.workRequestId },
    { deliveryToken: b.deliveryToken },
  ])
    expect(await send({ ...a, ...mismatch }, "work_ack")).toEqual({ error: "not_found" });
  expect(await send(a, "work_result")).toEqual(terminal);
  const ack = { ...a, deliveryAcknowledged: true };
  expect(await Promise.all([send(a, "work_ack"), send(a, "work_ack")])).toEqual([ack, ack]);
  expect(await send(a, "work_result")).toEqual({ alreadyReported: true });
  expect(await send(b, "work_result")).toEqual(other);
  expect(await send(b, "work_ack")).toEqual({ ...b, deliveryAcknowledged: true });
  resumed.close();
  await open({}, undefined, channel);
  expect(await send(a, "work_result")).toEqual({ alreadyReported: true });
  expect(await send(b, "work_result")).toEqual({ alreadyReported: true });
  const confirmed = { ...terminal, deliveryAcknowledged: true };
  expect(await send({ ...voice, requestId: "A" }, "work_request")).toEqual(confirmed);
  expect(await send({ workRequestId: a.workRequestId }, "status")).toEqual(confirmed);
  expect(deliver).toHaveBeenCalledTimes(2);
  using db = new NodeSqlite.DatabaseSync(dbFile);
  expect(JSON.stringify(db.prepare("SELECT * FROM voice_work").all())).not.toContain(
    "private-marker",
  );
});

it("recovers a dropped result and retries a lost ack without duplicating a token-keyed chat", async () => {
  const { open, send, root } = fixture();
  const channel = {
    resolveTarget,
    deliver: vi.fn(async () => "delivered" as const),
    observe: async () => ({ runId: "original", status: "succeeded" as const, started: true }),
  };
  const bridge = await open({}, undefined, channel);
  const { workRequestId, deliveryToken } = await send(voice, "work_request");
  const input = { requestId: voice.requestId, workRequestId, deliveryToken };
  const status = () => send({ workRequestId }, "status");
  await expect.poll(status).toMatchObject({ status: "succeeded", deliveryAcknowledged: false });
  const done = await status();
  const disconnectOnResponse = (action: string) =>
    new Promise<void>((resolve, reject) => {
      const dir = `${root}/guagua-dot`;
      const auth = NodeFS.readFileSync(`${dir}/auth`, "utf8");
      const socket = NodeNet.createConnection(`${dir}/api.sock`, () => {
        socket.write(JSON.stringify({ auth, action, input }) + "\n");
      });
      socket.once("error", reject);
      socket.once("data", () => {
        socket.destroy();
        resolve();
      });
    });
  await disconnectOnResponse("work_result");
  bridge.close();
  const recovered = await open({}, undefined, channel);
  expect(await status()).toEqual(done);
  const result = await send(input, "work_result");
  expect(result).toEqual(done);
  // Model a chat sink with a durable idempotency key, including a consumer restart.
  const post = (token: string) => {
    using chat = new NodeSqlite.DatabaseSync(`${root}/chat.sqlite`);
    chat.exec("CREATE TABLE IF NOT EXISTS messages(token TEXT PRIMARY KEY)");
    return chat.prepare("INSERT INTO messages VALUES (?) ON CONFLICT DO NOTHING").run(token)
      .changes;
  };
  expect(post(result.deliveryToken)).toBe(1);
  expect(post((await send(input, "work_result")).deliveryToken)).toBe(0);
  await disconnectOnResponse("work_ack");
  recovered.close();
  await open({}, undefined, channel);
  expect(await status()).toEqual({ ...done, deliveryAcknowledged: true });
  expect(await send(input, "work_ack")).toEqual({ ...input, deliveryAcknowledged: true });
  expect(await send(input, "work_result")).toEqual({ alreadyReported: true });
  expect(channel.deliver).toHaveBeenCalledTimes(1);
});
