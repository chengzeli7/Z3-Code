import {
  mcpServerVariableRecord,
  type McpHealth,
  type McpServerTransport,
  type McpStdioTransport,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { McpSchema } from "effect/ai";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "t3-code", version: "1.0.0" },
  },
};
const lineRequest = JSON.stringify(initialize) + "\n";
const notification = Schema.decodeUnknownOption(
  Schema.fromJsonString(McpSchema.JsonRpcNotification),
);
const isReply = (text: string) => text.trim() !== "" && Option.isNone(notification(text));
const isSse = (type: string | undefined) =>
  type?.split(";")[0]?.trim().toLowerCase() === "text/event-stream";
const isResult = Schema.is(McpSchema.InitializeResult);
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(McpSchema.JsonRpcResponse));
function handshake(text: string): McpHealth {
  const reply = Option.getOrUndefined(decode(text));
  return reply?.id === initialize.id &&
    "result" in reply &&
    isResult(reply.result) &&
    reply.result.protocolVersion.length > 0
    ? "available"
    : "handshake";
}

function boundedText<E>(stream: Stream.Stream<Uint8Array, E>) {
  let bytes = 0;
  return stream.pipe(
    Stream.mapEffect((chunk) =>
      (bytes += chunk.byteLength) <= 256 * 1024
        ? Effect.succeed(chunk)
        : Effect.fail("handshake" as const),
    ),
    Stream.decodeText(),
  );
}

const local = Effect.fn("McpHealth.local")(function* (transport: McpStdioTransport, cwd?: string) {
  const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
  if (Option.isNone(spawner)) return "unknown" as const;
  const env = yield* HostProcess.Environment;
  // Start the configured executable directly. Inherit only the standard launch environment.
  const inherited = Object.fromEntries(
    [
      "PATH",
      "HOME",
      "USER",
      "SHELL",
      "TMPDIR",
      "TEMP",
      "TMP",
      "SystemRoot",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "PATHEXT",
      "ComSpec",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "NO_PROXY",
      "ALL_PROXY",
      "http_proxy",
      "https_proxy",
      "no_proxy",
      "all_proxy",
      "NODE_EXTRA_CA_CERTS",
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_CACHE_HOME",
      "XDG_RUNTIME_DIR",
    ].map((key) => [key, env[key]]),
  );
  const eof = yield* Deferred.make<void>();
  const child = yield* spawner.value
    .spawn(
      ChildProcess.make(transport.command, transport.args, {
        ...(cwd ? { cwd } : {}),
        shell: false,
        extendEnv: false,
        env: { ...inherited, ...mcpServerVariableRecord(transport.env) },
        stderr: "ignore",
        forceKillAfter: "250 millis",
        stdin: Stream.make(lineRequest).pipe(
          Stream.concat(Stream.fromEffect(Deferred.await(eof).pipe(Effect.as("")))),
          Stream.encodeText,
        ),
      }),
    )
    .pipe(Effect.mapError(() => "start-failed" as const));
  const line = yield* boundedText(child.stdout).pipe(
    Stream.splitLines,
    Stream.filter(isReply),
    Stream.runHead,
    Effect.mapError(() => "handshake" as const),
  );
  yield* Deferred.succeed(eof, undefined);
  if (Option.isNone(line)) return "exited" as const;
  const result = handshake(line.value);
  // Give the server time to exit on EOF. Scoped release reaps the entire process group.
  const exit = yield* child.exitCode.pipe(
    Effect.timeoutOption("150 millis"),
    Effect.mapError(() => "exited" as const),
  );
  return Option.isSome(exit) && exit.value !== 0 ? ("exited" as const) : result;
});

const remote = Effect.fn("McpHealth.remote")(function* (
  address: string,
  headers: Record<string, string>,
) {
  const url = parseCredentialDestination(address);
  if (!url) return "insecure" as const;
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const response = yield* http.execute(
    HttpClientRequest.post(url, {
      headers: { ...headers, accept: "application/json, text/event-stream" },
    }).pipe(HttpClientRequest.bodyJsonUnsafe(initialize)),
  );
  if (response.status === 401 || response.status === 403) return "auth" as const;
  if (response.status === 404 || response.status === 405) {
    // Legacy SSE advertises an endpoint over GET. Never forward credentials to that address.
    const events = yield* http.execute(
      HttpClientRequest.get(url, { headers: { ...headers, accept: "text/event-stream" } }),
    );
    if (events.status === 401 || events.status === 403) return "auth" as const;
    if (events.status !== 200 || !isSse(events.headers["content-type"]))
      return "http-error" as const;
    const endpoint = yield* boundedText(events.stream).pipe(
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.filter((event) => event.event === "endpoint" && event.data.trim() !== ""),
      Stream.runHead,
      Effect.mapError(() => "handshake" as const),
    );
    if (Option.isNone(endpoint) || !URL.canParse(endpoint.value.data, url.href))
      return "handshake" as const;
    return new URL(endpoint.value.data, url).origin === url.origin
      ? ("available" as const)
      : ("insecure" as const);
  }
  if (response.status !== 200) return "http-error" as const;
  const session = response.headers["mcp-session-id"];
  if (session) {
    yield* Effect.addFinalizer(() =>
      http
        .execute(
          HttpClientRequest.delete(url, {
            headers: {
              ...headers,
              "mcp-session-id": session,
              "mcp-protocol-version": initialize.params.protocolVersion,
            },
          }),
        )
        .pipe(Effect.scoped, Effect.timeoutOption("400 millis"), Effect.ignore),
    );
  }
  const body = boundedText(response.stream);
  if (isSse(response.headers["content-type"])) {
    const data = yield* body.pipe(
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.filter((event) => isReply(event.data)),
      Stream.runHead,
      Effect.mapError(() => "handshake" as const),
    );
    return Option.isSome(data) ? handshake(data.value.data) : ("handshake" as const);
  }
  return handshake(yield* Stream.mkString(body));
});

export function probeMcp(transport: McpServerTransport, timeoutMs = 5500, cwd?: string) {
  const check =
    transport.type === "stdio"
      ? local(transport, cwd)
      : remote(transport.url, mcpServerVariableRecord(transport.headers)).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          Effect.provide(FetchHttpClient.layer),
          Effect.mapError((error) => (error === "handshake" ? error : ("network" as const))),
        );
  return check.pipe(
    Effect.scoped,
    Effect.catch((error) => Effect.succeed(error)),
    Effect.catchDefect(() => Effect.succeed("unknown" as const)),
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () => Effect.succeed("timeout" as const),
    }),
  );
}

export const makeHealthChecks = Effect.gen(function* () {
  const slots = yield* Semaphore.make(3);
  interface Entry {
    server: string;
    until: number;
    nextRefresh: number;
    result: Deferred.Deferred<McpHealth>;
  }
  const entries = new Map<string, Entry>();
  const invalidate = (server: string) => {
    for (const [key, entry] of entries) if (entry.server === server) entries.delete(key);
  };
  const check = Effect.fn("McpHealth.check")(function* (
    server: string,
    key: string,
    refresh: boolean,
    run: Effect.Effect<McpHealth>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const existing = entries.get(key);
    if (existing && existing.until > now && (!refresh || existing.nextRefresh > now))
      return yield* Deferred.await(existing.result);
    for (const [name, entry] of entries) if (entry.until <= now) entries.delete(name);
    if (!existing && entries.size >= 256) return "unknown" as const;
    const entry: Entry = {
      server,
      until: Infinity,
      nextRefresh: Infinity,
      result: Deferred.makeUnsafe(),
    };
    entries.set(key, entry);
    return yield* run.pipe(
      slots.withPermit,
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          if (exit._tag === "Failure") {
            if (entries.get(key) === entry) entries.delete(key);
            yield* Deferred.succeed(entry.result, "unknown");
            return;
          }
          const finished = yield* Clock.currentTimeMillis;
          entry.until = finished + 30_000;
          entry.nextRefresh = refresh ? finished + 2000 : finished;
          yield* Deferred.succeed(entry.result, exit.value);
        }),
      ),
    );
  });
  return { check, invalidate };
});
