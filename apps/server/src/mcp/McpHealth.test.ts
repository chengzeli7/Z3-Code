// oxlint-disable-next-line effecttsgo/node-builtin-import -- A loopback HTTP fixture exercises redirects and a deliberately open SSE response over real sockets.
import * as NodeHttp from "node:http";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { makeHealthChecks, probeMcp } from "./McpHealth.ts";

const response = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  result: {
    protocolVersion: "2025-11-25",
    serverInfo: { name: "fixture", version: "1" },
    capabilities: {},
  },
});

it.live("requires initialize, handles a missing command, exit and timeout, and closes stdin", () =>
  Effect.gen(function* () {
    const command = yield* HostProcess.ExecutablePath;
    const run = (code: string, timeout = 2000) =>
      probeMcp({ type: "stdio", command, args: ["-e", code], env: [] }, timeout);
    assert.strictEqual(
      yield* run(
        `process.stdin.once('data', data => { if(JSON.parse(data).method === 'initialize') console.log('${response}'); });`,
      ),
      "available",
    );
    assert.strictEqual(
      yield* run(
        `console.log('{"jsonrpc":"2.0","method":"notifications/message"}'); console.log('${response}');`,
      ),
      "available",
    );
    assert.strictEqual(yield* run("console.log('secret');"), "handshake");
    assert.strictEqual(yield* run("process.exit(1)"), "exited");
    assert.strictEqual(yield* run(`console.log('${response}'); process.exitCode=2;`), "exited");
    assert.strictEqual(
      yield* run("process.on('SIGTERM',()=>{});setInterval(()=>{},1000)", 250),
      "timeout",
    );
    assert.strictEqual(
      yield* probeMcp({ type: "stdio", command: "/missing/z3-health-fixture", args: [], env: [] }),
      "start-failed",
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("checks JSON and SSE and never follows redirects or echoes server diagnostics", () =>
  Effect.gen(function* () {
    let redirected = false;
    const url = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<{ base: string; close: () => void }>((resolve) => {
            const server = NodeHttp.createServer((req, res) => {
              req.resume();
              if (req.url === "/protected") {
                if (req.headers.authorization !== "Bearer fixture") {
                  res.writeHead(401);
                  res.end();
                  return;
                }
                res.writeHead(200, { "content-type": "application/json" });
                res.end(response);
                return;
              }
              if (req.url === "/redirect") {
                res.writeHead(302, { location: "/leak" });
                res.end();
                return;
              }
              if (req.url === "/leak") redirected = true;
              if (req.url === "/broken") {
                res.writeHead(503);
                res.end("token=secret");
                return;
              }
              if (req.url === "/auth") {
                res.writeHead(401);
                res.end();
                return;
              }
              if (req.url === "/legacy") {
                if (req.method === "POST") {
                  res.writeHead(405);
                  res.end();
                  return;
                }
                res.writeHead(200, { "content-type": "text/event-stream" });
                res.write("event: endpoint\ndata: /messages?id=1\n\n");
                return;
              }
              if (req.url === "/sse") {
                res.writeHead(200, { "content-type": "Text/Event-Stream; charset=utf-8" });
                res.write(
                  'data: {"jsonrpc":"2.0","method":"notifications/message"}\n\n' +
                    "data: " +
                    response +
                    "\n\n",
                );
                return;
              }
              res.writeHead(200, { "content-type": "application/json" });
              res.end(req.url === "/ok" ? response : "{}");
            });
            server.listen(0, "127.0.0.1", () =>
              resolve({
                base: "http://127.0.0.1:" + (server.address() as { port: number }).port,
                close: () => {
                  server.closeAllConnections();
                  server.close();
                },
              }),
            );
          }),
      ),
      (server) => Effect.sync(server.close),
    );
    const run = (path: string) => probeMcp({ type: "http", url: url.base + path, headers: [] });
    assert.strictEqual(yield* run("/ok"), "available");
    assert.strictEqual(
      yield* probeMcp({
        type: "http",
        url: url.base + "/protected",
        headers: [{ name: "Authorization", value: "Bearer fixture", sensitive: true }],
      }),
      "available",
    );
    assert.strictEqual(yield* run("/sse"), "available");
    assert.strictEqual(yield* run("/legacy"), "available");
    assert.strictEqual(yield* run("/broken"), "http-error");
    assert.strictEqual(yield* run("/auth"), "auth");
    assert.strictEqual(yield* run("/redirect"), "http-error");
    assert.strictEqual(redirected, false);
    assert.strictEqual(yield* run("/invalid"), "handshake");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("shares in-flight probes, caches results and permits a manual refresh", () =>
  Effect.gen(function* () {
    const { check, invalidate } = yield* makeHealthChecks;
    let calls = 0;
    const run = Effect.sync(() => {
      calls++;
      return "available" as const;
    });
    yield* Effect.all([check("logs", "a", false, run), check("logs", "a", false, run)], {
      concurrency: "unbounded",
    });
    yield* check("logs", "a", false, run);
    assert.strictEqual(calls, 1);
    yield* check("logs", "a", true, run);
    yield* check("logs", "a", true, run);
    assert.strictEqual(calls, 2);
    invalidate("other");
    yield* check("logs", "a", false, run);
    assert.strictEqual(calls, 2);
    invalidate("logs");
    yield* check("logs", "a", false, run);
    assert.strictEqual(calls, 3);
  }),
);
