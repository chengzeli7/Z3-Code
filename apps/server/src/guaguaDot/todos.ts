import { parseTodoFields } from "@t3tools/shared/guaguaTodo";
import { ThreadId, type ManagerTodo } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { guaguaDotEnabled } from "./enabled.ts";
import { LedgerUnreadableError, ledgerPaths, readLedger } from "./ledger.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

export function parseManagerTodos(text: string, withRevision = false) {
  const items: ManagerTodo[] = [];
  let group: ManagerTodo["group"] | undefined;
  let recognized = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) {
      group = /^##\s+(等你拍板|待拍板|Needs you)/i.test(line)
        ? "decision"
        : /^##\s+(在途派活|进行中|Working)/i.test(line)
          ? "working"
          : /^##\s+(等待外部|Waiting)/i.test(line)
            ? "waiting"
            : undefined;
      if (group) recognized = true;
      continue;
    }
    const body = group && /^-\s+\[ \]\s+(.+)/.exec(line)?.[1]?.trim();
    if (!body || !group) continue;
    const { fields, target } = parseTodoFields(body);
    const structured = fields.length >= 3 && /^T\d+$/.test(fields[0]!);
    const title = structured
      ? fields.slice(2, fields.length >= 4 ? -1 : undefined).join(" | ")
      : fields.join(" | ");
    if (!title) continue;
    items.push({
      group,
      ...(structured && withRevision ? { revision: Hash.string(group + "\n" + line) } : {}),
      id: structured ? fields[0]! : null,
      title: title.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[`*]/g, ""),
      status: structured && fields.length >= 4 ? fields.at(-1)! : null,
      threadId: target ? ThreadId.make(target) : null,
    });
  }
  return recognized ? items : null;
}

export const makeManagerTodos = Effect.gen(function* () {
  const enabled = yield* guaguaDotEnabled;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(yield* HostProcess.HomeDirectory, ".z3-code-dot", "memory");
  const file = path.join(directory, "TODOS.md");
  const ledger = yield* ledgerPaths;
  const unavailable = { items: null };
  if (!enabled) return Stream.make(unavailable);

  const read = Effect.gen(function* () {
    // Once there is a ledger, TODOS.md is only a summary of it. A ledger that cannot be read is
    // reported as such: falling back to the summary would show it as if it were complete.
    if (yield* fs.exists(ledger.file)) {
      return yield* Effect.try({
        try: () => readLedger(ledger.file),
        catch: (cause) => new LedgerUnreadableError({ cause }),
      });
    }
    const info = yield* fs.lstat(file);
    if (info.type !== "File" || info.size > 64n * 1024n) return unavailable;
    return { items: parseManagerTodos(yield* fs.readFileString(file), true) };
  }).pipe(Effect.orElseSucceed(() => unavailable));

  // Subscribe before reading and watch the directory so atomic replaces stay visible.
  return Stream.unwrap(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      const summary = fs
        .watch(directory, { onReady: () => Deferred.doneUnsafe(ready, Exit.void) })
        .pipe(Stream.filter((event) => path.resolve(directory, event.path) === file));
      const changes = (yield* fs.exists(ledger.directory).pipe(Effect.orElseSucceed(() => false)))
        ? Stream.merge(
            summary,
            fs
              .watch(ledger.directory)
              .pipe(
                Stream.filter((event) =>
                  path.resolve(ledger.directory, event.path).startsWith(ledger.file),
                ),
              ),
          )
        : summary;
      const events = changes.pipe(Stream.debounce("100 millis"));
      // A result that nobody collects moves up with time alone.
      const clock = Stream.tick("1 minute").pipe(Stream.drop(1));
      return Stream.merge(
        Stream.merge(events, clock, { haltStrategy: "left" }),
        Stream.fromEffect(Deferred.await(ready)),
        { haltStrategy: "left" },
      ).pipe(
        Stream.mapEffect(() => read),
        Stream.changesWith((previous, next) => Equal.equals(previous, next)),
        Stream.catch(() => Stream.make(unavailable)),
      );
    }),
  );
});

// All RPC sessions in this host share the same pair of ledgers.
const ledgerWrites = Semaphore.makeUnsafe(1);

export const makeArchiveManagerTodo = Effect.gen(function* () {
  const enabled = yield* guaguaDotEnabled;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dot = path.join(yield* HostProcess.HomeDirectory, ".z3-code-dot");
  const directory = path.join(dot, "memory");
  const file = path.join(directory, "TODOS.md");
  const archive = path.join(directory, "DONE_LOG.md");

  const read = Effect.fn(function* (name: string, limit: number) {
    const info = yield* fs.lstat(name);
    if (
      info.type !== "File" ||
      info.size > BigInt(limit) ||
      Option.getOrElse(info.nlink, () => 1n) !== 1n
    )
      return null;
    const bytes = yield* fs.readFile(name);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    if (text.includes("\uFFFD") || text.includes("\0") || BigInt(bytes.length) !== info.size)
      return null;
    return { text, mode: info.mode & 0o777 };
  });

  const archiveOne = Effect.fn(function* ({
    id,
    revision,
  }: {
    readonly id: string;
    readonly revision: number;
  }) {
    if (!enabled || !/^T[0-9]+$/.test(id)) return "unavailable" as const;
    for (const parent of [dot, directory]) {
      if ((yield* fs.lstat(parent)).type !== "Directory") return "unavailable" as const;
    }
    const source = yield* read(file, 64 * 1024);
    if (!source) return "unavailable" as const;
    const matches = parseManagerTodos(source.text, true)?.filter((item) => item.id === id);
    if (matches?.length !== 1 || matches[0]?.revision !== revision) return "stale" as const;

    // Match the raw row as well, including duplicates outside the displayed sections.
    const rows = source.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const targets = rows.flatMap((row, index) =>
      /^-\s+\[ \]\s+(T\d+)\s+\|/.exec(row)?.[1] === id ? [index] : [],
    );
    if (targets.length !== 1) return "stale" as const;
    const index = targets[0]!;
    if (/^[ \t]+\S/.test(rows[index + 1] ?? "")) return "unavailable" as const;
    const closed = rows
      .splice(index, 1)[0]!
      .replace(/\r?\n$/, "")
      .replace("[ ]", "[x]");
    const done = yield* read(archive, 16 * 1024 * 1024).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed({ text: "", mode: 0o600 }),
      ),
    );
    if (!done) return "unavailable" as const;
    const tmp = yield* fs.makeTempDirectoryScoped({ directory, prefix: ".archive-" });
    const replacement = path.join(tmp, "TODOS.md");
    yield* fs.writeFileString(replacement, rows.join(""), { flag: "wx", mode: source.mode });
    if ((yield* read(file, 64 * 1024))?.text !== source.text) return "stale" as const;
    // Persist the archive first. Retrying after an interrupted rename must not duplicate the row.
    if (!done.text.split(/\r?\n/).includes(closed)) {
      const eol = done.text.includes("\r\n") ? "\r\n" : "\n";
      const separator = done.text && !done.text.endsWith("\n") ? eol : "";
      const handle = yield* fs.open(archive, { flag: "a", mode: 0o600, noFollow: true });
      const stat = yield* handle.stat;
      if (stat.type !== "File" || Option.getOrElse(stat.nlink, () => 1n) !== 1n)
        return "unavailable" as const;
      yield* handle.writeAll(new TextEncoder().encode(separator + closed + eol));
      yield* handle.sync;
    }
    // An external writer may have replaced the archive while the descriptor was open.
    const verified = yield* read(archive, 16 * 1024 * 1024);
    if (!verified?.text.split(/\r?\n/).includes(closed)) return "unavailable" as const;
    if ((yield* read(file, 64 * 1024))?.text !== source.text) return "stale" as const;
    yield* fs.rename(replacement, file);
    return "archived" as const;
  });
  return (input: Parameters<typeof archiveOne>[0]) =>
    ledgerWrites
      .withPermits(1)(Effect.scoped(archiveOne(input)))
      .pipe(Effect.orElseSucceed(() => "unavailable" as const));
});
