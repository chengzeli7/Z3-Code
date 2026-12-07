import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as OrphanCompilerReaper from "./OrphanCompilerReaper.ts";

const WORKTREE_OPTIONS =
  "/Users/dev/.ze-code/worktrees/emochi-android/feat-chat/app/build/20261204_123.compiler.options";
const EXTERNAL_OPTIONS = "/Users/dev/other-repo/app/build/20261204_999.compiler.options";

const psOutput = (lines: ReadonlyArray<string>) => lines.join("\n");

const makeRunOutput = (stdout: string, code: number = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: "",
  code: code as ProcessRunner.ProcessRunOutput["code"],
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

interface SignalRecord {
  readonly pid: number;
  readonly signal: "SIGTERM" | "SIGKILL";
}

const makeFixture = (options: {
  readonly platform?: NodeJS.Platform;
  readonly listStdout?: string;
  readonly singleCheckByPid?: (pid: number, callIndex: number) => ProcessRunner.ProcessRunOutput;
  readonly ownedPaths?: ReadonlyArray<string>;
}) => {
  const signals: Array<SignalRecord> = [];
  const singleChecks = new Map<number, number>();
  const ownedPaths = options.ownedPaths ?? ["/Users/dev/.ze-code/worktrees"];

  const layer = Layer.mergeAll(
    Layer.succeed(HostProcess.Platform, options.platform ?? "darwin"),
    Layer.succeed(HostProcess.Environment, {}),
    Path.layer,
    FileSystem.layerNoop({
      realPath: (target) => Effect.succeed(target),
    }),
    Layer.mock(KnownWorkspaces.KnownWorkspaces)({
      contains: (target) =>
        Effect.succeed(ownedPaths.some((root) => target === root || target.startsWith(`${root}/`))),
    }),
    Layer.mock(ProcessRunner.ProcessRunner)({
      run: (input) => {
        if (input.command === "ps" && input.args[0] === "-u") {
          return Effect.succeed(makeRunOutput(options.listStdout ?? ""));
        }
        if (input.command === "ps" && input.args[0] === "-p") {
          const pid = Number(input.args[1]);
          const count = singleChecks.get(pid) ?? 0;
          singleChecks.set(pid, count + 1);
          if (options.singleCheckByPid) {
            return Effect.succeed(options.singleCheckByPid(pid, count));
          }
          return Effect.succeed(makeRunOutput("", 1));
        }
        return Effect.succeed(makeRunOutput("", 1));
      },
    }),
    Layer.succeed(OrphanCompilerReaper.ProcessControl, {
      selfPid: 99999,
      getUid: () => 501,
      signal: (pid, signal) => {
        signals.push({ pid, signal });
        return true;
      },
    }),
  );

  return { signals, layer };
};

describe("OrphanCompilerReaper parsing", () => {
  it("parses POSIX ps elapsed formats", () => {
    assert.strictEqual(OrphanCompilerReaper.parsePsElapsedSeconds("00:29"), 29);
    assert.strictEqual(OrphanCompilerReaper.parsePsElapsedSeconds("15:32"), 932);
    assert.strictEqual(OrphanCompilerReaper.parsePsElapsedSeconds("01:02:03"), 3723);
    assert.strictEqual(OrphanCompilerReaper.parsePsElapsedSeconds("2-03:04:05"), 183_845);
    assert.strictEqual(OrphanCompilerReaper.parsePsElapsedSeconds("invalid"), null);
  });

  it("extracts options file paths only from K2JVMCompiler and ignores daemons", () => {
    assert.strictEqual(
      OrphanCompilerReaper.extractKotlinCompilerOptionsPath(
        `/usr/bin/java -cp a.jar org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`,
      ),
      WORKTREE_OPTIONS,
    );
    assert.strictEqual(
      OrphanCompilerReaper.extractKotlinCompilerOptionsPath(
        "/usr/bin/java -cp a.jar org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @/Users/dev/My Repo/app/build/1.compiler.options",
      ),
      "/Users/dev/My Repo/app/build/1.compiler.options",
    );
    assert.strictEqual(
      OrphanCompilerReaper.extractKotlinCompilerOptionsPath(
        "/usr/bin/java -cp a.jar org.jetbrains.kotlin.daemon.KotlinCompileDaemon --daemon-runFilesPath /tmp",
      ),
      null,
    );
    assert.strictEqual(
      OrphanCompilerReaper.extractKotlinCompilerOptionsPath(
        "/usr/bin/java org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.5.0",
      ),
      null,
    );
  });
});

describe("OrphanCompilerReaper.sweep", () => {
  it.effect(
    "reaps orphaned K2JVMCompiler in a known workspace and escalates to SIGKILL when SIGTERM is ignored",
    () =>
      Effect.gen(function* () {
        const startTime = "Fri Dec  4 20:46:18 2026";
        const line = `16465     1    15:32 ${startTime} /Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/java -cp kotlin-compiler-embeddable.jar org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`;
        const fixture = makeFixture({
          listStdout: psOutput([line]),
          singleCheckByPid: () =>
            makeRunOutput(
              `    1 ${startTime} /Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/java -cp kotlin-compiler-embeddable.jar org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`,
            ),
        });

        yield* Effect.gen(function* () {
          const reaper = yield* OrphanCompilerReaper.make;
          const fiber = yield* Effect.forkChild(reaper.sweep());
          yield* TestClock.adjust(OrphanCompilerReaper.ORPHAN_COMPILER_TERM_GRACE);
          const reaped = yield* Fiber.join(fiber);

          assert.deepStrictEqual(reaped, [16465]);
          assert.deepStrictEqual(fixture.signals, [
            { pid: 16465, signal: "SIGTERM" },
            { pid: 16465, signal: "SIGKILL" },
          ]);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("stops at SIGTERM when the orphan exits during the grace period", () =>
    Effect.gen(function* () {
      const startTime = "Fri Dec  4 20:46:18 2026";
      const line = `16465     1    02:00 ${startTime} /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`;
      const fixture = makeFixture({
        listStdout: psOutput([line]),
        singleCheckByPid: (_pid, callIndex) =>
          callIndex === 0
            ? makeRunOutput(
                `    1 ${startTime} /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`,
              )
            : makeRunOutput("", 1),
      });

      yield* Effect.gen(function* () {
        const reaper = yield* OrphanCompilerReaper.make;
        const fiber = yield* Effect.forkChild(reaper.sweep());
        yield* TestClock.adjust(OrphanCompilerReaper.ORPHAN_COMPILER_TERM_GRACE);
        const reaped = yield* Fiber.join(fiber);

        assert.deepStrictEqual(reaped, [16465]);
        assert.deepStrictEqual(fixture.signals, [{ pid: 16465, signal: "SIGTERM" }]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("does not escalate to SIGKILL if the PID was reused with a different start time", () =>
    Effect.gen(function* () {
      const startTime = "Fri Dec  4 20:46:18 2026";
      const reusedStartTime = "Fri Dec  4 21:05:00 2026";
      const line = `16465     1    02:00 ${startTime} /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`;
      const fixture = makeFixture({
        listStdout: psOutput([line]),
        singleCheckByPid: (_pid, callIndex) =>
          callIndex === 0
            ? makeRunOutput(
                `    1 ${startTime} /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`,
              )
            : makeRunOutput(
                `    1 ${reusedStartTime} /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`,
              ),
      });

      yield* Effect.gen(function* () {
        const reaper = yield* OrphanCompilerReaper.make;
        const fiber = yield* Effect.forkChild(reaper.sweep());
        yield* TestClock.adjust(OrphanCompilerReaper.ORPHAN_COMPILER_TERM_GRACE);
        yield* Fiber.join(fiber);

        assert.deepStrictEqual(fixture.signals, [{ pid: 16465, signal: "SIGTERM" }]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "leaves active Gradle children, daemons, young processes, and external workspaces untouched",
    () =>
      Effect.gen(function* () {
        const startTime = "Fri Dec  4 20:53:53 2026";
        const fixture = makeFixture({
          listStdout: psOutput([
            // Active child of a live Gradle daemon (ppid != 1)
            `28841 27993    07:27 ${startTime} /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`,
            // Detached KotlinCompileDaemon (daemon, not one-shot K2JVMCompiler)
            `28842     1    07:27 ${startTime} /usr/bin/java org.jetbrains.kotlin.daemon.KotlinCompileDaemon --daemon-runFilesPath /tmp`,
            // Too young (< 30s grace)
            `28843     1    00:10 ${startTime} /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`,
            // Outside Z3 Code's known workspaces
            `28844     1    10:00 ${startTime} /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${EXTERNAL_OPTIONS}`,
          ]),
        });

        yield* Effect.gen(function* () {
          const reaper = yield* OrphanCompilerReaper.make;
          const reaped = yield* reaper.sweep();

          assert.deepStrictEqual(reaped, []);
          assert.deepStrictEqual(fixture.signals, []);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("is a no-op on Windows", () =>
    Effect.gen(function* () {
      const fixture = makeFixture({
        platform: "win32",
        listStdout: `16465     1    15:32 Fri Dec  4 20:46:18 2026 /usr/bin/java org.jetbrains.kotlin.cli.jvm.K2JVMCompiler @${WORKTREE_OPTIONS}`,
      });

      yield* Effect.gen(function* () {
        const reaper = yield* OrphanCompilerReaper.make;
        const reaped = yield* reaper.sweep();
        assert.deepStrictEqual(reaped, []);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );
});
