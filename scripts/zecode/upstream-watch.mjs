#!/usr/bin/env node
// Ze Code: watch upstream T3 Code stable releases, summarize them against Ze Code's
// customizations, and notify over Feishu. Never touches the working tree.
//
//   node scripts/zecode/upstream-watch.mjs            # daily launchd run
//   node scripts/zecode/upstream-watch.mjs --dry-run  # print the report, send nothing
//   node scripts/zecode/upstream-watch.mjs --tag v0.1.12 --force
//   node scripts/zecode/upstream-watch.mjs --baseline v0.1.10 --tag v0.1.11 --force  # test run
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => {
  const index = argv.indexOf(name);
  return index === -1 ? null : (argv[index + 1] ?? null);
};
const dryRun = flag("--dry-run");
const force = flag("--force");
const skipSummary = flag("--no-summary");

const watchDir = join(homedir(), ".ze-code", "upstream-watch");
const statePath = join(watchDir, "state.json");
const configPath = join(watchDir, "config.json");
mkdirSync(join(watchDir, "reports"), { recursive: true });

const readJson = (path, fallback) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
const log = (message) => console.log(`[${new Date().toISOString()}] ${message}`);

const parseVersion = (tag) => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  return match ? match.slice(1, 4).map(Number) : null;
};
const compareVersions = (a, b) => {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) throw new Error(`Not a stable version: ${!left ? a : b}`);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
};

const pinned = readJson(join(repo, ".zecode/upstream.json"), null);
if (!pinned) throw new Error(".zecode/upstream.json is missing");
const config = readJson(configPath, {});
const state = readJson(statePath, { notified: {} });
const upstreamRepo = pinned.repository;

const ensureTag = (tag) => {
  run("git", ["fetch", "--quiet", "--no-tags", "upstream", `+refs/tags/${tag}:refs/tags/${tag}`]);
  return run("git", ["rev-parse", `${tag}^{commit}`]);
};

const baselineTag = option("--baseline") ?? pinned.tag;
const baselineCommit = option("--baseline") ? ensureTag(baselineTag) : pinned.commit;

const tagArg = option("--tag");
const release = JSON.parse(
  run("gh", [
    "api",
    tagArg
      ? `repos/${upstreamRepo}/releases/tags/${tagArg}`
      : `repos/${upstreamRepo}/releases/latest`,
  ]),
);
const tag = release.tag_name;
if (release.draft || release.prerelease || !parseVersion(tag)) {
  log(`${tag} is not a stable release; nothing to do.`);
  process.exit(0);
}
if (compareVersions(tag, baselineTag) <= 0) {
  log(`Ze Code is on ${baselineTag}; latest stable is ${tag}. Up to date.`);
  process.exit(0);
}
if (state.notified[tag] && !force) {
  log(`${tag} was already reported at ${state.notified[tag].at}.`);
  process.exit(0);
}

log(`New upstream stable ${tag} (Ze Code is on ${baselineTag}). Building report.`);
const tagCommit = ensureTag(tag);
// The checkout is shallow, so the commit list comes from GitHub's compare API.
const commits = [];
for (let page = 1; page <= 30; page += 1) {
  const batch = run("gh", [
    "api",
    `repos/${upstreamRepo}/compare/${baselineCommit}...${tagCommit}?per_page=100&page=${page}`,
    "--jq",
    '.commits[] | ((.parents | length | tostring) + "\t" + .sha[0:10] + " " + (.commit.message | split("\n")[0]))',
  ])
    .split("\n")
    .filter(Boolean);
  // Merge commits only restate the change; keep single-parent commits.
  commits.push(...batch.filter((line) => line.startsWith("1\t")).map((line) => line.slice(2)));
  if (batch.length < 100) break;
}
const shortstat = run("git", ["diff", "--shortstat", baselineCommit, tagCommit]);
const upstreamFiles = run("git", ["diff", "--name-only", baselineCommit, tagCommit])
  .split("\n")
  .filter(Boolean);
// Ze Code's committed customizations: everything main changed relative to its upstream base.
const zeFiles = new Set(
  run("git", ["diff", "--name-only", pinned.commit, "HEAD"]).split("\n").filter(Boolean),
);
const overlap = upstreamFiles.filter((file) => zeFiles.has(file));
const areas = new Map();
for (const file of upstreamFiles) {
  const area = file
    .split("/")
    .slice(0, file.startsWith("apps/") || file.startsWith("packages/") ? 2 : 1)
    .join("/");
  areas.set(area, (areas.get(area) ?? 0) + 1);
}
const topAreas = [...areas].sort((a, b) => b[1] - a[1]).slice(0, 12);

const rawReport = [
  `# T3 Code ${tag} upstream report`,
  "",
  `- Release: ${release.html_url}`,
  `- Published: ${release.published_at}`,
  `- Ze Code baseline: ${baselineTag} (${baselineCommit.slice(0, 10)})`,
  `- Range: ${commits.length} commits, ${shortstat}`,
  "",
  "## Changed areas",
  ...topAreas.map(([area, count]) => `- ${area}: ${count} files`),
  "",
  `## Files Ze Code also customized (${overlap.length}, likely merge conflicts)`,
  ...(overlap.length ? overlap.map((file) => `- ${file}`) : ["- none"]),
  "",
  "## Upstream release notes",
  release.body?.trim() || "(empty)",
  "",
  "## Commits",
  ...commits.map((line) => `- ${line}`),
  "",
].join("\n");

const summaryPrompt = `你在帮承泽维护 Ze Code。Ze Code 是 T3 Code 的私人 fork，当前基于 ${baselineTag}。
上游发布了稳定版 ${tag}。下面是从 git 生成的完整报告（上游 release notes、提交列表、与 Ze Code 定制重叠的文件）。

请用简体中文输出一份简洁的更新建议，Markdown 格式，总长度控制在 1500 字以内：
1. 一句话结论：建议全量更新、挑选更新，还是暂缓。
2. 建议更新：对日常开发有实际价值的修复和功能（合并同类，每条一行，说明好处）。
3. 可选：有用但不急的改动。
4. 建议跳过或暂缓：与承泽无关（如 Windows/Linux 专属、营销、上游 CI/发布流程）或风险高的改动。
5. 冲突风险：列出与 Ze Code 定制重叠的文件，说明可能影响哪些 Ze Code 改动。
6. 下一步：告诉承泽在 Ze Code 里怎么让 agent 执行（例如“按 .zecode/UPSTREAM.md 把上游 ${tag} 同步到新分支，跳过 xxx”）。
只根据报告内容判断，不要编造报告里没有的功能。

${rawReport.slice(0, 180_000)}`;

let summary = null;
if (!skipSummary) {
  const claude = spawnSync("claude", ["-p", "--tools", "", "--output-format", "text"], {
    cwd: watchDir,
    input: summaryPrompt,
    encoding: "utf8",
    timeout: 15 * 60 * 1000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (claude.status === 0 && claude.stdout.trim()) summary = claude.stdout.trim();
  else
    log(
      `Summary failed (${claude.status ?? claude.signal}): ${(claude.stderr || claude.error?.message || "").slice(0, 400)}`,
    );
}

const reportName = `${tag}${option("--baseline") ? `-from-${baselineTag}` : ""}.md`;
const reportPath = join(watchDir, "reports", reportName);
writeFileSync(reportPath, `${summary ? `${summary}\n\n---\n\n` : ""}${rawReport}`);
log(`Report written to ${reportPath}`);

const message = [
  `${option("--baseline") ? "[测试] " : ""}**T3 Code 稳定版 ${tag} 已发布**（Ze Code 当前基于 ${baselineTag}）`,
  `${commits.length} 个提交，${overlap.length} 个文件与 Ze Code 定制重叠。`,
  "",
  summary ??
    (skipSummary
      ? "本次未生成自动总结。"
      : "自动总结失败，请在 Ze Code 里让 agent 读取本地报告后总结。"),
  "",
  `完整报告：${reportPath}`,
  `上游发布页：${release.html_url}`,
  "Ze Code 不会自动覆盖。决定更新哪些后，在 Ze Code 里让 agent 按 .zecode/UPSTREAM.md 同步。",
].join("\n");

if (dryRun) {
  console.log(message);
  process.exit(0);
}

const openId = process.env.ZECODE_FEISHU_OPEN_ID ?? config.feishuOpenId;
let delivered = false;
if (openId) {
  const messagePath = `message-${reportName}`;
  writeFileSync(join(watchDir, messagePath), message);
  const send = spawnSync(
    "lark-cli",
    [
      "im",
      "+messages-send",
      "--as",
      "bot",
      "--user-id",
      openId,
      "--markdown",
      `@${messagePath}`,
      "--idempotency-key",
      `zecode-upstream-${reportName}`.slice(0, 50),
    ],
    { cwd: watchDir, encoding: "utf8", timeout: 60_000 },
  );
  delivered = send.status === 0;
  log(
    delivered
      ? "Feishu message sent."
      : `Feishu send failed: ${(send.stderr || send.stdout).slice(0, 400)}`,
  );
} else {
  log(`No Feishu recipient; set feishuOpenId in ${configPath}.`);
}
spawnSync("osascript", [
  "-e",
  `display notification "Ze Code 基于 ${baselineTag}，报告已生成" with title "T3 Code ${tag} 稳定版已发布"`,
]);

if (delivered && !option("--baseline")) {
  state.notified[tag] = { at: new Date().toISOString(), report: reportPath };
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
}
process.exit(delivered ? 0 : 1);
