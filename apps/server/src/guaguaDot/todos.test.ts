import { ThreadId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { makeArchiveManagerTodo, makeManagerTodos, parseManagerTodos } from "./todos.ts";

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

const setupLedger = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped();
  const dir = home + "/.z3-code-dot/memory";
  yield* fs.makeDirectory(dir, { recursive: true });
  const file = dir + "/TODOS.md";
  const done = dir + "/DONE_LOG.md";
  const row = "- [ ] T258 | Work | [Review](https://example.org) | pending | threadId:abc";
  const other = "- [ ] T2580 | Work | Next";
  const initial = [
    "# Tasks",
    "## Working",
    row,
    other,
    "",
    "## Waiting",
    "- [ ] Plain",
    "## Done",
    "- [x] Old",
  ].join("\r\n");
  yield* fs.writeFileString(file, initial);
  const archive = (active: boolean) =>
    makeArchiveManagerTodo.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, { Z3_GUAGUA_DOT: active ? "1" : "0" }),
    );
  const remove = yield* archive(true);
  const stream = yield* makeManagerTodos.pipe(
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, { Z3_GUAGUA_DOT: "1" }),
  );
  const snapshot = yield* stream.pipe(
    Stream.runHead,
    Effect.map((result) => (result._tag === "Some" ? result.value.items : null)),
  );
  const input = { id: "T258", revision: snapshot![0]!.revision! };
  return { fs, file, done, row, other, initial, remove, archive, stream, input };
});

it.live("archives the original row once and publishes the exact remaining ledger", () =>
  Effect.gen(function* () {
    const { fs, file, done, row, initial, remove, stream, input } = yield* setupLedger;
    yield* fs.writeFileString(done, "# History");
    const frames: Array<Array<string | null>> = [];
    yield* stream.pipe(
      Stream.take(2),
      Stream.runForEach(({ items }) =>
        Effect.gen(function* () {
          frames.push(items!.map((item) => item.id));
          if (frames.length === 1) {
            const results = yield* Effect.all([remove(input), remove(input)], { concurrency: 2 });
            assert.deepEqual(results.sort(), ["archived", "stale"]);
          }
        }),
      ),
      Effect.timeout("5 seconds"),
    );
    assert.deepEqual(frames, [
      ["T258", "T2580", null],
      ["T2580", null],
    ]);
    assert.equal(yield* fs.readFileString(file), initial.replace(row + "\r\n", ""));
    assert.equal(yield* fs.readFileString(done), "# History\n" + row.replace("[ ]", "[x]") + "\n");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "rejects stale or duplicate rows, disabled access and unsafe files without losing the todo",
  () =>
    Effect.gen(function* () {
      const { fs, file, done, row, initial, remove, archive, input } = yield* setupLedger;
      assert.equal(yield* (yield* archive(false))(input), "unavailable");
      assert.equal(yield* remove({ ...input, id: "../T258" }), "unavailable");
      for (const text of [
        initial.replace("pending", "changed"),
        initial + "\n" + row,
        initial.replace("## Working", "## Done"),
        initial.replace(row, row + "\n  continuation"),
      ]) {
        yield* fs.writeFileString(file, text);
        assert.notEqual(yield* remove(input), "archived");
        assert.equal(yield* fs.readFileString(file), text);
        assert.isFalse(yield* fs.exists(done));
      }
      yield* fs.writeFileString(file, initial);
      yield* fs.symlink(file, done);
      assert.equal(yield* remove(input), "unavailable");
      assert.equal(yield* fs.readFileString(file), initial);
      yield* fs.remove(done);
      yield* fs.rename(file, done);
      yield* fs.symlink(done, file);
      assert.equal(yield* remove(input), "unavailable");
      assert.equal(yield* fs.readFileString(done), initial);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "recovers an interrupted archive without duplicating the log and creates a missing log",
  () =>
    Effect.gen(function* () {
      const { fs, file, done, row, initial, remove, input } = yield* setupLedger;
      assert.equal(yield* remove(input), "archived");
      yield* fs.writeFileString(file, initial);
      assert.equal(yield* remove(input), "archived");
      assert.equal(yield* fs.readFileString(done), row.replace("[ ]", "[x]") + "\n");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
