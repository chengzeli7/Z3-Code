import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

const GLOBAL_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
]);

const GLOBAL_INLINE_PREFIXES = [
  "--git-dir=",
  "--work-tree=",
  "--namespace=",
  "--super-prefix=",
  "--config-env=",
  "--exec-path=",
  "--list-cmds=",
] as const;

const GLOBAL_BOOL_FLAGS = new Set([
  "--no-optional-locks",
  "--no-pager",
  "-p",
  "--paginate",
  "--bare",
  "--no-replace-objects",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-lazy-fetch",
  "--no-advice",
]);

const ALWAYS_READ_ONLY_SUBCOMMANDS = new Set([
  "rev-parse",
  "rev-list",
  "for-each-ref",
  "show-ref",
  "merge-base",
  "ls-files",
  "ls-tree",
  "cat-file",
  "check-ignore",
  "diff-index",
  "diff-tree",
  "diff-files",
  "log",
  "show",
  "shortlog",
  "describe",
  "name-rev",
  "version",
  "count-objects",
]);

const BRANCH_MUTATING_FLAGS = new Set([
  "-d",
  "-D",
  "--delete",
  "-m",
  "-M",
  "--move",
  "-c",
  "-C",
  "--copy",
  "-f",
  "--force",
  "-u",
  "--set-upstream-to",
  "--unset-upstream",
  "--edit-description",
  "--create-reflog",
  "-l",
  "-t",
  "--track",
  "--no-track",
]);

const CONFIG_READ_FLAGS = new Set([
  "--get",
  "--get-all",
  "--get-regexp",
  "--get-urlmatch",
  "--list",
  "-l",
]);

const CONFIG_MUTATING_FLAGS = new Set([
  "--unset",
  "--unset-all",
  "--add",
  "--replace-all",
  "--remove-section",
  "--rename-section",
  "-e",
  "--edit",
]);

function hasOutputFileFlag(args: ReadonlyArray<string>): boolean {
  for (const arg of args) {
    if (arg === "--") return false;
    if (arg === "--output" || arg.startsWith("--output=")) return true;
  }
  return false;
}

function isReadOnlySymbolicRef(args: ReadonlyArray<string>): boolean {
  let positionalCount = 0;
  let afterDoubleDash = false;
  for (const arg of args) {
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      if (arg === "-d" || arg === "--delete" || arg === "-m" || arg.startsWith("--message")) {
        return false;
      }
      continue;
    }
    positionalCount += 1;
    if (positionalCount > 1) return false;
  }
  return positionalCount === 1;
}

function isReadOnlyBranch(args: ReadonlyArray<string>): boolean {
  let hasReadFlag = false;
  for (const arg of args) {
    if (arg === "--") break;
    if (BRANCH_MUTATING_FLAGS.has(arg) || arg.startsWith("--set-upstream-to=")) {
      return false;
    }
    if (arg === "--show-current" || arg === "--list") {
      hasReadFlag = true;
    }
  }
  return hasReadFlag;
}

function isReadOnlyConfig(args: ReadonlyArray<string>): boolean {
  let hasReadFlag = false;
  for (const arg of args) {
    if (arg === "--") break;
    if (CONFIG_MUTATING_FLAGS.has(arg) || arg.startsWith("--comment")) {
      return false;
    }
    if (CONFIG_READ_FLAGS.has(arg)) {
      hasReadFlag = true;
    }
  }
  return hasReadFlag;
}

function isReadOnlyRemote(args: ReadonlyArray<string>): boolean {
  if (args.length === 0) return true;
  if (args.every((arg) => arg === "-v" || arg === "--verbose")) return true;
  return args[0] === "get-url";
}

function effectiveOptionalLocksDisabled(
  env: NodeJS.ProcessEnv | undefined,
  defaultOptionalLocksDisabled: boolean,
): boolean {
  if (env !== undefined && Object.prototype.hasOwnProperty.call(env, "GIT_OPTIONAL_LOCKS")) {
    return env.GIT_OPTIONAL_LOCKS === "0";
  }
  return defaultOptionalLocksDisabled;
}

/**
 * Strict allowlist of Git invocations that never mutate worktree, index, refs, objects, or config.
 * Unknown flags or subcommands fail closed so write operations are never coalesced.
 */
export function isStrictlyReadOnlyGitCommand(
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv | undefined,
  defaultOptionalLocksDisabled: boolean,
): boolean {
  let index = 0;
  let hasNoOptionalLocks = false;

  while (index < args.length) {
    const token = args[index]!;
    if (token === "--version" || token === "-v") {
      return index === args.length - 1;
    }
    if (GLOBAL_VALUE_FLAGS.has(token)) {
      index += 2;
      continue;
    }
    if (GLOBAL_INLINE_PREFIXES.some((prefix) => token.startsWith(prefix))) {
      index += 1;
      continue;
    }
    if (GLOBAL_BOOL_FLAGS.has(token)) {
      if (token === "--no-optional-locks") hasNoOptionalLocks = true;
      index += 1;
      continue;
    }
    if (token.startsWith("-")) {
      return false;
    }
    break;
  }

  if (index >= args.length) return false;
  const subcommand = args[index]!;
  const subArgs = args.slice(index + 1);

  if (subcommand === "status") {
    return hasNoOptionalLocks || effectiveOptionalLocksDisabled(env, defaultOptionalLocksDisabled);
  }
  if (ALWAYS_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    return !hasOutputFileFlag(subArgs);
  }
  if (subcommand === "symbolic-ref") {
    return isReadOnlySymbolicRef(subArgs);
  }
  if (subcommand === "worktree") {
    return subArgs[0] === "list";
  }
  if (subcommand === "remote") {
    return isReadOnlyRemote(subArgs);
  }
  if (subcommand === "branch") {
    return isReadOnlyBranch(subArgs);
  }
  if (subcommand === "config") {
    return isReadOnlyConfig(subArgs);
  }
  if (subcommand === "submodule") {
    return subArgs[0] === "status";
  }
  return false;
}

export interface ReadOnlyGitSingleFlightKeyInput {
  readonly operation: string;
  readonly cwd: string;
  readonly spawnCwd?: string | undefined;
  readonly args: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly allowNonZeroExit?: boolean | undefined;
  readonly timeoutMs?: number | null | undefined;
  readonly maxOutputBytes?: number | undefined;
  readonly outputMode?: string | undefined;
  readonly appendTruncationMarker?: boolean | undefined;
  readonly background?: boolean | undefined;
}

export function buildReadOnlyGitSingleFlightKey(input: ReadOnlyGitSingleFlightKeyInput): string {
  const envEntries =
    input.env === undefined
      ? null
      : Object.keys(input.env)
          .toSorted()
          .map((key) => [key, input.env![key] ?? null] as const);
  return JSON.stringify([
    input.operation,
    input.cwd,
    input.spawnCwd ?? null,
    input.args,
    envEntries,
    Boolean(input.allowNonZeroExit),
    input.timeoutMs ?? null,
    input.maxOutputBytes ?? null,
    input.outputMode ?? null,
    Boolean(input.appendTruncationMarker),
    Boolean(input.background),
  ]);
}

function cwdsOverlap(left: string, right: string): boolean {
  if (left === right) return true;
  const normLeft = left.endsWith("/") || left.endsWith("\\") ? left.slice(0, -1) : left;
  const normRight = right.endsWith("/") || right.endsWith("\\") ? right.slice(0, -1) : right;
  if (normLeft === normRight) return true;
  return (
    normLeft.startsWith(`${normRight}/`) ||
    normLeft.startsWith(`${normRight}\\`) ||
    normRight.startsWith(`${normLeft}/`) ||
    normRight.startsWith(`${normLeft}\\`)
  );
}

interface InFlightEntry<A, E> {
  readonly cwd: string;
  readonly deferred: Deferred.Deferred<A, E>;
  waiters: number;
  fiber: Fiber.Fiber<void, never> | undefined;
  active: boolean;
  done: boolean;
}

export interface GitReadOnlySingleFlight<A, E> {
  readonly run: <R>(
    key: string,
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  /** Detach overlapping in-flight reads before a mutating Git command starts. */
  readonly invalidateCwd: (cwd: string) => void;
}

/**
 * Coalesces strictly equivalent concurrent read-only Git invocations while in flight.
 * Entries are removed immediately upon settlement (zero post-completion caching).
 */
export function makeGitReadOnlySingleFlight<A, E>(): GitReadOnlySingleFlight<A, E> {
  const inFlight = new Map<string, InFlightEntry<A, E>>();

  const invalidateCwd = (cwd: string) => {
    for (const [key, entry] of inFlight) {
      if (cwdsOverlap(entry.cwd, cwd)) {
        entry.active = false;
        inFlight.delete(key);
      }
    }
  };

  const run = <R>(
    key: string,
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let entry = inFlight.get(key);
        if (entry === undefined) {
          const deferred = yield* Deferred.make<A, E>();
          const created: InFlightEntry<A, E> = {
            cwd,
            deferred,
            waiters: 1,
            fiber: undefined,
            active: true,
            done: false,
          };
          inFlight.set(key, created);
          const producer = Effect.interruptible(effect).pipe(
            Effect.exit,
            Effect.flatMap((exit) =>
              Effect.sync(() => {
                created.done = true;
                if (created.active) {
                  created.active = false;
                  inFlight.delete(key);
                }
              }).pipe(Effect.andThen(Deferred.done(deferred, exit))),
            ),
            Effect.asVoid,
          );
          created.fiber = yield* Effect.forkDetach(producer);
          entry = created;
        } else {
          entry.waiters += 1;
        }

        const current = entry;
        return yield* restore(Deferred.await(current.deferred)).pipe(
          Effect.onExit(() =>
            Effect.suspend(() => {
              current.waiters = Math.max(0, current.waiters - 1);
              if (current.waiters === 0 && !current.done) {
                if (current.active) {
                  current.active = false;
                  inFlight.delete(key);
                }
                return current.fiber === undefined ? Effect.void : Fiber.interrupt(current.fiber);
              }
              return Effect.void;
            }),
          ),
        );
      }),
    );

  return { run, invalidateCwd };
}
