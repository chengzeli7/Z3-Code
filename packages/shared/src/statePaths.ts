import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;
export type ResolvePath = (...segments: string[]) => string;

export const PRIMARY_HOME_DIR_NAME = ".z3-code";
export const LEGACY_HOME_DIR_NAME = ".ze-code";
export const COMPAT_T3_HOME_DIR_NAME = ".t3";

export const DEFAULT_LEGACY_HOME_DIR_NAMES = [LEGACY_HOME_DIR_NAME] as const;
export const DEFAULT_LIVE_HOME_DIR_NAMES = [
  PRIMARY_HOME_DIR_NAME,
  LEGACY_HOME_DIR_NAME,
  COMPAT_T3_HOME_DIR_NAME,
] as const;

export function normalizeConfiguredHomeDir(configuredHome: string | undefined): string | undefined {
  const trimmed = configuredHome?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export function parseHomeExplicitFlag(raw: string | undefined): boolean | undefined {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") {
    return true;
  }
  if (normalized === "0" || normalized === "false") {
    return false;
  }
  return undefined;
}

export function expandHomePathPure(
  input: string,
  homeDirectory: string,
  joinPath: JoinPath,
): string {
  if (input === "~") {
    return homeDirectory;
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return joinPath(homeDirectory, input.slice(2));
  }
  return input;
}

function stripTrailingSeparators(value: string): string {
  if (value.length <= 1) {
    return value;
  }
  return value.replace(/[/\\]+$/u, "") || value;
}

export function isDefaultLiveHomeDir(input: {
  readonly baseDir: string;
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly resolvePath?: ResolvePath | undefined;
}): boolean {
  const normalize = (target: string) =>
    stripTrailingSeparators(input.resolvePath ? input.resolvePath(target) : target);
  const candidate = normalize(input.baseDir);
  return DEFAULT_LIVE_HOME_DIR_NAMES.some(
    (dirName) => normalize(input.joinPath(input.homeDirectory, dirName)) === candidate,
  );
}

export function resolveDefaultHomeBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly pathExists?: ((path: string) => boolean) | undefined;
  readonly legacyDirNames?: ReadonlyArray<string> | undefined;
}): string {
  const primary = input.joinPath(input.homeDirectory, PRIMARY_HOME_DIR_NAME);
  if (!input.pathExists || input.pathExists(primary)) {
    return primary;
  }
  for (const legacyDirName of input.legacyDirNames ?? DEFAULT_LEGACY_HOME_DIR_NAMES) {
    const legacy = input.joinPath(input.homeDirectory, legacyDirName);
    if (input.pathExists(legacy)) {
      return legacy;
    }
  }
  return primary;
}

export const resolveDefaultHomeBaseDirEffect = Effect.fn("statePaths.resolveDefaultHomeBaseDir")(
  function* (input: {
    readonly homeDirectory: string;
    readonly joinPath: JoinPath;
    readonly legacyDirNames?: ReadonlyArray<string> | undefined;
  }) {
    const primary = input.joinPath(input.homeDirectory, PRIMARY_HOME_DIR_NAME);
    const maybeFs = yield* Effect.serviceOption(FileSystem.FileSystem);
    if (Option.isNone(maybeFs)) {
      return primary;
    }
    const fs = maybeFs.value;
    const primaryExists = yield* fs.exists(primary).pipe(Effect.orElseSucceed(() => false));
    if (primaryExists) {
      return primary;
    }
    for (const legacyDirName of input.legacyDirNames ?? DEFAULT_LEGACY_HOME_DIR_NAMES) {
      const legacy = input.joinPath(input.homeDirectory, legacyDirName);
      const legacyExists = yield* fs.exists(legacy).pipe(Effect.orElseSucceed(() => false));
      if (legacyExists) {
        return legacy;
      }
    }
    return primary;
  },
);

export function resolveStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly baseDirIsExplicit: boolean;
  readonly joinPath: JoinPath;
}): string {
  const subdir = input.isDevelopment && !input.baseDirIsExplicit ? "dev" : "userdata";
  return input.joinPath(input.baseDir, subdir);
}

export interface ResolvedHomeStatePaths {
  readonly baseDir: string;
  readonly stateDir: string;
  readonly baseDirIsExplicit: boolean;
}

export function resolveHomeStatePaths(input: {
  readonly homeDirectory: string;
  readonly configuredHome: string | undefined;
  readonly baseDirIsExplicit?: boolean | undefined;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly resolvePath?: ResolvePath | undefined;
  readonly pathExists?: ((path: string) => boolean) | undefined;
  readonly legacyDirNames?: ReadonlyArray<string> | undefined;
}): ResolvedHomeStatePaths {
  const configured = normalizeConfiguredHomeDir(input.configuredHome);
  const baseDir =
    configured !== undefined
      ? (() => {
          const expanded = expandHomePathPure(configured, input.homeDirectory, input.joinPath);
          return input.resolvePath ? input.resolvePath(expanded) : expanded;
        })()
      : resolveDefaultHomeBaseDir({
          homeDirectory: input.homeDirectory,
          joinPath: input.joinPath,
          pathExists: input.pathExists,
          legacyDirNames: input.legacyDirNames,
        });
  const baseDirIsExplicit =
    configured !== undefined
      ? (input.baseDirIsExplicit ?? true)
      : (input.baseDirIsExplicit ?? false);
  const stateDir = resolveStateDir({
    baseDir,
    isDevelopment: input.isDevelopment,
    baseDirIsExplicit,
    joinPath: input.joinPath,
  });
  return {
    baseDir,
    stateDir,
    baseDirIsExplicit,
  };
}
