import { ThreadId, type ManagerTodo } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { guaguaDotEnabled } from "./enabled.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

export function parseManagerTodos(text: string) {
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
    const fields = body.split(/\s+\|\s+/);
    const target = /^threadId:([\w:.-]+)$/.exec(fields.at(-1) ?? "")?.[1];
    if (target) fields.pop();
    const structured = fields.length >= 3 && /^T\d+$/.test(fields[0]!);
    const title = structured
      ? fields.slice(2, fields.length >= 4 ? -1 : undefined).join(" | ")
      : fields.join(" | ");
    if (!title) continue;
    items.push({
      group,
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
  const unavailable = { items: null };
  if (!enabled) return Stream.make(unavailable);

  const read = Effect.gen(function* () {
    const info = yield* fs.lstat(file);
    if (info.type !== "File" || info.size > 64n * 1024n) return unavailable;
    return { items: parseManagerTodos(yield* fs.readFileString(file)) };
  }).pipe(Effect.orElseSucceed(() => unavailable));

  // Subscribe before reading and watch the directory so atomic replaces stay visible.
  return Stream.unwrap(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      const events = fs
        .watch(directory, { onReady: () => Deferred.doneUnsafe(ready, Exit.void) })
        .pipe(
          Stream.filter((event) => path.resolve(directory, event.path) === file),
          Stream.debounce("100 millis"),
        );
      return Stream.merge(events, Stream.fromEffect(Deferred.await(ready)), {
        haltStrategy: "left",
      }).pipe(
        Stream.mapEffect(() => read),
        Stream.changesWith((previous, next) => Equal.equals(previous, next)),
        Stream.catch(() => Stream.make(unavailable)),
      );
    }),
  );
});
