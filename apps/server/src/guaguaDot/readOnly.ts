// oxlint-disable-next-line effecttsgo/node-builtin-import -- Dirent.isFile excludes links without following their targets.
import * as NodeFSP from "node:fs/promises";

export const goals = new Map([
  ["列出顶层文件", "返回文件名"],
  ["统计顶层文件", "返回文件数量"],
]);

// This is the entire executor capability set. Neither the path nor a command comes from Dot.
export async function inspectDemo(root: string, goal: string) {
  if (!goals.has(goal)) return { status: "blocked", summary: "Unsupported operation" };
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
    summary:
      goal === "统计顶层文件"
        ? `顶层文件共 ${files.length} 个`
        : `顶层文件 · ${files.join(", ") || "无"}`,
  };
}
