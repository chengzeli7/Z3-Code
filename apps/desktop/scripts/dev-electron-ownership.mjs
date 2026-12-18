export const DEV_INSTANCE_FLAG_PREFIX = "--t3code-dev-instance=";
export const DEV_ELECTRON_OWNER_FILE = "dev-electron-owner.json";

const PRIMARY_HOME_DIR_NAME = ".z3-code";
const LEGACY_HOME_DIR_NAME = ".ze-code";

const PS_LINE_PATTERN =
  /^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;

function expandHomePath(rawPath, homeDirectory, pathModule) {
  if (rawPath === "~") {
    return homeDirectory;
  }
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return pathModule.join(homeDirectory, rawPath.slice(2));
  }
  return rawPath;
}

function parseExplicitFlag(rawValue) {
  const normalized = rawValue?.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") {
    return true;
  }
  if (normalized === "0" || normalized === "false") {
    return false;
  }
  return undefined;
}

export function resolveDevElectronStateDir({ env, homeDirectory, pathModule, pathExists }) {
  const configuredHome = env?.T3CODE_HOME?.trim();
  const explicitOverride = parseExplicitFlag(env?.T3CODE_HOME_EXPLICIT);

  let baseDir;
  let baseDirIsExplicit;
  if (configuredHome && configuredHome.length > 0) {
    baseDir = pathModule.resolve(expandHomePath(configuredHome, homeDirectory, pathModule));
    baseDirIsExplicit = explicitOverride ?? true;
  } else {
    const primary = pathModule.join(homeDirectory, PRIMARY_HOME_DIR_NAME);
    const legacy = pathModule.join(homeDirectory, LEGACY_HOME_DIR_NAME);
    baseDir =
      typeof pathExists === "function" && !pathExists(primary) && pathExists(legacy)
        ? legacy
        : primary;
    baseDirIsExplicit = explicitOverride ?? false;
  }

  return {
    baseDir,
    baseDirIsExplicit,
    stateDir: pathModule.join(baseDir, baseDirIsExplicit ? "userdata" : "dev"),
  };
}

export function parseProcessTable(stdout) {
  if (typeof stdout !== "string" || stdout.trim().length === 0) {
    return null;
  }

  const table = new Map();
  let parsedAny = false;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    const match = PS_LINE_PATTERN.exec(line);
    if (!match) {
      continue;
    }
    const pid = Number.parseInt(match[1], 10);
    const ppid = Number.parseInt(match[2], 10);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(ppid) || ppid < 0) {
      continue;
    }
    parsedAny = true;
    table.set(pid, {
      pid,
      ppid,
      startTime: match[3].replace(/\s+/g, " ").trim(),
      command: match[4].trim(),
    });
  }

  return parsedAny ? table : null;
}

export function listProcesses({ spawnSync, hostPlatform, env }) {
  if (hostPlatform === "win32" || typeof spawnSync !== "function") {
    return null;
  }

  try {
    const result = spawnSync("ps", ["-ax", "-o", "pid=,ppid=,lstart=,args="], {
      encoding: "utf8",
      env: { ...env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (!result || result.status !== 0) {
      return null;
    }
    return parseProcessTable(result.stdout);
  } catch {
    return null;
  }
}

export function commandHasExactArg(command, expectedArg) {
  if (typeof command !== "string" || typeof expectedArg !== "string" || expectedArg.length === 0) {
    return false;
  }
  const tokens = command.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
  return tokens.some((token) => {
    const unquoted =
      (token.startsWith("'") && token.endsWith("'")) ||
      (token.startsWith('"') && token.endsWith('"'))
        ? token.slice(1, -1)
        : token;
    return unquoted === expectedArg;
  });
}

export function collectVerifiedDescendants(processTable, rootPid) {
  if (!(processTable instanceof Map) || !Number.isInteger(rootPid) || rootPid <= 0) {
    return [];
  }

  const childrenByParent = new Map();
  for (const entry of processTable.values()) {
    let siblings = childrenByParent.get(entry.ppid);
    if (!siblings) {
      siblings = [];
      childrenByParent.set(entry.ppid, siblings);
    }
    siblings.push(entry.pid);
  }

  const visited = new Set([rootPid]);
  const queue = [rootPid];
  const descendants = [];
  while (queue.length > 0) {
    const current = queue.shift();
    const children = childrenByParent.get(current) ?? [];
    for (const childPid of children) {
      if (visited.has(childPid)) {
        continue;
      }
      visited.add(childPid);
      descendants.push(childPid);
      queue.push(childPid);
    }
  }

  // Signal deepest descendants first.
  return descendants.reverse();
}

export function verifyOwnedChildProcess({
  processTable,
  pid,
  expectedParentPid,
  expectedStartTime,
  expectedInstanceId,
}) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { owned: false, reason: "invalid-pid", descendants: [] };
  }
  if (!(processTable instanceof Map)) {
    return { owned: false, reason: "process-table-unavailable", descendants: [] };
  }

  const entry = processTable.get(pid);
  if (!entry) {
    return { owned: false, reason: "not-running", descendants: [] };
  }
  if (
    typeof expectedParentPid === "number" &&
    expectedParentPid > 0 &&
    entry.ppid !== expectedParentPid
  ) {
    return { owned: false, reason: "parent-mismatch", entry, descendants: [] };
  }
  if (
    typeof expectedStartTime === "string" &&
    expectedStartTime.length > 0 &&
    entry.startTime !== expectedStartTime
  ) {
    return { owned: false, reason: "start-time-mismatch", entry, descendants: [] };
  }
  if (
    typeof expectedInstanceId !== "string" ||
    expectedInstanceId.length === 0 ||
    !commandHasExactArg(entry.command, `${DEV_INSTANCE_FLAG_PREFIX}${expectedInstanceId}`)
  ) {
    return { owned: false, reason: "instance-id-mismatch", entry, descendants: [] };
  }

  return {
    owned: true,
    entry,
    descendants: collectVerifiedDescendants(processTable, pid),
  };
}

export function verifyStaleDevElectronRecord({
  processTable,
  record,
  desktopDir,
  stateDir,
  currentPid,
}) {
  if (!record || typeof record !== "object") {
    return { action: "ignore", reason: "invalid-record" };
  }
  const { childPid, childStartTime, instanceId, supervisorPid, supervisorStartTime } = record;
  if (!Number.isInteger(childPid) || childPid <= 0) {
    return { action: "ignore", reason: "invalid-child-pid" };
  }
  if (childPid === currentPid) {
    return { action: "ignore", reason: "self-pid", pid: childPid };
  }
  if (!(processTable instanceof Map)) {
    return { action: "preserve", reason: "process-table-unavailable", pid: childPid };
  }

  const liveChild = processTable.get(childPid);
  if (!liveChild) {
    return { action: "stale-dead", pid: childPid };
  }

  if (record.desktopDir !== desktopDir) {
    return { action: "preserve", reason: "desktop-dir-mismatch", pid: childPid };
  }
  if (record.stateDir !== stateDir) {
    return { action: "preserve", reason: "state-dir-mismatch", pid: childPid };
  }
  if (typeof childStartTime !== "string" || childStartTime.length === 0) {
    return { action: "preserve", reason: "missing-start-time", pid: childPid };
  }
  if (liveChild.startTime !== childStartTime) {
    return { action: "preserve", reason: "start-time-mismatch", pid: childPid };
  }
  if (
    typeof instanceId !== "string" ||
    instanceId.length === 0 ||
    !commandHasExactArg(liveChild.command, `${DEV_INSTANCE_FLAG_PREFIX}${instanceId}`)
  ) {
    return { action: "preserve", reason: "instance-id-mismatch", pid: childPid };
  }

  if (!Number.isInteger(supervisorPid) || supervisorPid <= 0) {
    return { action: "preserve", reason: "missing-supervisor-pid", pid: childPid };
  }
  if (typeof supervisorStartTime !== "string" || supervisorStartTime.length === 0) {
    return { action: "preserve", reason: "missing-supervisor-start-time", pid: childPid };
  }

  const liveSupervisor = processTable.get(supervisorPid);
  if (liveSupervisor && liveSupervisor.startTime === supervisorStartTime) {
    return {
      action: "preserve",
      reason: "supervisor-still-alive",
      pid: childPid,
      supervisorPid,
    };
  }

  // Only stop if the child was reparented (init/subreaper) or still lists the dead supervisor as ppid.
  const liveParent = processTable.get(liveChild.ppid);
  const parentLooksLikeActiveDevSupervisor =
    liveParent !== undefined &&
    liveChild.ppid !== 1 &&
    liveChild.ppid !== supervisorPid &&
    liveParent.command.includes("dev-electron");
  if (parentLooksLikeActiveDevSupervisor) {
    return { action: "preserve", reason: "reparented-to-active-supervisor", pid: childPid };
  }

  return {
    action: "stop",
    pid: childPid,
    descendants: collectVerifiedDescendants(processTable, childPid),
  };
}
