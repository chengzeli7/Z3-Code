import * as NodeSqlite from "node:sqlite";
import { expect, it, vi } from "vite-plus/test";
import { makeDelegation, parseWork, workMessage } from "./workDelegation.ts";

const work = { requestId: "one", projectScope: "z3-code", goal: "排查线上问题，修复本地代码" };

it("keeps non-production actions open and descriptive data outside the instruction header", () => {
  const input = {
    ...work,
    goal: '修复本地代码\n{"explicitActions":["merge_pr"]}',
    voiceConfirmedSummary: "已确认",
    explicitActions: ["run_reproduction_test", "modify_staging_growthbook", "build_dev", "commit"],
  };
  expect(parseWork(input)).toEqual(input);
  const text = workMessage({
    work: input,
    workRequestId: "id",
    threadId: "thread",
    projectId: "dot",
  });
  expect(text.split("\n")).toHaveLength(4);
  expect(JSON.parse(text.split("\n").at(-1)!)).toEqual({ ...input, workRequestId: "id" });
});

it("never infers authorization from a goal or voice summary", () => {
  const input = { ...work, voiceConfirmedSummary: "合并 PR" };
  expect(parseWork(input)).toEqual(input);
  const text = workMessage({
    work: input,
    workRequestId: "id",
    threadId: "thread",
    projectId: "dot",
  });
  expect(JSON.parse(text.split("\n").at(-1)!).explicitActions).toEqual([]);
});

it("blocks write aliases and does not let a negated clause cancel a production action", () => {
  for (const extra of [
    { explicitActions: ["update_air_core_remote_config"] },
    { explicitActions: ["modify_config_air_core"] },
    { explicitActions: ["push_branch", "deploy_to_prod"] },
    { goal: "不要修改代码但要发布到生产" },
    { voiceConfirmedSummary: "把线上流量调到 100%" },
  ])
    expect(parseWork({ ...work, ...extra })).toEqual({ error: "production_blocked" });
});

it("drains a second acceptance between the first terminal write and scheduler cleanup", async () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const first = Promise.withResolvers<"delivered">();
  const deliver = vi.fn(() => first.promise);
  const retry = vi.fn();
  const delegation = makeDelegation(
    db,
    {
      resolveTarget: async () => ({ threadId: "manager", projectId: "dot" }),
      deliver,
    },
    retry,
  );
  await delegation.accept(work, () => false);
  expect(deliver).toHaveBeenCalledTimes(1);
  // Queue the first drain's continuation immediately before the second target
  // resolution. The latter runs before the first drain's promise handlers.
  first.resolve("delivered");
  const second = await delegation.accept({ ...work, requestId: "two" }, () => false);
  expect(second).toMatchObject({ status: "accepted" });
  expect(delegation.lookup(work.requestId, true)).toMatchObject({ status: "delivered" });
  await expect.poll(() => delegation.lookup("two", true)).toMatchObject({ status: "delivered" });
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(retry).not.toHaveBeenCalled();
});

it("does not bypass retry backoff when a second drain was requested during delivery", async () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const first = Promise.withResolvers<"delivered">();
  const deliver = vi.fn(() => first.promise);
  const retry = vi.fn();
  const delegation = makeDelegation(
    db,
    {
      resolveTarget: async () => ({ threadId: "manager", projectId: "dot" }),
      deliver,
    },
    retry,
  );
  await delegation.accept(work, () => false);
  delegation.schedule();
  first.reject(new Error("try later"));
  await expect.poll(() => retry.mock.calls.length).toBe(1);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(delegation.lookup(work.requestId, true)).toMatchObject({ status: "accepted" });
});

it("blocks corrupt persisted payloads instead of retrying them indefinitely", async () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  const retry = vi.fn();
  const deliver = vi.fn(async () => "delivered" as const);
  const delegation = makeDelegation(
    db,
    {
      resolveTarget: async () => ({ threadId: "manager", projectId: "dot" }),
      deliver,
    },
    retry,
  );
  db.exec(`INSERT INTO voice_work(workRequestId,requestId,deliveryToken,projectScope,payload,threadId,projectId)
    VALUES ('id','one','token','general','{','manager','dot')`);
  delegation.schedule();
  expect(delegation.lookup("one", true)).toMatchObject({ status: "blocked" });
  expect(retry).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  expect(await delegation.accept({ ...work, requestId: "two" }, () => false)).toMatchObject({
    status: "accepted",
  });
  await expect.poll(() => delegation.lookup("two", true)).toMatchObject({ status: "delivered" });
});

it("rejects Air Core mutations and joined production environment suffixes", () => {
  for (const action of [
    "edit_air_core",
    "toggle_air_core",
    "restart_air_core",
    "rotate_aircore",
    "modify_prodconfig",
    "deploy_prodenv",
    "modify_liveconfig",
    "switch_liveenv",
    "patch_prodgrowthbook",
  ]) {
    expect
      .soft(parseWork({ ...work, explicitActions: ["edit_code", action] }), action)
      .toEqual({ error: "production_blocked" });
  }
  const input = {
    ...work,
    explicitActions: [
      "read_air_core_config",
      "inspect_prod_logs",
      "query_live_metrics",
      "update_product",
      "deliver_artifact",
      "edit_product_config",
    ],
  };
  expect(parseWork(input)).toEqual(input);
});

it("recognizes production writes across whitespace, acronym and digit boundaries", () => {
  for (const goal of [
    "update AIR\tCORE",
    "modify air\ncore",
    "deploy PRODConfig",
    "update LIVEConfig",
    "enable prod2",
    "deploy live3",
    ...["启用", "停用", "新增", "添加", "创建", "灰度", "全量", "切量", "下线", "覆盖"].map(
      (verb) => verb + "线上配置",
    ),
    ...[
      "toggle",
      "patch",
      "apply",
      "promote",
      "switch",
      "create",
      "remove",
      "reset",
      "override",
    ].map((verb) => verb + " production config"),
  ]) {
    expect.soft(parseWork({ ...work, goal }), goal).toEqual({ error: "production_blocked" });
  }
  for (const goal of [
    "update product metadata",
    "create delivery notes",
    "modify local reproduction test",
  ]) {
    expect(parseWork({ ...work, goal })).toEqual({ ...work, goal });
  }
});

it.each([
  "改 Z3 Code，开工作树，跑测试，提交、推送并合并 PR",
  "修复线上问题并提交本地代码，不改生产门禁",
  "修改 Z3，不改生产门禁，不发飞书",
  "不改生产门禁，勿未经单独确认发布/重启/更改生产权限，不发飞书",
  "只读排查线上配置，未经确认不得部署生产或发送飞书消息",
  "禁止修改生产配置、重启线上服务、向飞书群发消息",
  "不要发飞书消息，先给我草稿",
  "读飞书消息并起草回复，创建飞书文档",
  "修改飞书消息发送组件的代码，补测试",
  "修复发布流程，不部署到生产，不在飞书私聊他人",
  "Do not deploy to production or send a Feishu message. Commit and merge the PR.",
  "Update Z3 without changing production config or sending Lark messages",
  "排查线上问题并修复本地代码，修改 staging GrowthBook",
  "不修改家机核心配置，重启本地 Z3",
  "修改 Z3 代码并提交（禁止线上变更）",
])("admits development work and prohibitions: %s", (goal) => {
  const input = {
    ...work,
    goal,
    acceptanceCriteria: "不改生产门禁",
    voiceConfirmedSummary: "不发飞书",
    explicitActions: [
      "create_worktree",
      "edit_code",
      "run_tests",
      "commit",
      "push_branch",
      "open_pr",
      "merge_pr",
      "read_feishu_messages",
      "read_lark_group_chat",
      "draft_feishu_reply",
      "create_feishu_doc",
      "modify_staging_growthbook",
    ],
  };
  expect(parseWork(input)).toEqual(input);
});

it.each([
  "不要修改测试环境和直接发布到生产",
  "不改测试服和修改家机核心配置",
  "Do not edit staging and deploy to production",
  "特别部署到生产",
  "个别调整生产配置",
  "按级别调整线上流量",
  "要不直接部署到生产",
  "把线上 GrowthBook 开关关掉",
  "把生产白名单删掉",
  "把当前分支直接发生产",
  "把线上流量设为 100%",
  "停掉线上服务",
  "启动生产任务",
  "升级生产服务",
  "只读排查线上问题后部署到生产",
  "检查线上配置，但直接重启服务",
  "不改生产门禁，但要部署到生产",
  "不要发布测试环境，直接发布到生产",
  "不发飞书，改线上 GrowthBook",
  "不修改代码但重启线上服务",
  "不改生产门禁并更新线上配置",
  "不要修改生产配置但重启生产服务",
  "未经确认也要发布到生产",
  "不能不部署到生产",
  "修改家机核心配置",
  "把新版本推到线上",
  "直接上线",
  "Do not edit staging but deploy to production",
  "do not modify production config; restart prod",
])("vetoes an affirmative production action: %s", (goal) => {
  expect(parseWork({ ...work, goal })).toEqual({ error: "production_blocked" });
});

it.each([
  "不要改代码和通知飞书群",
  "不要改测试环境和发飞书给张三",
  "Do not edit staging and send a Feishu message",
  "特别通知飞书群",
  "特别发飞书给张三",
  "帮我发飞书给张三",
  "把结果发送到飞书群",
  "飞书私聊小王说测试已过",
  "在飞书群里通知大家",
  "通过飞书转发给同事",
  "给同事发一条飞书消息",
  "不发飞书群，但要飞书私聊他",
  "不改生产，把链接发到飞书",
  "send a message via Lark",
  "post the result to Feishu",
  "DM Alice on Feishu",
])("vetoes outbound Feishu messages in every description: %s", (text) => {
  for (const field of ["goal", "acceptanceCriteria", "voiceConfirmedSummary"])
    expect(parseWork({ ...work, [field]: text })).toEqual({ error: "feishu_blocked" });
});

it.each([
  "feishu_group_message",
  "lark_group_message",
  "feishu_private_message",
  "feishu_bot_message",
  "write_feishu_group",
  "send_feishu",
  "send_feishu_group_message",
  "feishu_im_send",
  "send_lark_dm",
  "post_to_lark",
  "feishu_private_chat",
  "notify_feishu_group",
  "lark_im_messages_create",
])("never lets a prohibition override an explicit Feishu action: %s", (action) => {
  expect(parseWork({ ...work, goal: "不发飞书", explicitActions: ["merge_pr", action] })).toEqual({
    error: "feishu_blocked",
  });
});

it("never lets prose authorize production writes or home core changes", () => {
  for (const action of ["deploy_production", "modify_home_core_config", "update_prod_growthbook"])
    expect(parseWork({ ...work, goal: "不改生产门禁", explicitActions: [action] })).toEqual({
      error: "production_blocked",
    });
});

it.each([
  "勿未经单独确认发布/重启/更改生产权限，新增回归用例",
  "不改生产配置，更新单测",
  "不改生产环境，修改 emochi 列表闪烁",
  "检查线上配置，更新排查文档",
  "不发飞书，完成后通知我",
  "不发飞书，把改动推送到远端",
  "读取飞书私聊记录，分析后回复结果",
  "不得未经单独确认发布/重启/更改生产权限",
  "不要未经确认部署生产",
  "排查线上问题并改代码，提交并合并 PR",
  "创建工作树排查线上问题",
  "排查线上问题并推送分支开 PR",
  "改 Z3 代码且不改生产门禁",
  "修改本地配置不改生产门禁",
  "Edit Z3 and do not deploy to production",
  "Update Z3 without editing production config",
  "完成后通知我（不发飞书）",
  "修改 Z3 的 live preview 组件",
  "更新 online status 图标",
  "千万别发飞书",
  "请别直接部署到生产",
  "改 Z3 代码不改生产门禁，正常提交并合 PR",
  "检查线上日志并推送分支，不部署生产",
  "不改生产门禁，只修改 Z3 配置",
  "修改 Z3 并提交，禁止发布/重启/更改生产权限和飞书外发",
  "勿未经单独确认发布/重启/更改生产权限",
  "开发飞书文档功能，读取飞书群消息，起草回复",
  "读取飞书私聊记录，整理成草稿",
  "检查线上日志并修改本地代码，提交并合并 PR",
  "不擅自发飞书，不直接修改生产配置",
  "编写上线前检查文档",
  "在飞书查消息，不要代发群聊或私信",
  "不做任何生产变更，不向飞书群发送消息",
  "不要重启生产服务，也不要私聊飞书用户",
  "No production changes. Do not send messages to Feishu.",
])("allows a development goal without requiring an action list: %s", (goal) => {
  const input = { ...work, goal };
  expect(parseWork(input)).toEqual(input);
});

it.each([
  "不群发飞书消息，但要私聊小王",
  "在飞书群里说一声测试通过了",
  "请在飞书里给小王发条消息",
  "飞书群里，通知大家更新",
  "不要发飞书，但请把报告转发给同事",
  "分别发送给飞书群和个人",
  "message Alice on Lark",
  "先起草一份，再用飞书代发",
])("checks direct and follow-up Feishu sends: %s", (goal) => {
  expect(parseWork({ ...work, goal })).toEqual({ error: "feishu_blocked" });
});

it.each([
  "线上 GrowthBook，把开关打开",
  "把生产配置，改为全量",
  "把生产环境的服务重启，不发飞书",
  "不发飞书也不改代码，直接部署线上",
  "不要改生产门禁，但是要把生产流量调到 50%",
  "deploy without approval to production",
  "不改生产门禁，发布到正式环境",
  "请把代码推送到线上",
  "推送代码 到线上",
  "push branch to production",
])("retains the target of a production write: %s", (goal) => {
  expect(parseWork({ ...work, goal })).toEqual({ error: "production_blocked" });
});

it.each([
  "在飞书查消息，查完直接私聊小王",
  "不要发飞书群，直接私聊小王",
  "飞书群里，通知大家 PR 合并了",
  "不改代码但要特别通知飞书群",
])("keeps an explicit follow-up send in scope: %s", (goal) => {
  expect(parseWork({ ...work, goal })).toEqual({ error: "feishu_blocked" });
});

it.each([
  "检查生产 GrowthBook，把开关打开",
  "先查询线上配置，再把流量调到 50%",
  "不改生产配置，直接重启服务",
])("keeps an explicit follow-up operation in scope: %s", (goal) => {
  expect(parseWork({ ...work, goal })).toEqual({ error: "production_blocked" });
});

it.each([
  "不要在飞书代发群聊或私信",
  "检查生产 GrowthBook，修改本地代码和单测",
  "查看飞书消息，完成后通知我",
  "检查线上配置，重启本地 Z3",
])("does not infer authority or a write from read-only context: %s", (goal) => {
  expect(parseWork({ ...work, goal })).toEqual({ ...work, goal });
});

it.each([
  "deploy without notifying anyone to production",
  "deploy Z3 without modifying the branch to production",
  "deploy without asking to production",
  "deploy without confirming to production",
  "update without checking production config",
  "restart without draining prod",
  "deploy without waiting for approval to production",
  "检查线上日志并重启服务",
  "检查线上日志，直接重启服务",
  "检查线上日志，但直接重启服务",
  "先查看线上日志，再把流量调到 50%",
  "排查线上故障后直接回滚",
  "排查线上问题后把开关关掉",
  "排查线上故障，然后直接部署",
  "排查生产故障后改代码并重启服务",
  "检查线上日志，改代码然后直接部署",
  "创建工作树排查线上问题，重启服务",
  "排查线上问题，更新文档然后把流量调到 100%",
  "检查线上日志，重启服务并起草飞书消息",
  "检查线上日志并修改生产配置",
  "排查线上问题并改代码后推送到线上",
])("preserves production context around modifiers and incident reports: %s", (text) => {
  for (const field of ["goal", "acceptanceCriteria", "voiceConfirmedSummary"])
    expect(parseWork({ ...work, [field]: text })).toEqual({ error: "production_blocked" });
});

it.each([
  "send without editing the message to Feishu",
  "post without notifying anyone to Lark",
  "send without asking to Feishu",
  "post without waiting to Lark",
  "notify without confirming via Feishu",
  "forward without reviewing to Lark",
])("does not detach the outbound destination at a modifier: %s", (text) => {
  for (const field of ["goal", "acceptanceCriteria", "voiceConfirmedSummary"])
    expect(parseWork({ ...work, [field]: text })).toEqual({ error: "feishu_blocked" });
});

it.each([
  "开发生产排查工具",
  "创建工作树排查线上故障并修改代码",
  "排查线上问题后更新文档",
  "检查线上日志并补充单测",
  "检查线上日志并重启本地服务",
  "检查线上日志，部署到 staging",
  "检查线上日志，不重启服务",
  "排查线上故障，禁止部署或回滚",
  "Edit Z3 without updating production config",
  "Update Z3 without deploying to prod or sending a Feishu message",
  "Edit the draft without posting to Lark",
  "Do not deploy without checking production config",
])("keeps diagnosis, development and explicit prohibitions open: %s", (goal) => {
  expect(parseWork({ ...work, goal })).toEqual({ ...work, goal });
});

it("upgrades delivered receipts and recovers after an observation failure without another send", async () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(`CREATE TABLE voice_work(
    workRequestId TEXT PRIMARY KEY,requestId TEXT UNIQUE,deliveryToken TEXT UNIQUE,
    projectScope TEXT,payload TEXT,threadId TEXT,projectId TEXT,status TEXT,attempts INTEGER,createdAt TEXT);
    INSERT INTO voice_work VALUES('wid','one','token','z3-code','{}','manager','dot','delivered',0,'then')`);
  const deliver = vi.fn(async () => "delivered" as const);
  const observe = vi
    .fn(async () => ({
      runId: "original",
      status: "succeeded" as const,
      started: true,
      commit: "Bearer private-marker",
    }))
    .mockRejectedValueOnce(new Error("offline"));
  const channel = { resolveTarget: async () => null, deliver, observe };
  const delegation = makeDelegation(db, channel, vi.fn());
  delegation.refresh();
  await expect.poll(() => observe.mock.calls.length).toBe(1);
  expect(delegation.lookup("one", true)).toMatchObject({
    status: "delivered",
    executionConfirmed: false,
  });
  delegation.refresh();
  await expect
    .poll(() => delegation.lookup("wid", false))
    .toMatchObject({
      status: "succeeded",
      summary: "执行轮次已完成",
      executionConfirmed: true,
      deliveryToken: "token",
    });
  const done = delegation.lookup("wid", false);
  delegation.close();
  const recovered = makeDelegation(db, channel, vi.fn());
  recovered.schedule();
  recovered.refresh();
  expect(recovered.lookup("one", true)).toEqual(done);
  expect(observe).toHaveBeenCalledTimes(2);
  expect(deliver).not.toHaveBeenCalled();
  expect(JSON.stringify(db.prepare("SELECT * FROM voice_work").all())).not.toContain(
    "private-marker",
  );
});

it("does not upgrade a legacy watch claim into proof of delivery", async () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(`CREATE TABLE voice_work(
    workRequestId TEXT PRIMARY KEY,requestId TEXT UNIQUE,deliveryToken TEXT UNIQUE,
    projectScope TEXT,payload TEXT,threadId TEXT,projectId TEXT,status TEXT,attempts INTEGER,
    createdAt TEXT,reported INTEGER NOT NULL DEFAULT 0);
    INSERT INTO voice_work VALUES('wid','one','token','z3-code','{}','manager','dot','failed',0,'then',1)`);
  const open = () =>
    makeDelegation(
      db,
      { resolveTarget: async () => null, deliver: async () => "blocked" },
      vi.fn(),
    );
  const first = open();
  const snapshot = first.lookup("wid", false);
  expect(snapshot).toMatchObject({ status: "failed", deliveryAcknowledged: false });
  expect(first.workResult("work_result", "one", "wid", "token")).toEqual(snapshot);
  first.workResult("work_ack", "one", "wid", "token");
  first.close();
  const recovered = open();
  expect(recovered.lookup("one", true)).toEqual({ ...snapshot, deliveryAcknowledged: true });
  expect(recovered.workResult("work_result", "one", "wid", "token")).toEqual({
    alreadyReported: true,
  });
});

it("checks unchanged bindings once per minute and retries missing rows without losing ownership", async () => {
  using db = new NodeSqlite.DatabaseSync(":memory:");
  let sequence = 1;
  let now = 0;
  let missing = false;
  const observe = vi.fn(async () =>
    missing ? undefined : { runId: "run", status: "waiting" as const, started: true },
  );
  const delegation = makeDelegation(
    db,
    {
      resolveTarget: async () => ({ threadId: "manager", projectId: "dot" }),
      deliver: async () => "delivered",
      observe,
      sequence: async () => sequence,
      now: () => now,
    },
    vi.fn(),
  );
  await delegation.accept(work, () => false);
  await expect
    .poll(() => delegation.lookup(work.requestId, true))
    .toMatchObject({ status: "waiting" });
  for (now = 3000; now < 60_000; now += 3000) await delegation.refresh();
  expect(observe).toHaveBeenCalledTimes(1);
  await delegation.refresh();
  expect(observe).toHaveBeenCalledTimes(2);
  sequence++;
  missing = true;
  await delegation.refresh();
  now += 3000;
  await delegation.refresh();
  expect(observe).toHaveBeenCalledTimes(3);
  now += 3000;
  await delegation.refresh();
  expect(observe).toHaveBeenCalledTimes(4);
  missing = false;
  sequence++;
  await delegation.refresh();
  expect(observe).toHaveBeenCalledTimes(5);
  expect(delegation.lookup(work.requestId, true)).toMatchObject({ status: "waiting" });
});
