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
    workRequestsEnabled = false,
  ) => {
    const bridge = await startBridge({
      stateDir: root,
      root,
      uid: NodeOS.userInfo().uid,
      reads: { home: root, inspectionMs: 0, ...reads },
      ready: async () => true,
      workRequestsEnabled,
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
    return JSON.parse(reply) as Notice & { deliveryToken: string };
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

it("work request is default-off and authenticated intake cannot attest user authorization", async () => {
  const { open, send, notices } = fixture();
  const run = vi.fn(async () => snapshot);
  const input = {
    requestId: "work-one",
    projectScope: "z3-code",
    goal: "本地修改样例",
    allowedActions: ["isolated_code_and_test"],
    acceptanceCriteria: "假测试通过",
  };
  const off = await open({ run });
  expect(await send(input, "work_request")).toEqual({ error: "forbidden" });
  off.close();
  const on = await open({ run }, undefined, true);
  expect(await send(input, "work_request", "bad")).toEqual({ error: "unauthorized" });
  for (const extra of [
    { authorized: true },
    { ownerConsent: "approved" },
    { projectScope: "android-pr-review-bot" },
    { allowedActions: ["deploy"] },
    { allowedActions: ["isolated_code_and_test", "push"] },
    { goal: "字".repeat(501) },
    { acceptanceCriteria: "" },
  ])
    expect(await send({ ...input, ...extra }, "work_request")).toEqual({
      error: "invalid_request",
    });
  const receipt = await send(input, "work_request");
  expect(receipt).toMatchObject({
    status: "awaiting_owner_approval",
    deliveryToken: expect.any(String),
    workRequestId: expect.any(String),
  });
  expect(await send(input, "work_request")).toEqual(receipt);
  expect(await send({ ...input, goal: "改变目标" }, "work_request")).toEqual({
    error: "request_conflict",
  });
  expect(await send({ ...inspection, requestId: input.requestId })).toEqual({
    error: "request_conflict",
  });
  expect(await send({ requestId: input.requestId }, "status")).toEqual(receipt);
  expect(await send({ requestId: input.requestId }, "approve_work")).toEqual({
    error: "forbidden",
  });
  on.close();
  await open({ run }, undefined, true);
  expect(await send({ requestId: input.requestId }, "status")).toEqual(receipt);
  expect(await send(input, "work_request")).toEqual(receipt);
  expect(run).not.toHaveBeenCalled();
  expect(notices).toEqual([]);
});
