import {
  normalizeConfiguredHomeDir,
  resolveDefaultHomeBaseDir,
  resolveDefaultHomeBaseDirEffect,
  resolveStateDir,
  type JoinPath,
} from "@t3tools/shared/statePaths";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

export type { JoinPath };

function normalizeConfiguredBaseDir(t3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const normalized = normalizeConfiguredHomeDir(t3Home.value);
  return normalized !== undefined ? Option.some(normalized) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
  readonly pathExists?: ((path: string) => boolean) | undefined;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.t3Home), () =>
    resolveDefaultHomeBaseDir({
      homeDirectory: input.homeDirectory,
      joinPath: input.joinPath,
      pathExists: input.pathExists,
    }),
  );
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
    return yield* resolveDefaultHomeBaseDirEffect({
      homeDirectory: input.homeDirectory,
      joinPath: input.joinPath,
    });
  },
);

export function resolveDesktopBaseDirIsExplicit(input: {
  readonly t3Home: Option.Option<string>;
  readonly t3HomeIsExplicit?: Option.Option<boolean> | boolean | undefined;
}): boolean {
  const configured = normalizeConfiguredBaseDir(input.t3Home);
  if (Option.isNone(configured)) {
    return false;
  }
  if (typeof input.t3HomeIsExplicit === "boolean") {
    return input.t3HomeIsExplicit;
  }
  if (input.t3HomeIsExplicit !== undefined && Option.isSome(input.t3HomeIsExplicit)) {
    return input.t3HomeIsExplicit.value;
  }
  return true;
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
  readonly baseDirIsExplicit?: boolean | undefined;
}): string {
  const baseDirIsExplicit =
    input.baseDirIsExplicit ?? resolveDesktopBaseDirIsExplicit({ t3Home: input.t3Home });
  return resolveStateDir({
    baseDir: input.baseDir,
    isDevelopment: input.isDevelopment,
    baseDirIsExplicit,
    joinPath: input.joinPath,
  });
}
