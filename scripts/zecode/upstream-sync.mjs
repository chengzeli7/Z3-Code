#!/usr/bin/env node
// Ze Code: bring an upstream T3 Code stable release into a separate worktree and branch.
// main keeps no shared history with upstream, so the upstream diff between the pinned
// baseline and the target tag is applied with a 3-way merge. Nothing is committed or
// merged; review the result, then commit and open a PR from the sync branch.
//
//   node scripts/zecode/upstream-sync.mjs --tag v0.1.12
//   node scripts/zecode/upstream-sync.mjs --tag v0.1.12 --exclude apps/mobile --exclude infra
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(name);
  return index === -1 ? null : (argv[index + 1] ?? null);
};
const options = (name) => argv.flatMap((value, index) => (argv[index - 1] === name ? [value] : []));
const run = (command, args, cwd = repo) =>
  execFileSync(command, args, {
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
const pinnedPath = join(repo, ".zecode/upstream.json");
const pinned = JSON.parse(readFileSync(pinnedPath, "utf8"));
const branch = `lichengze/sync-upstream-${tag.replaceAll(".", "-")}`;
const worktree = resolve(option("--worktree") ?? join(repo, "..", `ze-code-upstream-${tag}`));
if (existsSync(worktree)) {
  console.error(`${worktree} already exists; reuse it or pass --worktree.`);
  process.exit(1);
}

run("git", ["fetch", "--quiet", "--no-tags", "upstream", `+refs/tags/${tag}:refs/tags/${tag}`]);
const tagCommit = run("git", ["rev-parse", `${tag}^{commit}`]);
run("git", ["worktree", "add", "-b", branch, worktree, "HEAD"]);
console.log(
  `Worktree ${worktree} on ${branch} (from main ${run("git", ["rev-parse", "--short", "HEAD"])})`,
);

const excludes = options("--exclude");
const pathspec = excludes.length ? ["--", ".", ...excludes.map((path) => `:(exclude)${path}`)] : [];
const patch = execFileSync(
  "git",
  ["diff", "--binary", "--no-renames", pinned.commit, tagCommit, ...pathspec],
  { cwd: repo, maxBuffer: 1024 * 1024 * 1024 },
);
if (patch.length === 0) {
  console.log(`No upstream changes between ${pinned.tag} and ${tag}; worktree left as main.`);
  process.exit(0);
}
const apply = spawnSync("git", ["apply", "--3way", "--index", "--whitespace=nowarn"], {
  cwd: worktree,
  input: patch,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
const conflicts = run("git", ["diff", "--name-only", "--diff-filter=U"], worktree)
  .split("\n")
  .filter(Boolean);

mkdirSync(join(worktree, ".zecode"), { recursive: true });
writeFileSync(
  join(worktree, ".zecode/upstream.json"),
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
    "  resolve conflicts, keep Ze Code customizations, pnpm install, run checks",
    `  git commit -m "chore: sync upstream T3 Code ${tag}" and open a PR into main`,
  ].join("\n"),
);
process.exit(apply.status === 0 || conflicts.length ? 0 : 1);
