import { ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { makeManagerTodos, parseManagerTodos } from "./todos.ts";

it("keeps only open ledger entries with their status and optional local thread", () => {
  assert.deepEqual(
    parseManagerTodos(
      [
        "# Inbox",
        "## 等你拍板（Needs you）",
        "- [ ] T1 | Work | Review [change](https://example.org) | today | threadId:mcp:test",
        "- [x] closed",
        "## 在途派活（Working）",
        "- [ ] T2 | Work | Build | compiling",
        "## 等待外部（Waiting）",
        "- [ ] Vendor reply",
        "## 近期已完成（Done）",
        "- [ ] old",
      ].join("\r\n"),
    ),
    [
      {
        group: "decision",
        id: "T1",
        title: "Review change",
        status: "today",
        threadId: ThreadId.make("mcp:test"),
      },
      { group: "working", id: "T2", title: "Build", status: "compiling", threadId: null },
      { group: "waiting", id: null, title: "Vendor reply", status: null, threadId: null },
    ],
  );
  assert.deepEqual(parseManagerTodos("## 等你拍板\n- （暂无）"), []);
  assert.isNull(parseManagerTodos("invalid"));
});

it.live("follows atomic saves, deletion and recreation without polling or duplicate frames", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const dir = home + "/.z3-code-dot/memory";
    const file = dir + "/TODOS.md";
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(file, "## Working\n- [ ] Build");
    const stream = yield* makeManagerTodos.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, { Z3_GUAGUA_DOT: "1" }),
    );
    const seen: (string | null)[] = [];
    yield* stream.pipe(
      Stream.take(4),
      Stream.runForEach(({ items }) =>
        Effect.gen(function* () {
          seen.push(items?.[0]?.title ?? null);
          if (seen.length === 1) {
            yield* fs.writeFileString(file + ".new", "## Waiting\n- [ ] Review");
            yield* fs.rename(file + ".new", file);
          } else if (seen.length === 2) yield* fs.remove(file);
          else if (seen.length === 3) yield* fs.writeFileString(file, "## Working\n- [ ] Retry");
        }),
      ),
      Effect.timeout("4 seconds"),
    );
    assert.deepEqual(seen, ["Build", "Review", null, "Retry"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("separates opaque thread bindings from goals and statuses", () => {
  const target = "thread:delegated-task:command%3Amcp%3Alaunch";
  const items = parseManagerTodos(
    [
      "## Waiting",
      `- [ ] T1 | Work | Review: logs | waiting | threadId:${target}`,
      `- [ ] T2 | Work | Build | threadId:${target}`,
      "- [ ] T3 | Work | Ship | threadId:mcp:launch:test | queued",
      "- [ ] T4 | Work | Test | pending threadId:mcp:test",
    ].join("\n"),
  );
  assert.deepEqual(
    items?.map(({ title, status, threadId }) => [title, status, threadId]),
    [
      ["Review: logs", "waiting", target],
      ["Build", null, target],
      ["Ship", "queued", "mcp:launch:test"],
      ["Test", "pending", "mcp:test"],
    ],
  );
});
