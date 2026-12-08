import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";

const ORPHAN_COMPILER_MIN_AGE = Duration.seconds(30);
export const ORPHAN_COMPILER_TERM_GRACE = Duration.seconds(3);
const SWEEP_INTERVAL = Duration.minutes(1);

const KOTLIN_CLI_MAIN_CLASS = "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler";
const DAEMON_CLASS_MARKERS = ["KotlinCompileDaemon", "GradleDaemon"] as const;

const PS_ROW_PATTERN =
  /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;
const PS_SINGLE_ROW_PATTERN =
  /^\s*(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;
const ELAPSED_PATTERN = /^(?:(?:(\d+)-)?(\d{1,2}):)?(\d{1,2}):(\d{2})$/;

export interface ProcessControlShape {
  readonly selfPid: number;
  readonly getUid: () => number | null;
  readonly signal: (pid: number, signal: "SIGTERM" | "SIGKILL") => boolean;
}

export const ProcessControl = Context.Reference<ProcessControlShape>(
  "t3/process/OrphanCompilerReaper/ProcessControl",
  {
    defaultValue: () => ({
      selfPid: process.pid,
      getUid: () => (typeof process.getuid === "function" ? process.getuid() : null),
      signal: (pid, signal) => {
        try {
          process.kill(pid, signal);
          return true;
        } catch (error) {
          if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === "ESRCH"
          ) {
            return false;
          }
          throw error;
        }
      },
    }),
  },
);

export interface OrphanCompilerCandidate {
  readonly pid: number;
  readonly ppid: number;
  readonly elapsedSeconds: number;
  readonly startTime: string;
  readonly optionsPath: string;
}

export function parsePsElapsedSeconds(value: string): number | null {
  const match = ELAPSED_PATTERN.exec(value.trim());
  if (match === null) return null;
  const days = match[1] ? Number(match[1]) : 0;
  const hours = match[2] ? Number(match[2]) : 0;
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  if (
    !Number.isFinite(days) ||
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds)
  ) {
    return null;
  }
  return days * 86_400 + hours * 3_600 + minutes * 60 + seconds;
}

export function extractKotlinCompilerOptionsPath(args: string): string | null {
  if (DAEMON_CLASS_MARKERS.some((marker) => args.includes(marker))) return null;
  const mainClassMatch = new RegExp(
    `(?:^|\\s)${KOTLIN_CLI_MAIN_CLASS.replaceAll(".", "\\.")}(?:\\s+(.*))?$`,
  ).exec(args);
  if (mainClassMatch === null) return null;
  const trailing = mainClassMatch[1] ?? "";
  const optionsFileMatch = /@(\/.*?\.compiler\.options)(?=\s|$)/.exec(trailing);
  if (optionsFileMatch?.[1]) return optionsFileMatch[1];
  const fallbackMatch = /@(\/\S+)/.exec(trailing);
  return fallbackMatch?.[1] ?? null;
}

function parseOrphanCompilerCandidates(
  psOutput: string,
  selfPid: number,
  minAgeSeconds: number,
): ReadonlyArray<OrphanCompilerCandidate> {
  const candidates: Array<OrphanCompilerCandidate> = [];
  for (const line of psOutput.split("\n")) {
    const match = PS_ROW_PATTERN.exec(line);
    if (match === null) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (!Number.isInteger(pid) || pid <= 1 || pid === selfPid) continue;
    // Only detached orphans (reparented to init/launchd) qualify; live Gradle children keep their daemon PPID.
    if (ppid !== 1) continue;
    const elapsedSeconds = parsePsElapsedSeconds(match[3] ?? "");
    if (elapsedSeconds === null || elapsedSeconds < minAgeSeconds) continue;
    const startTime = (match[4] ?? "").trim();
    const args = match[5] ?? "";
    const optionsPath = extractKotlinCompilerOptionsPath(args);
    if (optionsPath === null) continue;
    candidates.push({ pid, ppid, elapsedSeconds, startTime, optionsPath });
  }
  return candidates;
}

function parseSingleProcessCheck(psOutput: string): {
  readonly ppid: number;
  readonly startTime: string;
  readonly optionsPath: string | null;
} | null {
  for (const line of psOutput.split("\n")) {
    const match = PS_SINGLE_ROW_PATTERN.exec(line);
    if (match === null) continue;
    return {
      ppid: Number(match[1]),
      startTime: (match[2] ?? "").trim(),
      optionsPath: extractKotlinCompilerOptionsPath(match[3] ?? ""),
    };
  }
  return null;
}

/**
 * Reaps orphaned out-of-process Kotlin CLI compilers (`K2JVMCompiler`, PPID=1)
 * left behind inside Z3 Code's known workspaces on POSIX hosts without cgroup cleanup.
 */
export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const hostEnvironment = yield* HostProcess.Environment;
  const runner = yield* ProcessRunner.ProcessRunner;
  const workspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const control = yield* ProcessControl;
  const backgroundPolicy = yield* Effect.serviceOption(BackgroundPolicy.BackgroundPolicy);

  const psEnv: NodeJS.ProcessEnv = { ...hostEnvironment, LC_ALL: "C" };

  const resolveContainmentPath = Effect.fnUntraced(function* (optionsPath: string) {
    const startDir = path.dirname(path.resolve(optionsPath));
    let current = startDir;
    for (let depth = 0; depth < 4; depth++) {
      const resolved = yield* fileSystem.realPath(current).pipe(Effect.orElseSucceed(() => null));
      if (resolved !== null) return resolved;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return startDir;
  });

  const stillMatches = Effect.fnUntraced(function* (candidate: OrphanCompilerCandidate) {
    const check = yield* runner
      .run({
        command: "ps",
        args: ["-p", String(candidate.pid), "-o", "ppid=,lstart=,args="],
        env: psEnv,
        timeout: "5 seconds",
      })
      .pipe(Effect.option);
    if (check._tag === "None" || check.value.code !== 0) return false;
    const observed = parseSingleProcessCheck(check.value.stdout);
    return (
      observed !== null &&
      observed.ppid === 1 &&
      observed.startTime === candidate.startTime &&
      observed.optionsPath === candidate.optionsPath
    );
  });

  const sweep = Effect.fn("OrphanCompilerReaper.sweep")(function* () {
    if (platform === "win32") return [] as ReadonlyArray<number>;
    const uid = control.getUid();
    if (uid === null) return [] as ReadonlyArray<number>;

    const listed = yield* runner
      .run({
        command: "ps",
        args: ["-u", String(uid), "-o", "pid=,ppid=,etime=,lstart=,args="],
        env: psEnv,
        timeout: "5 seconds",
        outputMode: "truncate",
      })
      .pipe(Effect.option);
    if (listed._tag === "None" || listed.value.code !== 0) return [] as ReadonlyArray<number>;

    const candidates = parseOrphanCompilerCandidates(
      listed.value.stdout,
      control.selfPid,
      Duration.toMillis(ORPHAN_COMPILER_MIN_AGE) / 1000,
    );
    const reaped: Array<number> = [];
    for (const candidate of candidates) {
      const targetPath = yield* resolveContainmentPath(candidate.optionsPath);
      const owned = yield* workspaces.contains(targetPath).pipe(Effect.orElseSucceed(() => false));
      if (!owned) continue;

      if (!(yield* stillMatches(candidate))) continue;

      const sendSignal = (signal: "SIGTERM" | "SIGKILL") =>
        Effect.sync(() => {
          try {
            return control.signal(candidate.pid, signal);
          } catch {
            return false;
          }
        });

      const termSent = yield* sendSignal("SIGTERM");
      if (!termSent) continue;

      yield* Effect.sleep(ORPHAN_COMPILER_TERM_GRACE);

      let escalated = false;
      if (yield* stillMatches(candidate)) {
        escalated = yield* sendSignal("SIGKILL");
      }

      reaped.push(candidate.pid);
      yield* Effect.logWarning("Reaped orphaned Kotlin compiler process", {
        pid: candidate.pid,
        elapsedSeconds: candidate.elapsedSeconds,
        optionsPath: candidate.optionsPath,
        escalatedToSigkill: escalated,
      });
    }
    return reaped;
  });

  const start = Effect.fn("OrphanCompilerReaper.start")(function* () {
    if (platform === "win32") return;
    yield* forkParked(
      Effect.gen(function* () {
        if (Option.isSome(backgroundPolicy) && !(yield* backgroundPolicy.value.shouldRunHostWork)) {
          return;
        }
        yield* sweep();
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("orphan compiler sweep failed", { cause })),
        Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
      ),
    );
  });

  return { sweep, start };
});
