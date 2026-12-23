// oxlint-disable-next-line effecttsgo/node-builtin-import -- Direct exec, no shell, inherited descriptors or provider runtime.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pin the offline executables and the complete owner-approved execution policy.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exclusive creation in a fresh, empty linked worktree.
import * as NodeFS from "node:fs";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

// Host provisioning only. The mirror is private, offline and independent of the live checkout.
// Both programs are standalone native binaries. Neither gets a filesystem handle to the checkout.
export interface WorkSandbox {
  readonly mirror: string;
  readonly base: string;
  readonly source: string;
  readonly worker: string;
  readonly verifier: string;
}

function privateDirectory(path: string, uid: number) {
  const stat = NodeFS.lstatSync(path);
  if (
    !stat.isDirectory() ||
    stat.uid !== uid ||
    (stat.mode & 0o077) !== 0 ||
    NodeFS.realpathSync(path) !== path
  )
    throw new Error("Expected private work directory");
}

function digest(path: string, uid: number, executable = false) {
  const stat = NodeFS.lstatSync(path);
  if (
    NodeFS.realpathSync(path) !== path ||
    !stat.isFile() ||
    stat.nlink !== 1 ||
    (stat.uid !== 0 && stat.uid !== uid) ||
    (stat.mode & 0o6022) !== 0
  )
    throw new Error("Unsafe offline file");
  if (executable) NodeFS.accessSync(path, NodeFS.constants.X_OK);
  return NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(path)).digest("hex");
}

const sandbox = "/usr/bin/sandbox-exec";
const profile = `(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-exec (literal (param "PROGRAM")))
(allow file-read* file-map-executable (literal (param "PROGRAM")))`;

export function sandboxId(config: WorkSandbox) {
  const { mirror, base, source, worker, verifier } = config;
  const uid = Effect.runSync(HostProcess.UserId);
  if (
    Effect.runSync(HostProcess.Platform) !== "darwin" ||
    uid === undefined ||
    !mirror.endsWith("/z3-code.git") ||
    !/^[a-f0-9]{40}$/.test(base) ||
    !/^(apps|packages)\/[a-z0-9-]+\/src\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.tsx?$/.test(source) ||
    worker === verifier
  )
    throw new Error("Unavailable work sandbox");
  privateDirectory(mirror, uid);
  privateDirectory(mirror.slice(0, -"/z3-code.git".length), uid);
  for (const name of ["alternates", "http-alternates"]) {
    if (NodeFS.lstatSync(mirror + "/objects/info/" + name, { throwIfNoEntry: false }))
      throw new Error("Shared Git objects are not permitted");
  }
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        profile,
        digest(sandbox, 0, true),
        digest("/System/Library/Sandbox/Profiles/dyld-support.sb", 0),
        digest(mirror + "/config", uid),
        mirror,
        base,
        source,
        worker,
        digest(worker, uid, true),
        verifier,
        digest(verifier, uid, true),
      ]),
    )
    .digest("hex");
}

function invoke(file: string, args: string[], signal: AbortSignal, input = "") {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const child = NodeChildProcess.execFile(
      file,
      args,
      {
        cwd: "/",
        env: {
          PATH: "/usr/bin:/bin",
          LC_ALL: "C",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_ALLOW_PROTOCOL: "",
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        shell: false,
        signal,
        killSignal: "SIGKILL",
        timeout: 30000,
        maxBuffer: 512 * 1024,
      },
      (error, output) => (error ? reject(new Error("Offline operation failed")) : resolve(output)),
    );
    child.stdin?.on("error", () => child.kill("SIGKILL"));
    child.stdin?.end(input);
  });
}

export async function runIsolatedWork(
  config: WorkSandbox,
  job: { taskId: string; goal: string; acceptanceCriteria: string },
  signal: AbortSignal,
  policy: string,
) {
  const { mirror, base, source, worker, verifier } = config;
  if (sandboxId(config) !== policy) throw new Error("Offline policy changed");
  if (!/^[a-zA-Z0-9-]{1,64}$/.test(job.taskId)) throw new Error("Invalid job");
  const runGit = (operationSignal: AbortSignal, ...args: string[]) => {
    if (sandboxId(config) !== policy) throw new Error("Offline policy changed");
    return invoke(
      "/usr/bin/git",
      [
        "--git-dir=" + mirror,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        ...args,
      ],
      operationSignal,
    );
  };
  const git = (...args: string[]) => runGit(signal, ...args);
  if ((await git("rev-parse", "--is-bare-repository")).trim() !== "true")
    throw new Error("Expected offline mirror");
  const original = await git("cat-file", "blob", base + ":" + source);
  // Data in, bounded data out. Never execute generated code in the broker.
  const offline = (program: string, data: object) => {
    if (sandboxId(config) !== policy) throw new Error("Offline policy changed");
    return invoke(
      sandbox,
      ["-D", "PROGRAM=" + program, "-p", profile, program],
      signal,
      JSON.stringify(data),
    );
  };
  const candidate = await offline(worker, {
    goal: job.goal,
    acceptanceCriteria: job.acceptanceCriteria,
    source,
    original,
  });
  if (
    !candidate.trim() ||
    candidate === original ||
    (await offline(verifier, { source, original, candidate })) !== "PASS\n"
  )
    throw new Error("No verified change");
  signal.throwIfAborted();
  // No checkout filters, hooks, tracked links or workspace scripts. Only the selected file is materialized.
  const dest = mirror + "." + job.taskId;
  NodeFS.mkdirSync(dest, { mode: 0o700 });
  const created: string[] = [];
  let registered = false;
  try {
    await git("worktree", "add", "--detach", "--no-checkout", dest, base);
    registered = true;
    signal.throwIfAborted();
    if (NodeFS.realpathSync(dest) !== dest) throw new Error("Unexpected worktree");
    let path = dest;
    for (const folder of source.split("/").slice(0, -1)) {
      path += "/" + folder;
      NodeFS.mkdirSync(path, { mode: 0o700 });
      created.push(path);
    }
    NodeFS.writeFileSync(dest + "/" + source, candidate, { flag: "wx", mode: 0o600 });
  } catch (error) {
    // Only undo empty directories we created. Never force-remove an ambiguous or dirty tree.
    try {
      if (NodeFS.realpathSync(dest) === dest) {
        for (const path of created.reverse()) NodeFS.rmdirSync(path);
        const files = NodeFS.readdirSync(dest);
        if (!files.length) NodeFS.rmdirSync(dest);
        else if (registered && files.length === 1 && files[0] === ".git")
          await runGit(AbortSignal.timeout(3000), "worktree", "remove", dest);
      }
    } catch {
      // Leave partial output for inspection and preserve the original failure.
    }
    throw error;
  }
}
