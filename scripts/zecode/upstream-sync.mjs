#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repo = NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(name);
  return index === -1 ? null : (argv[index + 1] ?? null);
};
const options = (name) => argv.flatMap((value, index) => (argv[index - 1] === name ? [value] : []));
const run = (command, args, cwd = repo) =>
  NodeChildProcess.execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const tag = option("--tag");
if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) {
  console.error("Usage: upstream-sync.mjs --tag vX.Y.Z [--exclude <path>]... [--worktree <dir>]");
  process.exit(2);
}
const pinnedPath = NodePath.join(repo, ".zecode/upstream.json");
const pinned = JSON.parse(NodeFS.readFileSync(pinnedPath, "utf8"));
const rawBranchPrefix = (process.env.Z3_BRANCH_PREFIX ?? "sync").trim().replace(/^\/+|\/+$/g, "");
const branchPrefix = rawBranchPrefix.length > 0 ? rawBranchPrefix : "sync";
const branch = `${branchPrefix}/upstream-${tag.replaceAll(".", "-")}`;
const worktree = NodePath.resolve(
  option("--worktree") ?? NodePath.join(repo, "..", `ze-code-upstream-${tag}`),
);
if (NodeFS.existsSync(worktree)) {
  console.error(`${worktree} already exists; reuse it or pass --worktree.`);
  process.exit(1);
}

// Check the local manager before making any changes to upstream refs or worktrees.
const dotScripts = NodePath.join(NodeOS.homedir(), ".z3-code-dot", "scripts");
if (NodeFS.existsSync(NodePath.join(dotScripts, "global_rules_guard.py"))) {
  NodeChildProcess.execFileSync(
    "python3",
    ["-B", NodePath.join(dotScripts, "self_evolution_regression.py"), "--check-only"],
    { cwd: repo, timeout: 60_000, stdio: ["ignore", "inherit", "inherit"] },
  );
}

run("git", ["fetch", "--quiet", "--no-tags", "upstream", `+refs/tags/${tag}:refs/tags/${tag}`]);
const tagCommit = run("git", ["rev-parse", `${tag}^{commit}`]);
run("git", ["worktree", "add", "-b", branch, worktree, "HEAD"]);
console.log(
  `Worktree ${worktree} on ${branch} (from main ${run("git", ["rev-parse", "--short", "HEAD"])})`,
);

const KEEP_LOCALE_FILES = new Set(["en.json", "zh.json"]);
const nonKeepTranslationExcludes = run("git", [
  "diff",
  "--name-only",
  pinned.commit,
  tagCommit,
  "--",
  "apps/web/src/i18n/translations",
  "apps/desktop/src/i18n/translations",
  "apps/mobile/src/i18n/translations",
])
  .split("\n")
  .filter((file) => file.endsWith(".json") && !KEEP_LOCALE_FILES.has(NodePath.basename(file)));

const excludes = [...new Set([...options("--exclude"), ...nonKeepTranslationExcludes])];
const pathspec = excludes.length ? ["--", ".", ...excludes.map((path) => `:(exclude)${path}`)] : [];
const patch = NodeChildProcess.execFileSync(
  "git",
  ["diff", "--binary", "--no-renames", pinned.commit, tagCommit, ...pathspec],
  { cwd: repo, maxBuffer: 1024 * 1024 * 1024 },
);
if (patch.length === 0) {
  console.log(`No upstream changes between ${pinned.tag} and ${tag}; worktree left as main.`);
  process.exit(0);
}
const apply = NodeChildProcess.spawnSync(
  "git",
  ["apply", "--3way", "--index", "--whitespace=nowarn"],
  {
    cwd: worktree,
    input: patch,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  },
);
const conflicts = run("git", ["diff", "--name-only", "--diff-filter=U"], worktree)
  .split("\n")
  .filter(Boolean);

NodeFS.mkdirSync(NodePath.join(worktree, ".zecode"), { recursive: true });
NodeFS.writeFileSync(
  NodePath.join(worktree, ".zecode/upstream.json"),
  `${JSON.stringify({ ...pinned, tag, commit: tagCommit }, null, 2)}\n`,
);
run("git", ["add", ".zecode/upstream.json"], worktree);

console.log(
  apply.status === 0 ? "Upstream diff applied cleanly." : "Upstream diff applied with conflicts.",
);
if (apply.stderr.trim()) console.log(apply.stderr.trim().split("\n").slice(-40).join("\n"));
console.log(
  conflicts.length
    ? `Conflicts (${conflicts.length}):\n${conflicts.map((f) => `  ${f}`).join("\n")}`
    : "No conflicts.",
);
if (excludes.length) console.log(`Skipped paths: ${excludes.join(", ")}`);
console.log(
  [
    "",
    "Next:",
    `  cd ${worktree}`,
    "  resolve conflicts, keep Z3 Code customizations, pnpm install, run checks",
    `  git commit -m "chore: sync upstream T3 Code ${tag}" and open a PR into main`,
  ].join("\n"),
);
process.exit(apply.status === 0 || conflicts.length ? 0 : 1);
