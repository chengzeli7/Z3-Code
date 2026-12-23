import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { assert, describe, it } from "vite-plus/test";

import { devAppPattern } from "./dev-app-cleanup.ts";
import {
  collectVerifiedDescendants,
  DEV_ELECTRON_OWNER_FILE,
  DEV_INSTANCE_FLAG_PREFIX,
  listProcesses,
  resolveDevElectronStateDir,
  verifyOwnedChildProcess,
  verifyStaleDevElectronRecord,
} from "./dev-electron-ownership.mjs";
import {
  makeDevelopmentEnvironmentScript,
  makeDevelopmentLauncherScript,
  resolveElectronBinaryPath,
  resolveMacLauncherPaths,
  writeDevelopmentLauncherScript,
} from "./electron-launcher.mjs";

describe("electron development launcher", () => {
  it("uses captured values only as fallbacks for a live runner environment", () => {
    const environmentScript = makeDevelopmentEnvironmentScript({
      VITE_DEV_SERVER_URL: "http://127.0.0.1:8526",
      T3CODE_PORT: "16566",
      T3CODE_HOME: "/tmp/t3",
      T3CODE_OTLP_PROTOCOL: "http/protobuf",
    });

    assert.include(
      environmentScript,
      "if [ -z \"${VITE_DEV_SERVER_URL:-}\" ]; then export VITE_DEV_SERVER_URL='http://127.0.0.1:8526'; fi",
    );
    assert.include(
      environmentScript,
      "if [ -z \"${T3CODE_OTLP_PROTOCOL:-}\" ]; then export T3CODE_OTLP_PROTOCOL='http/protobuf'; fi",
    );
    assert.notInclude(environmentScript, "\nexport VITE_DEV_SERVER_URL=");
  });

  it("keeps the launcher script free of volatile environment values", () => {
    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: "/repo/node_modules/electron/Electron",
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });

    assert.include(
      script,
      "if [ -f '/repo/apps/desktop/.electron-runtime/dev-environment.sh' ]; then . '/repo/apps/desktop/.electron-runtime/dev-environment.sh'; fi",
    );
    assert.notInclude(script, "VITE_DEV_SERVER_URL");
    assert.include(
      script,
      "exec '/repo/node_modules/electron/Electron' --t3code-dev-root='/repo/apps/desktop' '/repo/apps/desktop/dist-electron/main.cjs' \"$@\"",
    );
  });

  it("repairs Electron before loading the package entrypoint", () => {
    const calls = [];
    const electronPath = resolveElectronBinaryPath({
      ensureRuntime: () => {
        calls.push("ensure");
      },
      createRequire: () => (specifier) => {
        calls.push(`require:${specifier}`);
        return "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron";
      },
      moduleUrl: import.meta.url,
    });

    assert.equal(
      electronPath,
      "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
    );
    assert.deepEqual(calls, ["ensure", "require:electron"]);
  });

  it("keeps the native Electron executable name inside the branded macOS bundle", () => {
    const paths = resolveMacLauncherPaths(
      "/repo/apps/desktop/.electron-runtime/Z3 Code.app",
      "Z3 Code",
    );

    assert.equal(paths.launcherExecutableName, "Z3 Code Launcher");
    assert.equal(
      paths.launcherBinaryPath,
      "/repo/apps/desktop/.electron-runtime/Z3 Code.app/Contents/MacOS/Z3 Code Launcher",
    );
    assert.equal(
      paths.runtimeElectronBinaryPath,
      "/repo/apps/desktop/.electron-runtime/Z3 Code.app/Contents/MacOS/Electron",
    );

    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: paths.runtimeElectronBinaryPath,
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });
    assert.include(
      script,
      "exec '/repo/apps/desktop/.electron-runtime/Z3 Code.app/Contents/MacOS/Electron'",
    );
    assert.notInclude(script, "node_modules/electron");
  });

  it("restores execute permissions on an unchanged launcher", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-launcher-"));
    const launcherPath = NodePath.join(directory, "launcher");
    try {
      writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron");
      NodeFS.chmodSync(launcherPath, 0o644);

      assert.isFalse(writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron"));
      assert.equal(NodeFS.statSync(launcherPath).mode & 0o777, 0o755);
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});

// Supply inert imports so the real startup runs without launching Electron or signalling processes.
async function runDevElectronStartup({
  desktopDir = "/repo/apps/desktop",
  spawnSync,
  spawn,
  findDevApps,
  ...context
}) {
  const source = NodeFS.readFileSync(new URL("./dev-electron.mjs", import.meta.url), "utf8");
  const baseProcess = {
    env: { VITE_DEV_SERVER_URL: "http://localhost:1234" },
    execPath: "node",
    pid: 4343,
    ppid: 1,
    once: () => undefined,
    kill: () => true,
    exit: () => undefined,
  };
  await NodeVM.runInNewContext(
    `(async () => { ${source.replace(/^import\s[\s\S]*?;\n/gm, "")} })()`,
    {
      NodeChildProcess: {
        execFileSync: () => undefined,
        spawnSync: spawnSync ?? (() => ({ status: 1, stdout: "" })),
        spawn: spawn ?? (() => new NodeEvents.EventEmitter()),
      },
      NodeCrypto,
      NodeFS: {
        watch: () => ({ close: () => undefined }),
        existsSync: () => false,
        mkdirSync: () => undefined,
        readFileSync: () => {
          throw new Error("ENOENT");
        },
        writeFileSync: () => undefined,
        rmSync: () => undefined,
      },
      NodeOS: { platform: () => "linux", homedir: () => "/home/dev" },
      NodePath,
      DevAppCleanup: {
        findDevApps: (dir) => (findDevApps ? findDevApps(dir) : []),
        runDevAppCleanup: async (value) => value,
      },
      collectVerifiedDescendants,
      DEV_ELECTRON_OWNER_FILE,
      DEV_INSTANCE_FLAG_PREFIX,
      listProcesses,
      resolveDevElectronStateDir,
      verifyOwnedChildProcess,
      verifyStaleDevElectronRecord,
      desktopDir,
      resolveDevProtocolClient: () => null,
      resolveElectronLaunchCommand: (args) => ({ electronPath: "electron", args }),
      waitForResources: async () => undefined,
      console: { info() {}, warn() {}, error() {} },
      URL,
      ...makeFakeClock(),
      process: baseProcess,
      ...context,
    },
  );
}

function makeFakeClock() {
  let now = 0;
  let timers = [];
  const schedule = (callback, delay, repeat) => {
    const timer = { callback, due: now + (delay ?? 0), repeat: repeat ? (delay ?? 0) : null };
    timer.handle = { unref: () => timer.handle, ref: () => timer.handle };
    timers.push(timer);
    return timer.handle;
  };
  const clear = (handle) => {
    timers = timers.filter((timer) => timer.handle !== handle);
  };
  const flushMicrotasks = async () => {
    for (let index = 0; index < 50; index += 1) await Promise.resolve();
  };
  return {
    setTimeout: (callback, delay) => schedule(callback, delay, false),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearTimeout: clear,
    clearInterval: clear,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flushMicrotasks();
        const next = timers
          .filter((timer) => timer.due <= end)
          .toSorted((a, b) => a.due - b.due)[0];
        if (!next) break;
        now = next.due;
        if (next.repeat === null) clear(next.handle);
        else next.due = now + Math.max(next.repeat, 1);
        next.callback();
      }
      now = end;
      await flushMicrotasks();
    },
  };
}

function runBundleWatchScenario({ waitForResources, readBundle }) {
  const clock = makeFakeClock();
  const watch = { listener: undefined, launches: 0 };
  const startup = runDevElectronStartup({
    ...clock,
    console: { info() {}, warn() {} },
    NodeFS: {
      readFileSync: (path) => readBundle(path),
      watch(directory, _options, listener) {
        if (directory.endsWith("/dist-electron")) watch.listener = listener;
        return { close() {} };
      },
    },
    waitForResources,
    spawn: () => {
      watch.launches += 1;
      const app = new NodeEvents.EventEmitter();
      app.kill = (signal) => app.emit("exit", null, signal);
      return app;
    },
  });
  return { clock, watch, startup };
}

it("waits for the rebuilt entry before relaunching Electron", async () => {
  const ready = Promise.withResolvers();
  let readinessChecks = 0;
  let bundle = "v1";
  const { clock, watch, startup } = runBundleWatchScenario({
    waitForResources: () => (++readinessChecks === 1 ? Promise.resolve() : ready.promise),
    readBundle: () => bundle,
  });
  await startup;

  assert.isFunction(watch.listener);
  bundle = "v2";
  watch.listener("rename", "main.cjs");
  await clock.advance(1_000);
  assert.equal(watch.launches, 1);
  ready.resolve();
  await clock.advance(0);
  assert.equal(watch.launches, 2);
});

it("keeps Electron running when a rebuild leaves the bundle unchanged", async () => {
  const { clock, watch, startup } = runBundleWatchScenario({
    waitForResources: async () => undefined,
    readBundle: (path) => `contents of ${path}`,
  });
  await startup;

  watch.listener("change", "main.cjs");
  await clock.advance(1_000);
  assert.equal(watch.launches, 1);
});

it("dev supervisor stops Electron and exits once its parent process goes away", async () => {
  const clock = makeFakeClock();
  let ppid = 4242;
  const exitCodes = [];
  const appSignals = [];
  await runDevElectronStartup({
    ...clock,
    spawn: () => {
      const app = new NodeEvents.EventEmitter();
      app.pid = 5151;
      app.kill = (signal) => {
        appSignals.push(signal);
        app.emit("exit", null, signal);
      };
      return app;
    },
    process: {
      env: { VITE_DEV_SERVER_URL: "http://localhost:1234" },
      execPath: "node",
      pid: 4343,
      get ppid() {
        return ppid;
      },
      once: () => undefined,
      exit: (code) => {
        exitCodes.push(code);
      },
    },
  });

  await clock.advance(5_000);
  assert.deepEqual(appSignals, [], "supervisor stopped Electron while its parent was alive");

  // The launching process died without signalling us; the OS reparented the supervisor.
  ppid = 1;
  await clock.advance(5_000);

  assert.include(
    appSignals,
    "SIGTERM",
    "supervisor kept Electron running after its parent process went away",
  );
  assert.lengthOf(exitCodes, 1, "supervisor did not exit after its parent process went away");
});
describe("dev-electron ownership and state path isolation", () => {
  it("same checkout root with different homes sends zero pkill or cross-instance stop signals", async () => {
    const clock = makeFakeClock();
    const files = new Map();
    const pkillCalls = [];
    const signalledPids = [];
    const launchedByInstance = { a: [], b: [] };
    const startTime = "Sat Dec 12 13:30:01 2026";
    const processTableRows = new Map([
      [4100, { pid: 4100, ppid: 1, startTime, command: "node dev-electron.mjs" }],
      [4200, { pid: 4200, ppid: 1, startTime, command: "node dev-electron.mjs" }],
    ]);

    const formatPs = () =>
      [...processTableRows.values()]
        .map((row) => `${row.pid} ${row.ppid} ${row.startTime} ${row.command}`)
        .join("\n");

    const makeFsStub = () => ({
      watch: () => ({ close: () => undefined }),
      existsSync: (target) => files.has(target),
      mkdirSync: () => undefined,
      readFileSync: (target) => {
        if (!files.has(target)) throw new Error(`ENOENT: ${target}`);
        return files.get(target);
      },
      writeFileSync: (target, content) => {
        files.set(target, String(content));
      },
      rmSync: (target) => {
        files.delete(target);
      },
    });

    const signalHandlers = { a: new Map(), b: new Map() };
    const makeSpawn = (slot, basePid, supervisorPid) => (electronPath, args) => {
      const pid = basePid + launchedByInstance[slot].length;
      const app = new NodeEvents.EventEmitter();
      app.pid = pid;
      app.signals = [];
      app.kill = (signal) => {
        app.signals.push(signal);
        signalledPids.push({ slot, pid, signal, via: "childHandle" });
        processTableRows.delete(pid);
        app.emit("exit", null, signal);
      };
      processTableRows.set(pid, {
        pid,
        ppid: supervisorPid,
        startTime,
        command: `${electronPath} ${args.join(" ")}`,
      });
      launchedByInstance[slot].push(app);
      return app;
    };

    const makeSpawnSync = () => (command, args) => {
      if (command === "pkill") {
        pkillCalls.push({ command, args });
        return { status: 0, stdout: "" };
      }
      if (command === "ps") {
        return { status: 0, stdout: formatPs() };
      }
      return { status: 1, stdout: "" };
    };

    await runDevElectronStartup({
      ...clock,
      desktopDir: "/repo/apps/desktop",
      NodeFS: makeFsStub(),
      spawnSync: makeSpawnSync(),
      spawn: makeSpawn("a", 5100, 4100),
      process: {
        env: {
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
          T3CODE_HOME: "/tmp/home-a",
          T3CODE_HOME_EXPLICIT: "1",
        },
        execPath: "node",
        pid: 4100,
        ppid: 1,
        once: (event, handler) => signalHandlers.a.set(event, handler),
        kill: (pid, signal) => {
          signalledPids.push({ slot: "a", pid, signal, via: "process.kill" });
          return true;
        },
        exit: () => undefined,
      },
    });

    await runDevElectronStartup({
      ...clock,
      desktopDir: "/repo/apps/desktop",
      NodeFS: makeFsStub(),
      spawnSync: makeSpawnSync(),
      spawn: makeSpawn("b", 5200, 4200),
      process: {
        env: {
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5734",
          T3CODE_HOME: "/tmp/home-b",
          T3CODE_HOME_EXPLICIT: "1",
        },
        execPath: "node",
        pid: 4200,
        ppid: 1,
        once: (event, handler) => signalHandlers.b.set(event, handler),
        kill: (pid, signal) => {
          signalledPids.push({ slot: "b", pid, signal, via: "process.kill" });
          return true;
        },
        exit: () => undefined,
      },
    });

    // Shut down instance B; instance A's Electron (5100) must receive zero signals.
    signalHandlers.b.get("SIGTERM")?.();
    await clock.advance(2_000);

    assert.deepEqual(pkillCalls, []);
    assert.deepEqual(launchedByInstance.a[0].signals, []);
    assert.deepEqual(launchedByInstance.b[0].signals, ["SIGTERM"]);
    assert.isFalse(signalledPids.some((entry) => entry.pid === 5100));
  });

  it("resolves default new (.z3-code) and legacy (.ze-code) state dirs without silently flipping to userdata", () => {
    const fresh = resolveDevElectronStateDir({
      env: {},
      homeDirectory: "/Users/alice",
      pathModule: NodePath.posix,
      pathExists: () => false,
    });
    assert.deepEqual(fresh, {
      baseDir: "/Users/alice/.z3-code",
      baseDirIsExplicit: false,
      stateDir: "/Users/alice/.z3-code/dev",
    });

    const legacy = resolveDevElectronStateDir({
      env: {},
      homeDirectory: "/Users/alice",
      pathModule: NodePath.posix,
      pathExists: (target) => target === "/Users/alice/.ze-code",
    });
    assert.deepEqual(legacy, {
      baseDir: "/Users/alice/.ze-code",
      baseDirIsExplicit: false,
      stateDir: "/Users/alice/.ze-code/dev",
    });

    const both = resolveDevElectronStateDir({
      env: {},
      homeDirectory: "/Users/alice",
      pathModule: NodePath.posix,
      pathExists: (target) =>
        target === "/Users/alice/.z3-code" || target === "/Users/alice/.ze-code",
    });
    assert.deepEqual(both, {
      baseDir: "/Users/alice/.z3-code",
      baseDirIsExplicit: false,
      stateDir: "/Users/alice/.z3-code/dev",
    });

    const implicitOverride = resolveDevElectronStateDir({
      env: { T3CODE_HOME: "/Users/alice/.ze-code", T3CODE_HOME_EXPLICIT: "0" },
      homeDirectory: "/Users/alice",
      pathModule: NodePath.posix,
      pathExists: () => true,
    });
    assert.deepEqual(implicitOverride, {
      baseDir: "/Users/alice/.ze-code",
      baseDirIsExplicit: false,
      stateDir: "/Users/alice/.ze-code/dev",
    });

    const explicitCustom = resolveDevElectronStateDir({
      env: { T3CODE_HOME: "/tmp/custom-home" },
      homeDirectory: "/Users/alice",
      pathModule: NodePath.posix,
      pathExists: () => false,
    });
    assert.deepEqual(explicitCustom, {
      baseDir: "/tmp/custom-home",
      baseDirIsExplicit: true,
      stateDir: "/tmp/custom-home/userdata",
    });
  });

  it("different checkout root sharing the same home preserves the recorded process with zero stop signals", async () => {
    const warnings = [];
    const signalled = [];
    const ownerFilePath = "/tmp/shared-home/userdata/dev-electron-owner.json";
    const otherInstanceId = "other-instance-1";
    const startTime = "Sat Dec 12 13:30:01 2026";
    const files = new Map([
      [
        ownerFilePath,
        JSON.stringify({
          version: 1,
          instanceId: otherInstanceId,
          desktopDir: "/other-checkout/apps/desktop",
          stateDir: "/tmp/shared-home/userdata",
          supervisorPid: 9001,
          supervisorStartTime: startTime,
          childPid: 9002,
          childStartTime: startTime,
        }),
      ],
    ]);

    const psOutput = [
      `9002 1 ${startTime} electron --t3code-dev-instance=${otherInstanceId} --t3code-dev-root=/other-checkout/apps/desktop dist-electron/main.cjs`,
    ].join("\n");

    await runDevElectronStartup({
      desktopDir: "/repo-b/apps/desktop",
      console: {
        info() {},
        warn(message) {
          warnings.push(String(message));
        },
      },
      NodeFS: {
        watch: () => ({ close: () => undefined }),
        existsSync: (target) => files.has(target),
        mkdirSync: () => undefined,
        readFileSync: (target) => {
          if (!files.has(target)) throw new Error("ENOENT");
          return files.get(target);
        },
        writeFileSync: (target, content) => files.set(target, String(content)),
        rmSync: (target) => files.delete(target),
      },
      spawnSync: (command) =>
        command === "ps" ? { status: 0, stdout: psOutput } : { status: 1, stdout: "" },
      spawn: () => {
        const app = new NodeEvents.EventEmitter();
        app.pid = 9100;
        app.kill = () => undefined;
        return app;
      },
      process: {
        env: {
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
          T3CODE_HOME: "/tmp/shared-home",
        },
        execPath: "node",
        pid: 9099,
        ppid: 1,
        once: () => undefined,
        kill: (pid, signal) => {
          signalled.push({ pid, signal });
          return true;
        },
        exit: () => undefined,
      },
    });

    assert.deepEqual(signalled, []);
    assert.isTrue(warnings.some((entry) => entry.includes("desktop-dir-mismatch")));
  });

  it("relaunches with a fresh instance identity after an abnormal Electron exit without signalling the dead PID", async () => {
    const clock = makeFakeClock();
    const launched = [];
    const killedPids = [];

    await runDevElectronStartup({
      ...clock,
      spawn: (_electronPath, args) => {
        const app = new NodeEvents.EventEmitter();
        app.pid = 6100 + launched.length;
        app.args = args;
        app.kill = (signal) => {
          killedPids.push({ pid: app.pid, signal });
          app.emit("exit", null, signal);
        };
        launched.push(app);
        return app;
      },
      process: {
        env: {
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
          T3CODE_HOME: "/tmp/abnormal-exit-home",
        },
        execPath: "node",
        pid: 6000,
        ppid: 1,
        once: () => undefined,
        kill: (pid, signal) => {
          killedPids.push({ pid, signal });
          return true;
        },
        exit: () => undefined,
      },
    });

    assert.lengthOf(launched, 1);
    const firstFlag = launched[0].args.find((arg) => arg.startsWith(DEV_INSTANCE_FLAG_PREFIX));
    assert.isString(firstFlag);

    // Simulate abnormal crash of Electron (first backoff is 1s).
    launched[0].emit("exit", 1, null);
    await clock.advance(1_500);

    assert.lengthOf(launched, 2);
    const secondFlag = launched[1].args.find((arg) => arg.startsWith(DEV_INSTANCE_FLAG_PREFIX));
    assert.isString(secondFlag);
    assert.notEqual(secondFlag, firstFlag);
    assert.deepEqual(killedPids, []);
  });

  it("sends zero stop signals when a recorded PID or held PID has been reused by another process", async () => {
    const clock = makeFakeClock();
    const warnings = [];
    const signalled = [];
    const ownerFilePath = "/tmp/pid-reuse-home/userdata/dev-electron-owner.json";
    const files = new Map([
      [
        ownerFilePath,
        JSON.stringify({
          version: 1,
          instanceId: "dead-instance-1",
          desktopDir: "/repo/apps/desktop",
          stateDir: "/tmp/pid-reuse-home/userdata",
          supervisorPid: 7001,
          supervisorStartTime: "Sat Dec 12 12:00:00 2026",
          childPid: 7002,
          childStartTime: "Sat Dec 12 12:00:01 2026",
        }),
      ],
    ]);

    let psOutput =
      "7002 1 Sat Dec 12 13:45:00 2026 /usr/bin/unrelated-service --daemon\n" +
      "7100 1 Sat Dec 12 13:45:01 2026 node dev-electron.mjs";

    let activeApp = null;
    const signalHandlers = new Map();

    await runDevElectronStartup({
      ...clock,
      desktopDir: "/repo/apps/desktop",
      console: {
        info() {},
        warn(message) {
          warnings.push(String(message));
        },
      },
      NodeFS: {
        watch: () => ({ close: () => undefined }),
        existsSync: (target) => files.has(target),
        mkdirSync: () => undefined,
        readFileSync: (target) => {
          if (!files.has(target)) throw new Error("ENOENT");
          return files.get(target);
        },
        writeFileSync: (target, content) => files.set(target, String(content)),
        rmSync: (target) => files.delete(target),
      },
      spawnSync: (command) =>
        command === "ps" ? { status: 0, stdout: psOutput } : { status: 1, stdout: "" },
      spawn: (_electronPath, args) => {
        const app = new NodeEvents.EventEmitter();
        app.pid = 7200;
        app.kill = (signal) => {
          signalled.push({ pid: app.pid, signal, via: "childHandle" });
        };
        activeApp = app;
        const instanceArg = args.find((arg) => arg.startsWith(DEV_INSTANCE_FLAG_PREFIX));
        psOutput = [
          "7002 1 Sat Dec 12 13:45:00 2026 /usr/bin/unrelated-service --daemon",
          "7100 1 Sat Dec 12 13:45:01 2026 node dev-electron.mjs",
          `7200 7100 Sat Dec 12 13:45:02 2026 electron ${instanceArg}`,
        ].join("\n");
        return app;
      },
      process: {
        env: {
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
          T3CODE_HOME: "/tmp/pid-reuse-home",
        },
        execPath: "node",
        pid: 7100,
        ppid: 1,
        once: (event, handler) => signalHandlers.set(event, handler),
        kill: (pid, signal) => {
          signalled.push({ pid, signal, via: "process.kill" });
          return true;
        },
        exit: () => undefined,
      },
    });

    // Startup must not touch reused PID 7002.
    assert.deepEqual(signalled, []);
    assert.isTrue(warnings.some((entry) => entry.includes("start-time-mismatch")));

    // Now simulate PID 7200 being reused by an unrelated process before shutdown signals it.
    assert.isNotNull(activeApp);
    psOutput = [
      "7002 1 Sat Dec 12 13:45:00 2026 /usr/bin/unrelated-service --daemon",
      "7100 1 Sat Dec 12 13:45:01 2026 node dev-electron.mjs",
      "7200 1 Sat Dec 12 13:59:59 2026 /usr/bin/other-unrelated-process",
    ].join("\n");

    signalHandlers.get("SIGTERM")?.();
    await clock.advance(3_000);

    assert.deepEqual(signalled, []);
    assert.isTrue(warnings.some((entry) => entry.includes("parent-mismatch")));
  });

  it("stops a verified orphaned Electron process from the same root and state dir once its supervisor is dead", () => {
    const startTime = "Sat Dec 12 13:30:01 2026";
    const processTable = new Map([
      [
        8002,
        {
          pid: 8002,
          ppid: 1,
          startTime,
          command:
            "electron --t3code-dev-instance=orphan-1 --t3code-dev-root=/repo/apps/desktop dist-electron/main.cjs",
        },
      ],
      [
        8003,
        {
          pid: 8003,
          ppid: 8002,
          startTime,
          command: "electron-helper --type=renderer",
        },
      ],
    ]);

    const verdict = verifyStaleDevElectronRecord({
      processTable,
      record: {
        version: 1,
        instanceId: "orphan-1",
        desktopDir: "/repo/apps/desktop",
        stateDir: "/tmp/home-a/userdata",
        supervisorPid: 8001,
        supervisorStartTime: startTime,
        childPid: 8002,
        childStartTime: startTime,
      },
      desktopDir: "/repo/apps/desktop",
      stateDir: "/tmp/home-a/userdata",
      currentPid: 8100,
    });

    assert.deepEqual(verdict, {
      action: "stop",
      pid: 8002,
      descendants: [8003],
    });
  });

  it("refuses to signal an unverified child under the same supervisor ppid during shutdown", async () => {
    const clock = makeFakeClock();
    const warnings = [];
    const signalled = [];
    const signalHandlers = new Map();
    let psOutput = "9100 1 Sat Dec 12 13:45:01 2026 node dev-electron.mjs";

    await runDevElectronStartup({
      ...clock,
      desktopDir: "/repo/apps/desktop",
      console: {
        info() {},
        warn(message) {
          warnings.push(String(message));
        },
      },
      spawnSync: (command) =>
        command === "ps" ? { status: 0, stdout: psOutput } : { status: 1, stdout: "" },
      spawn: (_electronPath, args) => {
        const app = new NodeEvents.EventEmitter();
        app.pid = 9200;
        app.kill = (signal) => {
          signalled.push({ pid: app.pid, signal, via: "childHandle" });
        };
        const instanceArg = args.find((arg) => arg.startsWith(DEV_INSTANCE_FLAG_PREFIX));
        psOutput = [
          "9100 1 Sat Dec 12 13:45:01 2026 node dev-electron.mjs",
          `9200 9100 Sat Dec 12 13:45:02 2026 electron ${instanceArg}`,
        ].join("\n");
        return app;
      },
      process: {
        env: {
          VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
          T3CODE_HOME: "/tmp/same-ppid-reuse-home",
        },
        execPath: "node",
        pid: 9100,
        ppid: 1,
        once: (event, handler) => signalHandlers.set(event, handler),
        kill: (pid, signal) => {
          signalled.push({ pid, signal, via: "process.kill" });
          return true;
        },
        exit: () => undefined,
      },
    });

    // Simulate PID 9200 still having ppid 9100 (and a child 9201) but with a different start time and command.
    psOutput = [
      "9100 1 Sat Dec 12 13:45:01 2026 node dev-electron.mjs",
      "9200 9100 Sat Dec 12 13:59:59 2026 /usr/bin/unrelated-child",
      "9201 9200 Sat Dec 12 13:59:59 2026 /usr/bin/unrelated-grandchild",
    ].join("\n");

    signalHandlers.get("SIGTERM")?.();
    await clock.advance(4_000);

    assert.deepEqual(signalled, []);
    assert.isTrue(warnings.some((entry) => entry.includes("start-time-mismatch")));
  });

  it("backs off repeated quick exits with diagnostic holder note and stops until rebuild", async () => {
    const clock = makeFakeClock();
    const launched = [];
    const errors = [];
    const signalled = [];
    let watchListener = null;

    await runDevElectronStartup({
      ...clock,
      findDevApps: () => [9999],
      console: {
        info() {},
        warn() {},
        error(message) {
          errors.push(String(message));
        },
      },
      NodeFS: {
        watch(directory, _options, listener) {
          if (directory.endsWith("/dist-electron")) watchListener = listener;
          return { close: () => undefined };
        },
        existsSync: () => false,
        mkdirSync: () => undefined,
        readFileSync: () => "v1",
        writeFileSync: () => undefined,
        rmSync: () => undefined,
      },
      spawn: (_electronPath, args) => {
        const app = new NodeEvents.EventEmitter();
        app.pid = 7500 + launched.length;
        app.args = args;
        app.kill = (signal) => {
          signalled.push({ pid: app.pid, signal });
          app.emit("exit", null, signal);
        };
        launched.push(app);
        return app;
      },
      process: {
        env: { VITE_DEV_SERVER_URL: "http://127.0.0.1:5733" },
        execPath: "node",
        pid: 7400,
        ppid: 1,
        once: () => undefined,
        kill: (pid, signal) => {
          signalled.push({ pid, signal });
          return true;
        },
        exit: () => undefined,
      },
    });

    assert.lengthOf(launched, 1);
    launched[0].emit("exit", 1, null);
    await clock.advance(1_100);
    assert.lengthOf(launched, 2);

    launched[1].emit("exit", 1, null);
    await clock.advance(2_100);
    assert.lengthOf(launched, 3);

    // Third quick exit hits maxQuickExits=3: stops relaunching and never kills holder 9999.
    launched[2].emit("exit", 1, null);
    await clock.advance(10_000);
    assert.lengthOf(launched, 3);
    assert.deepEqual(signalled, []);
    assert.isTrue(errors.some((line) => line.includes("9999") && line.includes("Not relaunching")));

    // A rebuild resets quickExits and relaunches cleanly.
    assert.isFunction(watchListener);
    watchListener("change", "main.cjs");
    await clock.advance(500);
    assert.lengthOf(launched, 4);
  });
});

it
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Native pgrep is unavailable on Windows.
  .skipIf(NodeOS.platform() === "win32")
  .each([
    "/tmp/t3-feature.one/apps/desktop",
    "/tmp/t3-feature.one [two](three)+?^${four}|back\\slash*/apps/desktop",
  ])("dev cleanup matches only the literal root argument: %s", async (desktopDir) => {
  const pattern = devAppPattern(desktopDir);
  const flag = `--t3code-dev-root=${desktopDir}`;
  const argvCases = [
    [flag],
    [flag, "main.cjs"],
    [flag.replace(".one", "Xone")],
    [`${flag}-two`],
    [`prefix${flag}`],
    [`--t3code-dev-root=/other${desktopDir}`],
  ];
  const children = [];
  try {
    for (const args of argvCases) {
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-e", "process.send('ready'); setInterval(() => {}, 1000)", "--", ...args],
        { stdio: ["ignore", "ignore", "inherit", "ipc"] },
      );
      children.push(child);
      await Promise.race([
        NodeEvents.once(child, "message"),
        NodeEvents.once(child, "exit").then(() => {
          throw new Error("Fixture exited before readiness");
        }),
      ]);
    }
    // Use the native ERE engine, but never execute the launcher's signal-producing command.
    const result = NodeChildProcess.spawnSync(
      "pgrep",
      ["-P", String(process.pid), "-f", "--", pattern],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const matches = result.stdout.trim().split(/\s+/).map(Number);
    assert.sameMembers(
      matches,
      children.slice(0, 2).map((child) => child.pid),
    );
  } finally {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = NodeEvents.once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }),
    );
  }
});

it.skipIf(!NodeFS.existsSync("/bin/sh") || !NodeFS.existsSync("/usr/bin/touch"))(
  "hands a daily Dock launch to the supervisor without starting a lock competitor",
  () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "daily-launch-"));
    try {
      const daily = NodePath.join(home, ".z3-code-dot/state/z3-daily");
      const state = NodePath.join(daily, "userdata");
      NodeFS.mkdirSync(state, { recursive: true });
      const environmentFilePath = NodePath.join(home, "dev-environment.sh");
      NodeFS.writeFileSync(
        environmentFilePath,
        makeDevelopmentEnvironmentScript({
          T3CODE_HOME: daily,
          Z3_GUAGUA_DOT: "1",
        }),
      );
      const script = makeDevelopmentLauncherScript({
        electronBinaryPath: "/bin/echo",
        mainEntryPath: "/repo/main.cjs",
        desktopRoot: "/repo",
        environmentFilePath,
      });
      const launch = (args, overrides = {}) =>
        NodeChildProcess.execFileSync("/bin/sh", ["-c", script, "launcher", ...args], {
          env: { HOME: home, ...overrides },
          encoding: "utf8",
        });
      assert.equal(launch([]), "");
      assert.isTrue(NodeFS.existsSync(NodePath.join(state, "dev-electron-reopen")));
      assert.include(
        launch(["--t3code-dev-supervised", "--t3code-dev-instance=test"]),
        "--t3code-dev-instance=test",
      );
      assert.include(launch([], { T3CODE_HOME: "/tmp/other" }), "/repo/main.cjs");
      assert.equal(
        NodeChildProcess.execFileSync(
          "/bin/sh",
          ["-c", '. "$1"; echo "$Z3_GUAGUA_DOT"', "test", environmentFilePath],
          { env: { Z3_GUAGUA_DOT: "0" }, encoding: "utf8" },
        ).trim(),
        "0",
      );
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  },
);

it("waits out a slow daily backend and coalesces Dock reopen requests after a clean exit", async () => {
  const clock = makeFakeClock();
  const daily = "/home/dev/.z3-code-dot/state/z3-daily";
  const apps = [];
  let busy = true;
  let reopen;
  const startup = runDevElectronStartup({
    ...clock,
    NodeOS: { platform: () => "darwin", homedir: () => "/home/dev" },
    NodeSqlite: {
      DatabaseSync: class {
        exec() {}
        prepare() {
          return {
            get() {
              if (busy) throw Object.assign(new Error("locked"), { errcode: 5 });
            },
          };
        }
        close() {}
      },
    },
    process: {
      pid: 12,
      ppid: 11,
      execPath: "node",
      once() {},
      env: { VITE_DEV_SERVER_URL: "http://localhost:1234", T3CODE_HOME: daily, Z3_GUAGUA_DOT: "1" },
    },
    NodeFS: {
      watch(dir, _options, callback) {
        if (dir === daily + "/userdata") reopen = () => callback("change", "dev-electron-reopen");
        return { close() {} };
      },
    },
    spawn(_path, args, options) {
      assert.include(args, "--t3code-dev-supervised");
      assert.equal(options.env.Z3_GUAGUA_DOT, "1");
      const app = new NodeEvents.EventEmitter();
      apps.push(app);
      return app;
    },
  });
  await clock.advance(12_000);
  assert.isEmpty(apps);
  busy = false;
  await clock.advance(300);
  await startup;
  reopen();
  await clock.advance(500);
  assert.lengthOf(apps, 1);
  apps[0].emit("exit", 0, null);
  reopen();
  reopen();
  await clock.advance(500);
  assert.lengthOf(apps, 2);
});
