import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DEV_ELECTRON_OWNER_FILE,
  DEV_INSTANCE_FLAG_PREFIX,
  listProcesses,
  resolveDevElectronStateDir,
  verifyOwnedChildProcess,
  verifyStaleDevElectronRecord,
} from "./dev-electron-ownership.mjs";
import {
  desktopDir,
  resolveDevProtocolClient,
  resolveElectronLaunchCommand,
} from "./electron-launcher.mjs";
import { waitForResources } from "./wait-for-resources.mjs";

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim();
if (!devServerUrl) {
  throw new Error("VITE_DEV_SERVER_URL is required for desktop development.");
}

const devServer = new URL(devServerUrl);
const port = Number.parseInt(devServer.port, 10);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error(`VITE_DEV_SERVER_URL must include an explicit port: ${devServerUrl}`);
}

const requiredFiles = [
  "dist-electron/main.cjs",
  "dist-electron/electron/WindowsForegroundFocusWorker.cjs",
  "dist-electron/preload.cjs",
  "dist-electron/snapShot/GlobalShiftShortcutWorker.cjs",
  "dist-electron/snapShot/RegionSnapShotWorker.cjs",
  "dist-electron/snapShot/SnapShotAccessibilityWorker.cjs",
  "../server/dist/bin.mjs",
];
const watchedDirectories = [
  { directory: "dist-electron", files: new Set(["main.cjs", "preload.cjs"]) },
  {
    directory: "dist-electron/electron",
    files: new Set(["WindowsForegroundFocusWorker.cjs"]),
  },
  {
    directory: "dist-electron/snapShot",
    files: new Set([
      "GlobalShiftShortcutWorker.cjs",
      "RegionSnapShotWorker.cjs",
      "SnapShotAccessibilityWorker.cjs",
    ]),
  },
  { directory: "../server/dist", files: new Set(["bin.mjs"]) },
];
const forcedShutdownTimeoutMs = 1_500;
const restartDebounceMs = 120;
const childTreeGracePeriodMs = 1_200;
const remoteDebuggingPort = process.env.T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT?.trim();
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone dev script has no Effect runtime.
const hostPlatform = NodeOS.platform();
const parentPid = process.ppid;
const parentWatchIntervalMs = 1_000;

const { stateDir } = resolveDevElectronStateDir({
  env: process.env,
  homeDirectory: typeof NodeOS.homedir === "function" ? NodeOS.homedir() : "",
  pathModule: NodePath,
  pathExists: typeof NodeFS.existsSync === "function" ? NodeFS.existsSync : undefined,
});
const ownerRecordPath = NodePath.join(stateDir, DEV_ELECTRON_OWNER_FILE);

NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-browser-secret.mjs")],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-apple-speech.mjs")],
  { stdio: "inherit" },
);

const waitForAppResources = () =>
  waitForResources({
    baseDir: desktopDir,
    files: requiredFiles,
    tcpHost: devServer.hostname,
    tcpPort: port,
  });
await waitForAppResources();

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const devProtocolClient = resolveDevProtocolClient();
if (devProtocolClient) {
  childEnv.T3CODE_DESKTOP_APP_USER_MODEL_ID = devProtocolClient.appBundleId;
  childEnv.T3CODE_DESKTOP_PROTOCOL_REGISTRATION_MANAGED = "1";
}

let shuttingDown = false;
let restartTimer = null;
let currentApp = null;
let currentAppRecord = null;
const ownedChildRecords = new Set();
const rejectedPids = new Set();
let restartQueue = Promise.resolve();
let restartRequest = 0;
let launchedFingerprint = null;
const expectedExits = new WeakSet();
const watchers = [];

function snapshotProcessTable() {
  return listProcesses({
    spawnSync: NodeChildProcess.spawnSync,
    hostPlatform,
    env: process.env,
  });
}

function sendSignalToPid(pid, signal) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
    return false;
  }
  if (typeof process.kill !== "function") {
    return false;
  }
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ESRCH") {
      return false;
    }
    return false;
  }
}

function readOwnerRecord() {
  if (typeof NodeFS.readFileSync !== "function") {
    return null;
  }
  try {
    return JSON.parse(NodeFS.readFileSync(ownerRecordPath, "utf8"));
  } catch {
    return null;
  }
}

function writeOwnerRecord(record) {
  if (typeof NodeFS.mkdirSync !== "function" || typeof NodeFS.writeFileSync !== "function") {
    return;
  }
  try {
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(ownerRecordPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  } catch {
    // Non-fatal: the held ChildProcess handle still tracks the active child.
  }
}

function clearOwnerRecord(instanceId) {
  if (typeof NodeFS.rmSync !== "function") {
    return;
  }
  const existing = readOwnerRecord();
  if (!existing || existing.instanceId !== instanceId) {
    return;
  }
  try {
    NodeFS.rmSync(ownerRecordPath, { force: true });
  } catch {
    // Ignore best-effort cleanup failure.
  }
}

function reconcileStaleDevElectronRecord() {
  if (hostPlatform === "win32") {
    return;
  }

  const record = readOwnerRecord();
  if (!record) {
    return;
  }

  const processTable = snapshotProcessTable();
  const verdict = verifyStaleDevElectronRecord({
    processTable,
    record,
    desktopDir,
    stateDir,
    currentPid: process.pid,
  });

  if (verdict.action === "stop") {
    for (const descendantPid of verdict.descendants) {
      sendSignalToPid(descendantPid, "SIGTERM");
    }
    sendSignalToPid(verdict.pid, "SIGTERM");
    return;
  }

  if (verdict.action === "preserve") {
    console.warn(
      `[dev-electron] Preserving PID ${String(verdict.pid)} from previous owner record (${verdict.reason}); refusing to signal an unverified process.`,
    );
  }
}

function signalVerifiedAppRecord(record, signal) {
  if (!record || record.exited) {
    return;
  }
  if (typeof record.pid === "number" && rejectedPids.has(record.pid)) {
    return;
  }

  const processTable = snapshotProcessTable();
  if (processTable !== null && typeof record.pid === "number") {
    const verification = verifyOwnedChildProcess({
      processTable,
      pid: record.pid,
      expectedParentPid: process.pid,
      expectedStartTime: record.childStartTime,
      expectedInstanceId: record.instanceId,
    });
    if (!verification.owned) {
      if (verification.reason !== "not-running") {
        rejectedPids.add(record.pid);
        console.warn(
          `[dev-electron] Skipping ${signal} for PID ${String(record.pid)} (${verification.reason}); refusing to signal an unverified process.`,
        );
      }
      return;
    }
    for (const descendantPid of verification.descendants) {
      if (!rejectedPids.has(descendantPid)) {
        sendSignalToPid(descendantPid, signal);
      }
    }
  }

  if (!record.exited && typeof record.app.kill === "function") {
    record.app.kill(signal);
  }
}

// Builds in this checkout rewrite outputs with identical bytes; restarting on mtime alone kills the app.
function readBundleFingerprint() {
  const hash = NodeCrypto.createHash("sha256");
  for (const file of requiredFiles) {
    try {
      hash.update(NodeFS.readFileSync(NodePath.join(desktopDir, file)));
    } catch {
      hash.update("missing");
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

function startApp() {
  if (shuttingDown || currentApp !== null) {
    return;
  }

  launchedFingerprint = readBundleFingerprint();
  const instanceId = NodeCrypto.randomUUID();
  const instanceFlag = `${DEV_INSTANCE_FLAG_PREFIX}${instanceId}`;

  const electronArgs = [
    ...(remoteDebuggingPort ? [`--remote-debugging-port=${remoteDebuggingPort}`] : []),
    instanceFlag,
  ];
  const launchArgs = devProtocolClient
    ? electronArgs
    : [...electronArgs, `--t3code-dev-root=${desktopDir}`, "dist-electron/main.cjs"];
  const electronCommand = resolveElectronLaunchCommand(launchArgs);
  const app = NodeChildProcess.spawn(electronCommand.electronPath, electronCommand.args, {
    cwd: desktopDir,
    env: childEnv,
    stdio: "inherit",
  });

  const processTable = snapshotProcessTable();
  const childStartTime =
    processTable && typeof app.pid === "number"
      ? (processTable.get(app.pid)?.startTime ?? null)
      : null;
  const supervisorStartTime =
    processTable && typeof process.pid === "number"
      ? (processTable.get(process.pid)?.startTime ?? null)
      : null;

  const record = {
    version: 1,
    app,
    pid: app.pid,
    instanceId,
    desktopDir,
    stateDir,
    supervisorPid: process.pid,
    supervisorStartTime,
    childPid: app.pid,
    childStartTime,
    devServerUrl,
    exited: false,
  };

  currentApp = app;
  currentAppRecord = record;
  ownedChildRecords.add(record);

  if (typeof app.pid === "number" && app.pid > 0) {
    writeOwnerRecord({
      version: 1,
      instanceId,
      desktopDir,
      stateDir,
      supervisorPid: process.pid,
      supervisorStartTime,
      childPid: app.pid,
      childStartTime,
      devServerUrl,
    });
  }

  app.once("error", (error) => {
    record.exited = true;
    ownedChildRecords.delete(record);
    clearOwnerRecord(instanceId);
    if (currentApp === app) {
      currentApp = null;
      currentAppRecord = null;
    }

    if (!shuttingDown) {
      scheduleRestart(`spawn failed: ${error.message}`, { force: true });
    }
  });

  app.once("exit", (code, signal) => {
    record.exited = true;
    ownedChildRecords.delete(record);
    clearOwnerRecord(instanceId);
    if (currentApp === app) {
      currentApp = null;
      currentAppRecord = null;
    }

    const exitedAbnormally = signal !== null || code !== 0;
    if (!shuttingDown && !expectedExits.has(app) && exitedAbnormally) {
      scheduleRestart(`Electron exited (code=${code}, signal=${signal})`, { force: true });
    }
  });
}

async function stopApp() {
  const app = currentApp;
  const record = currentAppRecord;
  if (!app || !record) {
    return;
  }

  currentApp = null;
  currentAppRecord = null;
  expectedExits.add(app);

  if (record.exited) {
    clearOwnerRecord(record.instanceId);
    return;
  }

  await new Promise((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }

      settled = true;
      record.exited = true;
      clearOwnerRecord(record.instanceId);
      resolve();
    };

    app.once("exit", finish);
    signalVerifiedAppRecord(record, "SIGTERM");

    setTimeout(() => {
      if (settled) {
        return;
      }

      signalVerifiedAppRecord(record, "SIGKILL");
      finish();
    }, forcedShutdownTimeoutMs).unref();
  });
}

function scheduleRestart(reason, { force = false } = {}) {
  if (shuttingDown) {
    return;
  }

  if (restartTimer) {
    clearTimeout(restartTimer);
  }
  const request = ++restartRequest;

  restartTimer = setTimeout(() => {
    restartTimer = null;
    restartQueue = restartQueue
      .catch(() => undefined)
      .then(async () => {
        if (shuttingDown || request !== restartRequest) return;
        console.info(`[dev-electron] Waiting to restart: ${reason}`);
        await waitForAppResources();
        if (shuttingDown || request !== restartRequest) return;
        if (!force && currentApp !== null && readBundleFingerprint() === launchedFingerprint) {
          console.info(`[dev-electron] Skipped restart, bundle unchanged: ${reason}`);
          return;
        }
        await stopApp();
        if (!shuttingDown && request === restartRequest) {
          startApp();
          console.info(`[dev-electron] Relaunched Electron: ${reason}`);
        }
      })
      .catch((error) => {
        console.warn("[dev-electron] Restart deferred:", error);
      });
  }, restartDebounceMs);
}

function startWatchers() {
  for (const { directory, files } of watchedDirectories) {
    const watcher = NodeFS.watch(
      NodePath.join(desktopDir, directory),
      { persistent: true },
      (eventType, filename) => {
        if (typeof filename !== "string" || !files.has(filename)) {
          return;
        }

        scheduleRestart(`${eventType}: ${directory}/${filename}`);
      },
    );

    watchers.push(watcher);
  }
}

function signalVerifiedOwnedTrees(signal) {
  if (hostPlatform === "win32" || typeof process.pid !== "number" || process.pid <= 0) {
    return;
  }
  const processTable = snapshotProcessTable();
  if (!processTable) {
    return;
  }
  for (const record of ownedChildRecords) {
    if (typeof record.pid !== "number" || record.pid <= 0 || rejectedPids.has(record.pid)) {
      continue;
    }
    const verification = verifyOwnedChildProcess({
      processTable,
      pid: record.pid,
      expectedParentPid: process.pid,
      expectedStartTime: record.childStartTime,
      expectedInstanceId: record.instanceId,
    });
    if (!verification.owned) {
      if (verification.reason !== "not-running") {
        rejectedPids.add(record.pid);
        console.warn(
          `[dev-electron] Skipping shutdown ${signal} for unverified PID ${String(record.pid)} (${verification.reason}).`,
        );
      }
      continue;
    }
    for (const descendantPid of verification.descendants) {
      if (!rejectedPids.has(descendantPid)) {
        sendSignalToPid(descendantPid, signal);
      }
    }
    sendSignalToPid(record.pid, signal);
  }
}

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  for (const watcher of watchers) {
    watcher.close();
  }

  await stopApp();
  signalVerifiedOwnedTrees("SIGTERM");
  await new Promise((resolve) => {
    setTimeout(resolve, childTreeGracePeriodMs);
  });
  signalVerifiedOwnedTrees("SIGKILL");

  process.exit(exitCode);
}

startWatchers();
reconcileStaleDevElectronRecord();
startApp();

process.once("SIGINT", () => {
  void shutdown(130);
});
process.once("SIGTERM", () => {
  void shutdown(143);
});
process.once("SIGHUP", () => {
  void shutdown(129);
});
// A parent killed without forwarding a signal leaves us reparented (to a subreaper on Linux, not
// necessarily PID 1), and nothing else would ever stop the restart loop. This only notices the
// death of our direct parent, so vite.config.ts launches us without a shell in between. Windows
// never reparents, and reading process.ppid there snapshots the process table.
if (hostPlatform !== "win32") {
  setInterval(() => {
    if (process.ppid !== parentPid) {
      void shutdown(129);
    }
  }, parentWatchIntervalMs).unref();
}
