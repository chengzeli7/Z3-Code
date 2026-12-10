import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

const PRIMARY_DESKTOP_HOME_DIR_NAME = ".z3-code";
const LEGACY_DESKTOP_HOME_DIR_NAME = ".ze-code";

function normalizeConfiguredBaseDir(t3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const trimmed = t3Home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
  readonly pathExists?: ((path: string) => boolean) | undefined;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.t3Home), () => {
    const primary = input.joinPath(input.homeDirectory, PRIMARY_DESKTOP_HOME_DIR_NAME);
    const legacy = input.joinPath(input.homeDirectory, LEGACY_DESKTOP_HOME_DIR_NAME);
    if (input.pathExists && !input.pathExists(primary) && input.pathExists(legacy)) {
      return legacy;
    }
    return primary;
  });
}

export const resolveDesktopBaseDirEffect = Effect.fn("desktop.statePaths.resolveBaseDir")(
  function* (input: {
    readonly homeDirectory: string;
    readonly joinPath: JoinPath;
    readonly t3Home: Option.Option<string>;
  }) {
    const configured = normalizeConfiguredBaseDir(input.t3Home);
    if (Option.isSome(configured)) {
      return configured.value;
    }
    const primary = input.joinPath(input.homeDirectory, PRIMARY_DESKTOP_HOME_DIR_NAME);
    const legacy = input.joinPath(input.homeDirectory, LEGACY_DESKTOP_HOME_DIR_NAME);
    const maybeFs = yield* Effect.serviceOption(FileSystem.FileSystem);
    if (Option.isNone(maybeFs)) {
      return primary;
    }
    const fs = maybeFs.value;
    const primaryExists = yield* fs.exists(primary).pipe(Effect.orElseSucceed(() => false));
    if (primaryExists) {
      return primary;
    }
    const legacyExists = yield* fs.exists(legacy).pipe(Effect.orElseSucceed(() => false));
    return legacyExists ? legacy : primary;
  },
);

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.t3Home));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
