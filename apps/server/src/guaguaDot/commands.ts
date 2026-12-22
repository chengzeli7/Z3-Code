// oxlint-disable-next-line effecttsgo/node-builtin-import -- The socket bridge owns a POSIX process group including the snapshot script's children.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";

export type Run = (
  file: string,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
) => Promise<string>;

const maxBuffer = 512 * 1024;

// Do not inherit server credentials, Git overrides or a caller-controlled PATH.
const env = {
  HOME: NodeOS.homedir(),
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
  LC_ALL: "C",
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "core.fsmonitor",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "log.showSignature",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "status.showUntrackedFiles",
  GIT_CONFIG_VALUE_2: "all",
};

export const runCommand: Run = (file, args, cwd, signal) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = NodeChildProcess.spawn(file, args, {
      cwd,
      env,
      shell: false,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    let done = false;
    const finish = () => {
      if (done) return false;
      done = true;
      deadline.removeEventListener("abort", stop);
      return true;
    };
    const stop = () => {
      if (!finish()) return;
      child.stdout.destroy();
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
      reject(new Error("Read interrupted"));
    };
    deadline.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > maxBuffer) {
        stop();
      } else chunks.push(chunk);
    });
    child.stdout.once("error", stop);
    child.once("error", (error) => {
      if (!finish()) return;
      child.stdout.destroy();
      reject(error);
    });
    child.once("close", (code) => {
      if (!finish()) return;
      if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"));
      else reject(new Error("Read failed"));
    });
  });
