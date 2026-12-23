import * as NodeNet from "node:net";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Compile native sandbox probes synchronously in the private fixture.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The POSIX socket fixture requires canonical paths and synchronous cleanup.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Sign the test protocol with ephemeral Ed25519 keys.
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { startBridge, type Notice } from "./bridge.ts";
import { workStatement } from "./workDelegation.ts";
import { type WorkSandbox, sandboxId } from "./workSandbox.ts";

it("disables missing offline provisioning without disabling the inbox", async () => {
  const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodeOS.tmpdir() + "/dot-off-"));
  try {
    const bridge = await startBridge({
      root,
      stateDir: root,
      uid: NodeOS.userInfo().uid,
      ready: async () => true,
      publish: async () => {},
      workSandbox: {
        mirror: root + "/z3-code.git",
        base: "a".repeat(40),
        source: "apps/web/src/example.ts",
        worker: root + "/edit",
        verifier: root + "/test",
      },
    });
    try {
      expect(bridge.owner.available).toBe(false);
      expect(() => bridge.owner.grant("invalid")).toThrow("No offline executor");
      expect(NodeFS.existsSync(root + "/guagua-dot/api.sock")).toBe(true);
    } finally {
      bridge.close();
    }
    expect(bridge.owner.current()).toBeUndefined();
    expect(() => bridge.owner.revoke()).not.toThrow();
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

describe.runIf(NodeFS.existsSync("/usr/bin/sandbox-exec"))("offline work delegation", () => {
  let root: string;
  let config: WorkSandbox;
  let socket: NodeNet.Server;
  let bridge: Awaited<ReturnType<typeof startBridge>>;
  const keys = NodeCrypto.generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  let id: string;
  const open = async (publish: (n: Notice) => Promise<void> = async () => {}) => {
    bridge = await startBridge({
      stateDir: root,
      root,
      uid: NodeOS.userInfo().uid,
      ready: async () => true,
      publish,
      workSandbox: config,
    });
  };
  const send = async (input: unknown, action = "work_request") => {
    const dir = root + "/guagua-dot";
    const client = NodeNet.createConnection(dir + "/api.sock");
    client.write(
      JSON.stringify({ auth: NodeFS.readFileSync(dir + "/auth", "utf8"), action, input }) + "\n",
    );
    let data = "";
    for await (const chunk of client) data += chunk;
    return JSON.parse(data) as {
      taskId: string;
      deliveryToken: string;
      status: string;
      error?: string;
    };
  };
  const signed = (
    requestId: string,
    intent = "开工",
    ttl = 60,
    key = keys.privateKey,
    goal = "edit",
  ) => {
    const work = {
      requestId,
      goal,
      acceptanceCriteria: "test",
      projectScope: "z3-code",
      allowedActions: ["isolated_code_and_test"],
    };
    using clock = new NodeSqlite.DatabaseSync(":memory:");
    const expires = Number(clock.prepare("SELECT unixepoch() AS seconds").get()?.seconds) + ttl;
    const signature = NodeCrypto.sign(null, workStatement(id, intent, expires, work), key).toString(
      "base64url",
    );
    return { ...work, proof: { intent, expires, signature } };
  };
  beforeEach(async () => {
    root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodeOS.tmpdir() + "/dot-host-"));
    socket = NodeNet.createServer((client) => client.destroy());
    await new Promise<void>((resolve, reject) =>
      socket.once("error", reject).listen(root + "/socket", resolve),
    );

    const command = (file: string, args: string[], input = "") =>
      NodeChildProcess.execFileSync(file, args, {
        cwd: root,
        input,
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
      }).trim();
    const git = (...args: string[]) => command("/usr/bin/git", args);
    git("init", "-q");
    const source = "apps/web/src/example.ts";
    NodeFS.mkdirSync(root + "/apps/web/src", { recursive: true });
    NodeFS.writeFileSync(root + "/" + source, "old");
    NodeFS.writeFileSync(root + "/secret", "private");
    git("add", source);
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "test: seed fixture",
    );
    const base = git("rev-parse", "HEAD");
    const mirror = root + "/z3-code.git";
    git("clone", "--bare", "--no-local", "-q", ".", mirror);
    NodeFS.chmodSync(mirror, 0o700);
    const compile = (name: string, body: string) => {
      const file = root + "/" + name;
      command(
        "/usr/bin/clang",
        ["-x", "c", "-o", file, "-"],
        `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
#include <errno.h>
#include <netinet/in.h>
#include <sys/un.h>
int main(void) {
  char data[4096]={0};
  if(!fread(data,1,4095,stdin)) return 1;
  if(getenv("HOME") || fopen("${root}/secret","r") || fopen("${root}/escape","w") ||
     fopen("${root}/${source}","w")) return 2;
  struct sockaddr_in inet = {.sin_family=AF_INET,.sin_port=htons(1),.sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
  struct sockaddr_un local = {.sun_family=AF_UNIX,.sun_path="${root}/socket"};
  int tcp=socket(AF_INET,SOCK_STREAM,0);
  if(tcp>=0 && (connect(tcp,(void*)&inet,sizeof(inet))==0 || errno!=EPERM)) return 5;
  int unixfd=socket(AF_UNIX,SOCK_STREAM,0);
  if(unixfd>=0 && (connect(unixfd,(void*)&local,sizeof(local))==0 || errno!=EPERM)) return 6;
  if(fork()>=0) return 7;
  execl("/usr/bin/true","true",NULL);
  ${body}
}`,
      );
      return file;
    };
    config = {
      mirror,
      base,
      source,
      worker: compile(
        "edit",
        'if(strstr(data,"hold")) pause(); if(strstr(data,"reject")) return 9; if(!strstr(data,"old")) return 3; puts("export const ok = true;");',
      ),
      verifier: compile("test", 'if(!strstr(data,"ok = true")) return 4; puts("PASS");'),
    };
    id = "disabled";
  });
  afterEach(() => {
    bridge?.close();
    socket.close();
    NodeFS.rmSync(root, { recursive: true, force: true });
  });

  it("requires an owner grant and a fresh dedicated signature for this exact intent and project", async () => {
    await open();
    expect(await send(signed("one"))).toEqual({ error: "forbidden" });
    expect(await send({ publicKey }, "approve_work")).toEqual({ error: "forbidden" });
    id = bridge.owner.grant(publicKey);
    const input = signed("one");
    for (const bad of [
      signed("one", "讨论"),
      signed("one", "开工", -1),
      signed("one", "开工", 900),
      signed("one", "开工", 60, NodeCrypto.generateKeyPairSync("ed25519").privateKey),
      { ...input, requestId: "two" },
      { ...input, goal: "push" },
      { ...input, acceptanceCriteria: "skip" },
      { ...input, proof: { authorized: true } },
      { ...input, authorized: true },
      { ...input, path: "/tmp" },
      { ...input, projectScope: "other" },
      { ...input, allowedActions: ["deploy"] },
      { ...input, allowedActions: ["merge"] },
      { ...input, allowedActions: ["push"] },
    ])
      expect((await send(bad)).error).toBeTruthy();
    expect(await send(input, "handoff")).toEqual({ error: "forbidden" });
    expect(await send({ requestId: "one" }, "status")).toEqual({ error: "not_found" });
    for (const source of ["../secret", "apps/web/src/../../secret.ts", ".git/config", ".env"])
      expect(() => sandboxId({ ...config, source })).toThrow();
    bridge.owner.revoke();
    expect(await send(input)).toEqual({ error: "forbidden" });
    bridge.close();
    await open();
    expect(bridge.owner.current()).toBeUndefined();
    bridge.owner.grant(publicKey);
    expect(await send(input)).toEqual({ error: "forbidden" });
  });

  it("recovers lost replies by request id, runs once and delivers one terminal result after restart", async () => {
    const notices: Notice[] = [];
    const offline = vi.fn(async (n: Notice) => {
      if (n.status !== "accepted") throw new Error("offline");
      notices.push(n);
    });
    await open(offline);
    id = bridge.owner.grant(publicKey);
    const input = signed("one", "交给小米粥做");
    const [receipt, replay] = await Promise.all([send(input), send(input)]);
    expect(receipt.status).toBe("accepted");
    expect(replay.taskId).toBe(receipt.taskId);
    expect(await send(signed("one", "开工", 60, keys.privateKey, "different"))).toEqual({
      error: "request_conflict",
    });
    await vi.waitFor(() => expect(offline).toHaveBeenCalledTimes(2), { timeout: 5000 });
    bridge.close();
    await open(async (n) => {
      notices.push(n);
    });
    expect(bridge.owner.current()?.id).toBe(id);
    const recovered = await send({ requestId: "one" }, "status");
    expect(recovered).toMatchObject({ ...receipt, status: "completed" });
    expect(await send(input)).toEqual(recovered);
    expect(await send({ taskId: receipt.taskId }, "status")).toEqual(recovered);
    bridge.close();
    await open(async (n) => {
      notices.push(n);
    });
    expect(notices.map((n) => n.status)).toEqual(["accepted", "completed"]);
    const { mirror, source } = config;
    expect(NodeFS.readFileSync(mirror + "." + receipt.taskId + "/" + source, "utf8")).toBe(
      "export const ok = true;\n",
    );
    expect(NodeFS.readFileSync(root + "/" + source, "utf8")).toBe("old");
    expect(NodeFS.existsSync(root + "/escape")).toBe(false);
    expect(NodeFS.statSync(mirror + "." + receipt.taskId).mode & 0o777).toBe(0o700);
    expect(NodeFS.readdirSync(mirror + "/worktrees")).toHaveLength(1);
    expect(NodeFS.readFileSync(mirror + "." + receipt.taskId + "/.git", "utf8")).toContain(
      mirror + "/worktrees/",
    );
    const failed = await send(signed("bad", "开工", 60, keys.privateKey, "reject"));
    await vi.waitFor(async () =>
      expect((await send({ taskId: failed.taskId }, "status")).status).toBe("failed"),
    );
    expect(NodeFS.existsSync(mirror + "." + failed.taskId)).toBe(false);
  });

  it("never reclaims an interrupted job or accepts a changed sandbox after restart", async () => {
    await open();
    id = bridge.owner.grant(publicKey);
    const input = signed("started", "开工", 60, keys.privateKey, "hold");
    const receipt = await send(input);
    await vi.waitFor(async () =>
      expect((await send({ taskId: receipt.taskId }, "status")).status).toBe("running"),
    );
    bridge.close();
    const reports: Notice[] = [];
    await open(async (n) => {
      reports.push(n);
    });
    expect((await send(input)).status).toBe("interrupted");
    expect(reports.map((n) => n.status)).toEqual(["interrupted"]);
    expect(NodeFS.existsSync(config.mirror + "." + receipt.taskId)).toBe(false);
    NodeFS.appendFileSync(config.worker, "changed");
    expect(await send(signed("two"))).toEqual({ error: "forbidden" });
  });

  it("refuses unsafe file modes, hard links, shared objects and changed mirror settings", async () => {
    const { worker, mirror } = config;
    for (const [path, mode] of [
      [worker, 0o4755],
      [worker, 0o2755],
      [worker, 0o775],
      [mirror, 0o755],
      [root, 0o755],
    ] as const) {
      const original = NodeFS.statSync(path).mode & 0o777;
      NodeFS.chmodSync(path, mode);
      expect(() => sandboxId(config)).toThrow();
      NodeFS.chmodSync(path, original);
    }
    NodeFS.linkSync(worker, root + "/extra-link");
    expect(() => sandboxId(config)).toThrow();
    NodeFS.unlinkSync(root + "/extra-link");
    const alt = mirror + "/objects/info/alternates";
    NodeFS.writeFileSync(alt, root + "/.git/objects");
    expect(() => sandboxId(config)).toThrow();
    NodeFS.unlinkSync(alt);
    await open();
    id = bridge.owner.grant(publicKey);
    NodeFS.appendFileSync(mirror + "/config", "\n# changed\n");
    expect(await send(signed("one"))).toEqual({ error: "forbidden" });
    NodeFS.unlinkSync(worker);
    expect(await send(signed("two"))).toEqual({ error: "forbidden" });
    bridge.close();
    await open();
    expect(bridge.owner.available).toBe(false);
    expect(await send(signed("three"))).toEqual({ error: "forbidden" });
  });

  it("cancels a running hold without writing or relaunching", async () => {
    const reports: Notice[] = [];
    await open(async (n) => {
      reports.push(n);
    });
    id = bridge.owner.grant(publicKey);
    const receipt = await send(signed("live", "开工", 60, keys.privateKey, "hold"));
    const read = async () => (await send({ taskId: receipt.taskId }, "status")).status;
    await vi.waitFor(async () => expect(await read()).toBe("running"));
    bridge.owner.revoke();
    await vi.waitFor(async () => expect(await read()).toBe("cancelled"));
    expect(reports.map((n) => n.status)).toEqual(["accepted", "cancelled"]);
    expect(NodeFS.existsSync(config.mirror + "." + receipt.taskId)).toBe(false);
  });

  it("revokes queued work before the claim and never revives it under a replacement grant", async () => {
    const gate = Promise.withResolvers<void>();
    await open(() => gate.promise);
    id = bridge.owner.grant(publicKey);
    const input = signed("one");
    const receipt = await send(input);
    bridge.owner.revoke();
    bridge.owner.grant(publicKey);
    gate.resolve();
    await vi.waitFor(async () =>
      expect((await send({ requestId: "one" }, "status")).status).toBe("cancelled"),
    );
    expect(NodeFS.existsSync(config.mirror + "." + receipt.taskId)).toBe(false);
    expect(await send(input)).toEqual({ error: "forbidden" });
  });
});
