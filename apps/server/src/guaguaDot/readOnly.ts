// oxlint-disable-next-line effecttsgo/node-builtin-import -- Dirent.isFile excludes links without following their targets.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { runCommand, type Run } from "./commands.ts";

const tasks = [
  ["dot-demo", "列出顶层文件", "返回文件名", "list"],
  ["dot-demo", "统计顶层文件", "返回文件数量", "count"],
  ["workspace-status", "汇总当前在途任务与大盘", "返回脱敏后的在途任务与服务摘要", "snapshot"],
  ["workspace-status", "跨挂断只读巡检", "后台异步巡检后返回脱敏摘要", "inspect"],
  ["emochi-android", "查看本地工作树与分支状态", "返回worktree与脏状态摘要", "trees"],
  ["emochi-android", "查看本人打开中的PR", "返回PR编号标题与检查摘要", "prs"],
  ["z3-code", "查看本地分支与最近提交", "返回分支与工作区状态摘要", "log"],
] as const;

export function lookup(scope: unknown, goal: unknown) {
  return tasks.find(([project, name]) => project === scope && name === goal);
}

export function sanitize(summary: string) {
  return (
    summary
      .toWellFormed()
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .replace(/https?:\/\/[^/\s@]+@/gi, "[redacted]@")
      .replace(/(?:sk-|gh[pousr]_|github_pat_)[\w.-]+/gi, "[redacted]")
      .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, "[redacted]")
      // A semicolon can also introduce ordinary summary text after the last cookie.
      .replace(
        /\b(?:set-)?cookie["']?(?:\s*[:=]\s*|\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+(?:\s*;\s*(?:[^\s,;=]+\s*=\s*[^\s,;]*|(?:HttpOnly|Secure|Partitioned)\b))*)/gi,
        "[redacted]",
      )
      .replace(
        /(?:token|secret(?:[_-]?key)?|password|passwd|(?:api|access|private)[_-]?key|authorization)["']?(?:\s*[:=]\s*|\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
        "[redacted]",
      )
      .slice(0, 1200)
      .toWellFormed()
  );
}

async function inspectDemo(root: string, count: boolean) {
  const directory = `${root}/fixtures/dot-demo`;
  if ((await NodeFSP.realpath(directory)) !== directory) {
    return { status: "blocked", summary: "Project alias rejected" };
  }
  const files = (await NodeFSP.readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  if (files.length > 20 || files.some((name) => !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(name))) {
    return { status: "blocked", summary: "Unexpected project layout" };
  }
  return {
    status: "completed",
    summary: count ? `顶层文件共 ${files.length} 个` : `顶层文件 · ${files.join(", ") || "无"}`,
  };
}

const decodeSnapshot = Schema.decodeUnknownSync(
  Schema.Struct({
    services: Schema.Struct({
      zecode_4473: Schema.Boolean,
      zecode_5733: Schema.Boolean,
      native_workflows_healthy: Schema.Number,
      native_workflows_total: Schema.Number,
      open_workflow_asks: Schema.NullOr(Schema.Number),
    }),
    todos: Schema.Struct({
      working: Schema.Array(Schema.String),
      needs_you: Schema.Array(Schema.String),
      waiting: Schema.Array(Schema.String),
    }),
  }),
);

function snapshotSummary(raw: string) {
  const { services, todos } = decodeSnapshot(JSON.parse(raw));
  return [
    `进行中 ${todos.working.length}，待拍板 ${todos.needs_you.length}，等待 ${todos.waiting.length}`,
    `后端${services.zecode_4473 ? "在线" : "离线"}，前端${services.zecode_5733 ? "在线" : "离线"}`,
    `工作流健康 ${services.native_workflows_healthy}/${services.native_workflows_total}，待答 ${services.open_workflow_asks ?? "未知"}`,
    ...todos.working.slice(0, 2),
  ].join(" · ");
}

const decodePRs = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      number: Schema.Number,
      title: Schema.String,
      isDraft: Schema.Boolean,
      mergeStateStatus: Schema.String,
    }),
  ),
);

function prSummary(raw: string) {
  const prs = decodePRs(JSON.parse(raw));
  return (
    prs
      .slice(0, 10)
      .map((pr) => `#${pr.number} ${pr.isDraft ? "草稿 " : ""}${pr.mergeStateStatus} ${pr.title}`)
      .join(" · ") || "没有打开中的 PR"
  );
}

async function directory(path: string) {
  if ((await NodeFSP.realpath(path)) !== path || !(await NodeFSP.stat(path)).isDirectory()) {
    throw new Error("Invalid project directory");
  }
  return path;
}

function branchSummary(raw: string) {
  const [header, ...changes] = raw.trimEnd().split("\n");
  if (!header?.startsWith("## ")) throw new Error("Invalid status");
  const branch = header.slice(3).split("...")[0];
  const tracking = header.match(/\[(?:ahead|behind) [\d, a-z]+\]$/)?.[0] ?? "";
  return `${branch}${tracking} 改动 ${changes.length}`;
}

async function worktreeSummary(
  android: string,
  run: Run,
  status: (path: string) => Promise<string>,
  signal: AbortSignal,
) {
  const list = await run("/usr/bin/git", ["worktree", "list", "--porcelain"], android, signal);
  const paths = list
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice(9));
  if (!paths.includes(android)) throw new Error("Invalid worktree list");
  const branches: string[] = [];
  let unavailable = 0;
  for (const path of paths) {
    signal.throwIfAborted();
    try {
      // A stale worktree path may now point at an unrelated repository.
      if (path !== android) {
        await directory(path);
        const marker = `${path}/.git`;
        const info = await NodeFSP.lstat(marker);
        if (!info.isFile() || info.size > 4096) throw new Error("Invalid worktree marker");
        const link = (await NodeFSP.readFile(marker, "utf8")).trim();
        const prefix = `gitdir: ${android}/.git/worktrees/`;
        if (!link.startsWith(prefix) || !/^(?!\.{1,2}$)[^/]+$/.test(link.slice(prefix.length))) {
          throw new Error("Unrelated worktree");
        }
      }
      branches.push(await status(path));
    } catch {
      unavailable++;
    }
  }
  if (!branches.length) throw new Error("No worktrees");
  return [`工作树 ${paths.length}，不可用 ${unavailable}`, ...branches].join(" · ");
}

export interface ReadOptions {
  readonly home?: string;
  readonly run?: Run;
  readonly inspectionMs?: number;
}

async function read(
  root: string,
  scope: string,
  goal: string,
  signal: AbortSignal,
  options: ReadOptions = {},
) {
  const operation = lookup(scope, goal)?.[3];
  if (!operation) return { status: "blocked", summary: "Unsupported operation" };
  const home = options.home ?? NodeOS.homedir();
  const android = `${home}/StudioProjects/emochi-android-main`;
  const z3 = `${home}/StudioProjects/z3-code`;
  const run = options.run ?? runCommand;
  const status = async (path: string) =>
    branchSummary(
      await run("/usr/bin/git", ["status", "--short", "--branch"], await directory(path), signal),
    );
  let failure = "Demo project unavailable";
  try {
    if (operation === "list" || operation === "count")
      return await inspectDemo(root, operation === "count");
    let summary: string;
    if (operation === "snapshot" || operation === "inspect") {
      failure = "大盘快照不可用，请检查 status_snapshot.py 或执行超时";
      if (operation === "inspect") {
        await Effect.runPromise(Effect.sleep(options.inspectionMs ?? 8000), { signal });
      }
      const script = `${root}/scripts/status_snapshot.py`;
      if ((await NodeFSP.realpath(script)) !== script || !(await NodeFSP.stat(script)).isFile())
        throw new Error("Invalid snapshot script");
      summary = snapshotSummary(await run("/usr/bin/python3", ["-I", script], root, signal));
      if (operation === "inspect") {
        failure = "无法读取内存空闲率";
        const memory = await run("/usr/bin/memory_pressure", ["-Q"], root, signal);
        const free = memory.match(/free percentage:\s*(\d+%)/i)?.[1];
        if (!free) throw new Error("Invalid memory report");
        failure = "无法读取本地项目分支状态";
        summary = `内存空闲 ${free} · Android ${await status(android)} · Z3 ${await status(z3)} · ${summary}`;
      }
    } else if (operation === "log") {
      failure = "Z3 仓库或提交记录不可用";
      const branch = await status(z3);
      const log = await run("/usr/bin/git", ["log", "-n", "3", "--oneline"], z3, signal);
      summary = [branch, ...log.trim().split("\n").slice(0, 3)].join(" · ");
    } else {
      failure = "Android 仓库不可用";
      await directory(android);
      if (operation === "prs") {
        failure = "GitHub PR 查询失败，请检查网络、gh 安装与登录状态";
        summary = prSummary(
          await run(
            "/opt/homebrew/bin/gh",
            [
              "pr",
              "list",
              "--repo",
              "FlowGPT/emochi-android",
              "--author",
              "@me",
              "--state",
              "open",
              "--limit",
              "10",
              "--json",
              "number,title,headRefName,isDraft,mergeStateStatus",
            ],
            android,
            signal,
          ),
        );
      } else {
        failure = "Android 工作树读取失败";
        summary = await worktreeSummary(android, run, status, signal);
      }
    }
    return { status: "completed", summary };
  } catch {
    return { status: "failed", summary: failure };
  }
}

export async function execute(
  root: string,
  scope: string,
  goal: string,
  signal: AbortSignal,
  options?: ReadOptions,
) {
  const result = await read(root, scope, goal, signal, options);
  return { ...result, summary: sanitize(result.summary) };
}
