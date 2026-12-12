import type { GitCommandError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type * as GitVcsDriver from "./GitVcsDriver.ts";

export interface InspectAbandonedWorktreeInput {
  readonly repositoryRoot: string;
  readonly worktreePath: string;
  readonly expectedBranch: string | null;
  readonly initialHeadSha: string | null;
  /**
   * When true, skips the `initialHeadSha` verification while still enforcing all working-tree,
   * ignored-file, index-flag, and submodule cleanliness checks. Only for layout-failure rollback
   * paired with non-forced `git branch -d`.
   */
  readonly allowUnverifiedHead?: boolean | undefined;
}

export interface AbandonedWorktreeInspection {
  /** Null only when verified clean and safe to remove without force. */
  readonly keepReason: string | null;
  readonly currentHeadSha: string | null;
  readonly currentBranch: string | null;
  readonly branchHeadSha: string | null;
}

const INSPECTION_TIMEOUT_MS = 15_000;
const INDEX_LIST_MAX_BYTES = 64 * 1024 * 1024;

export const detectHiddenIndexFlagReason = Effect.fn(
  "AbandonedWorktreeInspection.detectHiddenIndexFlagReason",
)(function* (input: {
  readonly cwd: string;
  readonly boundEnv: Readonly<Record<string, string>>;
  readonly execute: GitVcsDriver.GitVcsDriver["Service"]["execute"];
  readonly timeoutMs?: number | undefined;
}): Effect.fn.Return<string | null, GitCommandError> {
  const timeoutMs = input.timeoutMs ?? INSPECTION_TIMEOUT_MS;
  const flaggedResult = yield* input.execute({
    operation: "AbandonedWorktreeInspection.indexFlags",
    cwd: input.cwd,
    args: ["-c", "core.fsmonitor=false", "-c", "core.ignorestat=false", "ls-files", "-v", "-z"],
    timeoutMs,
    maxOutputBytes: INDEX_LIST_MAX_BYTES,
    env: input.boundEnv,
  });
  const skippedPaths: Array<string> = [];
  for (const record of flaggedResult.stdout.split("\0")) {
    if (record.length < 2) continue;
    const tag = record.charCodeAt(0);
    if (tag >= 97 && tag <= 122) {
      return "worktree contains assume-unchanged index entries";
    }
    if (tag === 83) {
      const skippedPath = record.slice(2);
      if (skippedPath.length > 0) {
        skippedPaths.push(skippedPath);
      }
    }
  }
  if (skippedPaths.length === 0) {
    return null;
  }
  const sparseConfig = yield* input.execute({
    operation: "AbandonedWorktreeInspection.sparseConfig",
    cwd: input.cwd,
    args: ["config", "--bool", "--get", "core.sparseCheckout"],
    timeoutMs,
    env: input.boundEnv,
    allowNonZeroExit: true,
  });
  const isSparse = sparseConfig.exitCode === 0 && sparseConfig.stdout.trim() === "true";
  if (!isSparse) {
    return "worktree contains manual skip-worktree index entries";
  }
  const rulesCheck = yield* input.execute({
    operation: "AbandonedWorktreeInspection.sparseCheckRules",
    cwd: input.cwd,
    args: ["sparse-checkout", "check-rules", "-z"],
    stdin: `${skippedPaths.join("\0")}\0`,
    timeoutMs,
    maxOutputBytes: INDEX_LIST_MAX_BYTES,
    env: input.boundEnv,
    allowNonZeroExit: true,
  });
  if (rulesCheck.exitCode !== 0 || rulesCheck.stdout.length > 0) {
    return "worktree contains manual skip-worktree index entries";
  }
  return null;
});

function classifyPorcelainStatus(stdout: string): string {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return "worktree contains local changes";
  }
  if (lines.every((line) => line.startsWith("!! "))) {
    return "worktree contains ignored files";
  }
  if (lines.every((line) => line.startsWith("?? ") || line.startsWith("!! "))) {
    return "worktree contains untracked files";
  }
  return "worktree contains modified tracked files or submodule changes";
}

export const resolveRefCommitSha = Effect.fn("AbandonedWorktreeInspection.resolveRefCommitSha")(
  function* (input: {
    readonly cwd: string;
    readonly refName: string;
    readonly execute: GitVcsDriver.GitVcsDriver["Service"]["execute"];
  }): Effect.fn.Return<string | null, GitCommandError> {
    const result = yield* input.execute({
      operation: "AbandonedWorktreeInspection.resolveRefCommitSha",
      cwd: input.cwd,
      args: ["rev-parse", "--verify", "--quiet", `${input.refName}^{commit}`],
      timeoutMs: INSPECTION_TIMEOUT_MS,
      allowNonZeroExit: true,
    });
    if (result.exitCode !== 0) {
      return null;
    }
    const sha = result.stdout.trim();
    return sha.length > 0 ? sha : null;
  },
);

export const inspectAbandonedWorktreeCheckout = Effect.fn(
  "AbandonedWorktreeInspection.inspectAbandonedWorktreeCheckout",
)(function* (
  input: InspectAbandonedWorktreeInput & {
    readonly execute: GitVcsDriver.GitVcsDriver["Service"]["execute"];
  },
): Effect.fn.Return<
  AbandonedWorktreeInspection,
  GitCommandError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const worktreeExists = yield* fileSystem
    .exists(input.worktreePath)
    .pipe(Effect.orElseSucceed(() => true));
  if (!worktreeExists) {
    return {
      keepReason: null,
      currentHeadSha: null,
      currentBranch: null,
      branchHeadSha: null,
    };
  }

  const currentHeadSha = yield* resolveRefCommitSha({
    cwd: input.worktreePath,
    refName: "HEAD",
    execute: input.execute,
  });
  if (currentHeadSha === null) {
    return {
      keepReason: "could not verify worktree HEAD commit",
      currentHeadSha: null,
      currentBranch: null,
      branchHeadSha: null,
    };
  }

  const branchResult = yield* input.execute({
    operation: "AbandonedWorktreeInspection.currentBranch",
    cwd: input.worktreePath,
    args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
    timeoutMs: INSPECTION_TIMEOUT_MS,
    allowNonZeroExit: true,
  });
  const currentBranch = branchResult.exitCode === 0 ? branchResult.stdout.trim() || null : null;

  let branchHeadSha: string | null = null;
  if (input.expectedBranch !== null) {
    branchHeadSha = yield* resolveRefCommitSha({
      cwd: input.repositoryRoot,
      refName: `refs/heads/${input.expectedBranch}`,
      execute: input.execute,
    });
  }

  if (!input.allowUnverifiedHead) {
    if (input.initialHeadSha === null) {
      return {
        keepReason: "initial worktree commit was not recorded",
        currentHeadSha,
        currentBranch,
        branchHeadSha,
      };
    }

    if (currentHeadSha !== input.initialHeadSha) {
      return {
        keepReason: "worktree HEAD moved from initial commit",
        currentHeadSha,
        currentBranch,
        branchHeadSha,
      };
    }
  }

  if (input.expectedBranch !== null) {
    if (currentBranch !== input.expectedBranch) {
      return {
        keepReason: "worktree branch changed since creation",
        currentHeadSha,
        currentBranch,
        branchHeadSha,
      };
    }
    if (branchHeadSha === null) {
      return {
        keepReason: "expected local branch ref could not be verified",
        currentHeadSha,
        currentBranch,
        branchHeadSha,
      };
    }
    if (
      branchHeadSha !== currentHeadSha ||
      (!input.allowUnverifiedHead && branchHeadSha !== input.initialHeadSha)
    ) {
      return {
        keepReason: "branch pointer advanced from initial commit",
        currentHeadSha,
        currentBranch,
        branchHeadSha,
      };
    }
  }

  const gitFile = path.join(input.worktreePath, ".git");
  const boundEnv = { GIT_DIR: gitFile, GIT_WORK_TREE: input.worktreePath };

  const statusResult = yield* input.execute({
    operation: "AbandonedWorktreeInspection.status",
    cwd: input.worktreePath,
    args: [
      "-c",
      "status.showUntrackedFiles=all",
      "status",
      "--porcelain=v1",
      "--ignored=matching",
      "--ignore-submodules=none",
    ],
    timeoutMs: INSPECTION_TIMEOUT_MS,
    env: boundEnv,
  });
  if (statusResult.stdout.trim().length > 0) {
    return {
      keepReason: classifyPorcelainStatus(statusResult.stdout),
      currentHeadSha,
      currentBranch,
      branchHeadSha,
    };
  }

  // Check index flags (`assume-unchanged` lowercase tags and manual `skip-worktree` `S` tags)
  // that hide working-tree modifications from `git status`.
  const hiddenFlagReason = yield* detectHiddenIndexFlagReason({
    cwd: input.worktreePath,
    boundEnv,
    execute: input.execute,
  });
  if (hiddenFlagReason !== null) {
    return {
      keepReason: hiddenFlagReason,
      currentHeadSha,
      currentBranch,
      branchHeadSha,
    };
  }

  // Check submodules: initialized submodules cannot be removed without force and may hold local work.
  const present = (target: string) =>
    fileSystem.exists(target).pipe(Effect.orElseSucceed(() => true));
  const adminDirResult = yield* input.execute({
    operation: "AbandonedWorktreeInspection.adminDir",
    cwd: input.worktreePath,
    args: ["rev-parse", "--absolute-git-dir"],
    timeoutMs: INSPECTION_TIMEOUT_MS,
  });
  const adminDir = path.resolve(input.worktreePath, adminDirResult.stdout.trim());
  if (yield* present(path.join(adminDir, "modules"))) {
    return {
      keepReason: "worktree contains initialized submodules",
      currentHeadSha,
      currentBranch,
      branchHeadSha,
    };
  }
  const indexResult = yield* input.execute({
    operation: "AbandonedWorktreeInspection.submodules",
    cwd: input.worktreePath,
    args: ["ls-files", "--stage", "-z"],
    timeoutMs: INSPECTION_TIMEOUT_MS,
    maxOutputBytes: INDEX_LIST_MAX_BYTES,
    env: boundEnv,
  });
  for (const entry of indexResult.stdout.split("\0")) {
    if (!entry.startsWith("160000 ")) continue;
    const submodule = entry.slice(entry.indexOf("\t") + 1);
    if (
      submodule.length > 0 &&
      (yield* present(path.join(input.worktreePath, submodule, ".git")))
    ) {
      return {
        keepReason: "worktree contains initialized submodules",
        currentHeadSha,
        currentBranch,
        branchHeadSha,
      };
    }
  }

  return {
    keepReason: null,
    currentHeadSha,
    currentBranch,
    branchHeadSha,
  };
});
