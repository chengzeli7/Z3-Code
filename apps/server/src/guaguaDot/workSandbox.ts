// oxlint-disable-next-line effecttsgo/node-builtin-import -- Direct exec, no shell, inherited descriptors or provider runtime.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pin the offline executables and the complete owner-approved execution policy.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exclusive creation in a fresh, empty linked worktree.
import * as NodeFS from "node:fs";

// Host provisioning only. The mirror is private, offline and independent of the live checkout.
// Both programs are standalone native binaries. Neither gets a filesystem handle to the checkout.
export interface WorkSandbox {
  readonly mirror: string;
  readonly base: string;
  readonly source: string;
  readonly worker: string;
  readonly verifier: string;
}

function digest(path: string) {
  if (NodeFS.realpathSync(path) !== path || !NodeFS.statSync(path).isFile())
    throw new Error("Invalid offline program");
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
  if (
    !NodeFS.existsSync(sandbox) ||
    NodeFS.realpathSync(mirror) !== mirror ||
    !mirror.endsWith("/z3-code.git") ||
    !/^[a-f0-9]{40}$/.test(base) ||
    !/^(apps|packages)\/[a-z0-9-]+\/src\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.tsx?$/.test(source) ||
    worker === verifier
  )
    throw new Error("Unavailable work sandbox");
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        profile,
        digest("/System/Library/Sandbox/Profiles/dyld-support.sb"),
        mirror,
        base,
        source,
        worker,
        digest(worker),
        verifier,
        digest(verifier),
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
  const git = (...args: string[]) =>
    invoke(
      "/usr/bin/git",
      [
        "--git-dir=" + mirror,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        ...args,
      ],
      signal,
    );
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
  if (NodeFS.existsSync(dest)) throw new Error("Worktree already exists");
  await git("worktree", "add", "--detach", "--no-checkout", dest, base);
  signal.throwIfAborted();
  if (NodeFS.realpathSync(dest) !== dest) throw new Error("Unexpected worktree");
  let path = dest;
  for (const folder of source.split("/").slice(0, -1)) {
    path += "/" + folder;
    NodeFS.mkdirSync(path, { mode: 0o700 });
  }
  NodeFS.writeFileSync(dest + "/" + source, candidate, { flag: "wx", mode: 0o600 });
}
