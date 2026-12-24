// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exercise the installed executable contract with real stdin, exit codes and disconnects.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The bridge needs a short, private POSIX socket path.
import * as NodeFS from "node:fs";
import { afterEach, expect, it } from "vite-plus/test";
import { startBridge } from "../src/guaguaDot/bridge.ts";
import type { Delivery, WorkChannel } from "../src/guaguaDot/workDelegation.ts";

const work = {
  requestId: "voice:1",
  projectScope: "z3-code",
  goal: "修复本地问题",
  acceptanceCriteria: "测试通过",
  explicitActions: ["edit_code", "run_tests"],
  voiceConfirmedSummary: "确认修复并测试",
};
const target = { threadId: "manager", projectId: "dot" };
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function fixture() {
  const home = NodeFS.mkdtempSync("/tmp/dot-cli-");
  cleanup.push(() => NodeFS.rmSync(home, { recursive: true, force: true }));
  const open = async (channel: WorkChannel) => {
    const bridge = await startBridge({
      root: home,
      stateDir: `${home}/.z3-code/userdata`,
      uid: NodeFS.statSync(home).uid,
      ready: async () => true,
      publish: async () => {},
      handoff: {
        resolveTarget: async () => ({ ...target, runId: null }),
        publish: async () => "delivered",
      },
      workRequestsEnabled: true,
      work: channel,
    });
    cleanup.push(bridge.close);
    return bridge;
  };

  function launch(action: string, input: unknown) {
    const child = NodeChildProcess.spawn(`${import.meta.dirname}/guagua-dot`, [action], {
      env: { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    const result = new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve({ code, stdout, stderr }));
      },
    );
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
    return { child, result };
  }

  async function cli(action: string, input: unknown) {
    const { code, stdout, stderr } = await launch(action, input).result;
    expect(stderr).toBe("");
    const reply = JSON.parse(stdout) as Record<string, unknown>;
    expect(code).toBe("error" in reply ? 2 : 0);
    return reply;
  }
  return { open, cli, launch };
}

it("rejects invalid inputs before accessing the bridge", async () => {
  const { cli } = fixture();
  for (const bad of [
    { ...work, auth: "override" },
    { ...work, threadId: "override" },
    { ...work, projectScope: "../general" },
    { ...work, goal: "字".repeat(1334) },
    { ...work, voiceConfirmedSummary: "hidden\u200b" },
    { ...work, acceptanceCriteria: null },
    { ...work, explicitActions: "edit_code" },
    { ...work, explicitActions: ["run_tests; echo"] },
    { ...work, explicitActions: Array<string>(33).fill("run_tests") },
    `{"requestId":"other",${JSON.stringify(work).slice(1)}`,
  ]) {
    expect(await cli("work_request", bad)).toEqual({ error: "invalid_request" });
  }
  for (const bad of [{}, { requestId: "a", workRequestId: "b" }, { workRequestId: " " }]) {
    expect(await cli("status", bad)).toEqual({ error: "invalid_request" });
  }
  expect(await cli("work_request", work)).toEqual({ error: "offline" });
});

it("matches both receipt keys, preserves actions, and reports delivery without claiming execution", async () => {
  const { open, cli } = fixture();
  const deliveries: Delivery[] = [];
  const gate = Promise.withResolvers<"delivered">();
  await open({
    resolveTarget: async () => target,
    deliver: async (delivery) => {
      deliveries.push(delivery);
      return gate.promise;
    },
  });
  const input = {
    ...work,
    goal: "字".repeat(1333),
    acceptanceCriteria: "a".repeat(2000),
    voiceConfirmedSummary: "b".repeat(2000),
    explicitActions: Array<string>(32).fill("run_tests"),
  };
  const accepted = await cli("work_request", input);
  const byWork = { workRequestId: accepted.workRequestId };
  const byRequest = { requestId: work.requestId };
  expect(accepted).toMatchObject({ ...byRequest, status: "accepted", threadId: target.threadId });
  expect(accepted).not.toHaveProperty("auth");
  expect(accepted).not.toHaveProperty("goal");
  expect(await cli("status", byRequest)).toEqual(accepted);
  expect(await cli("work_request", { ...work, requestId: "next" })).toEqual({
    error: "rate_limited",
  });
  expect(await cli("work_request", work)).toEqual({ error: "request_conflict" });
  gate.resolve("delivered");
  const delivered = { ...accepted, status: "delivered", executionConfirmed: false };
  expect(await cli("status", byWork)).toEqual(delivered);
  expect(await cli("status", byRequest)).toEqual(delivered);
  expect(await cli("work_request", input)).toEqual(delivered);
  expect(deliveries).toEqual([{ ...target, ...byWork, work: input }]);
});

it("recovers a lost reply by original ID after restart and replays without another delivery", async () => {
  const { open, cli, launch } = fixture();
  const resolving = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const published = Promise.withResolvers<void>();
  const deliveries: Delivery[] = [];
  const channel: WorkChannel = {
    resolveTarget: async () => {
      resolving.resolve();
      await resume.promise;
      return target;
    },
    deliver: async (delivery) => {
      deliveries.push(delivery);
      published.resolve();
      return "delivered";
    },
  };
  const bridge = await open(channel);
  const { child, result } = launch("work_request", work);
  await Promise.race([
    resolving.promise,
    result.then(() => {
      throw new Error("CLI exited early");
    }),
  ]);
  child.kill();
  expect(await result).toEqual({ code: null, stdout: "", stderr: "" });
  resume.resolve();
  await published.promise;
  const before = await cli("status", { requestId: work.requestId });
  expect(before.status).toBe("delivered");
  bridge.close();
  await open(channel);
  expect(await cli("status", { requestId: work.requestId })).toEqual(before);
  expect(await cli("status", { workRequestId: before.workRequestId })).toEqual(before);
  expect(await cli("work_request", work)).toEqual(before);
  expect(deliveries).toEqual([{ ...target, work, workRequestId: before.workRequestId }]);
});

it("keeps vetoes out of the work queue and preserves legacy status lookups", async () => {
  const { open, cli } = fixture();
  const deliveries: Delivery[] = [];
  await open({
    resolveTarget: async () => target,
    deliver: async (delivery) => {
      deliveries.push(delivery);
      return "blocked";
    },
  });
  for (const extra of [{ explicitActions: ["deploy_production"] }, { goal: "修改线上配置" }]) {
    expect(await cli("work_request", { ...work, ...extra })).toEqual({
      error: "production_blocked",
    });
  }
  expect(await cli("status", { requestId: work.requestId })).toEqual({
    error: "production_blocked",
    requestId: work.requestId,
    rejectedAt: expect.any(String),
  });
  const outbound = { ...work, requestId: "feishu", goal: "发飞书给同事 private-marker" };
  expect(await cli("work_request", outbound)).toEqual({ error: "feishu_blocked" });
  expect(await cli("status", { requestId: outbound.requestId })).toEqual({
    error: "feishu_blocked",
    requestId: outbound.requestId,
    rejectedAt: expect.any(String),
  });
  const minimal = { requestId: "fresh", projectScope: "general", goal: "查看进度" };
  const accepted = await cli("work_request", minimal);
  expect(await cli("status", { workRequestId: accepted.workRequestId })).toEqual({
    ...accepted,
    status: "blocked",
    summary: "投递被阻止",
  });
  expect(deliveries.map((item) => item.work)).toEqual([minimal]);
  const note = await cli("handoff", { requestId: "note", kind: "plan", text: "仅供参考" });
  expect(await cli("status", { requestId: "note" })).toMatchObject({ handoffId: note.handoffId });
  const task = await cli("dispatch", {
    requestId: "read",
    projectScope: "dot-demo",
    goal: "统计顶层文件",
    acceptanceCriteria: "返回文件数量",
    allowedActions: ["read_only"],
  });
  expect(await cli("status", { taskId: task.taskId })).toMatchObject({ requestId: "read" });
});

it("recovers a lost watch response after restart until the consumer acknowledges delivery", async () => {
  const { open, cli } = fixture();
  const bridge = await open({
    resolveTarget: async () => target,
    deliver: async () => "delivered",
    observe: async () => ({
      runId: "one",
      status: "succeeded",
      started: true,
      commit: "2e2d6f6512",
    }),
  });
  const { requestId, workRequestId, deliveryToken } = await cli("work_request", work);
  const keys = { requestId, workRequestId, deliveryToken };
  expect(await cli("watch", { requestId })).toEqual({ error: "invalid_request" });
  expect(await cli("watch", { ...keys, deliveryToken: "other" })).toEqual({ error: "not_found" });
  const done = await cli("status", { requestId });
  expect(done).toMatchObject({
    ...keys,
    status: "succeeded",
    summary: "Commit 2e2d6f6512",
    executionConfirmed: true,
  });
  expect(await cli("watch", keys)).toEqual(done);
  // Drop the received response before chat delivery. Reopen the same private ledger.
  bridge.close();
  const restart = () =>
    open({
      resolveTarget: async () => target,
      deliver: async () => {
        throw new Error("unexpected send");
      },
    });
  const recovery = await restart();
  expect(await cli("status", { workRequestId })).toEqual(done);
  expect(await cli("watch", keys)).toEqual(done);
  expect(done.deliveryAcknowledged).toBe(false);
  expect(await cli("ack", { requestId })).toEqual({ error: "invalid_request" });
  expect(await cli("ack", { ...keys, deliveryToken: "other" })).toEqual({ error: "not_found" });
  const ack = { ...keys, deliveryAcknowledged: true };
  expect(await cli("ack", keys)).toEqual(ack);
  recovery.close();
  await restart();
  expect(await cli("ack", keys)).toEqual(ack);
  expect(await cli("watch", keys)).toEqual({ alreadyReported: true });
  expect(await cli("status", { workRequestId })).toEqual({ ...done, deliveryAcknowledged: true });
  expect(await cli("work_request", work)).toEqual({ ...done, deliveryAcknowledged: true });
});
