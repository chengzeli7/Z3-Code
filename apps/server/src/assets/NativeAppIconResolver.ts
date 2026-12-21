import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import type { NativeAppIconReference } from "@t3tools/contracts";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Semaphore from "effect/Semaphore";
import * as Hex from "effect/encoding/Hex";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";

// Catalog-only applications have no standalone ICNS file. Pass paths as argv,
// never as script text. Draw directly into the target bitmap, not a multi-size TIFF.
const RENDER_CATALOG_ICON = `ObjC.import("AppKit");
function run(args) {
  const image = $.NSWorkspace.sharedWorkspace.iconForFile(args[0]);
  const size = Number(args[2]);
  const bitmap = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, size, size, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap));
  image.drawInRect($.NSMakeRect(0, 0, size, size));
  $.NSGraphicsContext.restoreGraphicsState;
  const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
  if (!png.writeToFileAtomically(args[1], true)) throw new Error("Icon write failed");
}`;

const ICON_SIZE = 128;
const COMMAND_TIMEOUT = "5 seconds";
const RESOLUTION_CACHE_TTL = Duration.hours(1);
const RESOLUTION_CACHE_MAX_ENTRIES = 256;

export class NativeAppIconResolver extends Context.Service<
  NativeAppIconResolver,
  {
    readonly resolve: (app: NativeAppIconReference) => Effect.Effect<string | null>;
  }
>()("t3/assets/NativeAppIconResolver") {}

function appCacheKey(app: NativeAppIconReference): string {
  return JSON.stringify(app);
}

function appFromCacheKey(key: string): NativeAppIconReference {
  return JSON.parse(key) as NativeAppIconReference;
}

const existingFile = Effect.fn("NativeAppIconResolver.existingFile")(function* (filePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* fileSystem.lstat(filePath).pipe(
    Effect.asSome,
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound" ? Effect.succeedNone : Effect.fail(error),
    }),
  );
  return Option.isSome(info) && info.value.type === "File" ? filePath : null;
});

const commandOutput = Effect.fn("NativeAppIconResolver.commandOutput")(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .string(ChildProcess.make(command, args, { stdin: "ignore", stderr: "ignore" }))
    .pipe(Effect.timeout(COMMAND_TIMEOUT));
});

const plistValue = Effect.fn("NativeAppIconResolver.plistValue")(function* (
  infoPlistPath: string,
  key: string,
) {
  return yield* commandOutput("/usr/bin/plutil", [
    "-extract",
    key,
    "raw",
    "-o",
    "-",
    infoPlistPath,
  ]).pipe(
    Effect.map((value) => value.trim()),
    Effect.orElseSucceed(() => ""),
  );
});

function escapeSpotlightString(value: string): string {
  return value.replace(/([\\'*?])/gu, "\\$1");
}

function containsControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127;
  });
}

const resolveApplicationPath = Effect.fn("NativeAppIconResolver.resolveApplicationPath")(function* (
  app: NativeAppIconReference,
) {
  const path = yield* Path.Path;
  if (app._tag === "app-path") {
    const appPath = expandHomePath(app.path, yield* HostProcess.HomeDirectory);
    return path.isAbsolute(appPath) && appPath.endsWith(".app") ? appPath : null;
  }
  const query =
    app._tag === "app-id"
      ? `kMDItemCFBundleIdentifier == '${app.appId}'`
      : `kMDItemContentType == 'com.apple.application-bundle' && kMDItemDisplayName == '${escapeSpotlightString(app.displayName)}'`;
  const spotlightOutput = yield* commandOutput("/usr/bin/mdfind", [query]);
  const candidates = spotlightOutput
    .split(/\r?\n/u)
    .map((value) => value.trim())
    .filter((value) => value.endsWith(".app"));
  const matchingCandidates =
    app._tag === "app-id"
      ? candidates
      : candidates.filter(
          (value) =>
            path.basename(value, ".app").toLocaleLowerCase() ===
            app.displayName.toLocaleLowerCase(),
        );
  const rankedCandidates = matchingCandidates.length > 0 ? matchingCandidates : candidates;
  if (rankedCandidates.length === 1) return rankedCandidates[0]!;
  let mostRecentlyUsed: { readonly path: string; readonly lastUsed: string } | null = null;
  for (const candidate of rankedCandidates) {
    const lastUsed = yield* commandOutput("/usr/bin/mdls", [
      "-raw",
      "-name",
      "kMDItemLastUsedDate",
      candidate,
    ]).pipe(
      Effect.map((value) => value.trim()),
      Effect.orElseSucceed(() => ""),
    );
    if (!mostRecentlyUsed || lastUsed > mostRecentlyUsed.lastUsed) {
      mostRecentlyUsed = { path: candidate, lastUsed };
    }
  }
  return mostRecentlyUsed?.path ?? null;
});

interface ResolvedIcon {
  readonly path: string;
  readonly bundle: string;
  readonly source: string;
  readonly revision: string;
}

function stamp(info: FileSystem.File.Info) {
  const mtimeMs = Option.getOrUndefined(info.mtime)?.getTime();
  return `${mtimeMs}:${Option.getOrUndefined(info.ino)}:${info.size}`;
}

// Recheck the original path as well as the resource. Replacing a bundle can
// preserve its version and timestamps, while editing just the icon need not touch the bundle.
const iconRevision = Effect.fn("NativeAppIconResolver.revision")(function* (
  bundle: string,
  source: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(bundle);
  if (!root.endsWith(".app") || path.dirname(source) !== path.join(root, "Contents", "Resources"))
    return null;
  const plist = path.join(root, "Contents", "Info.plist");
  if ((yield* fs.realPath(plist)) !== plist || (yield* fs.realPath(source)) !== source) return null;
  const app = yield* fs.stat(root);
  const resources = yield* fs.stat(path.dirname(source));
  const info = yield* fs.stat(plist);
  const icon = yield* fs.stat(source);
  if (app.type !== "Directory" || info.type !== "File" || icon.type !== "File") return null;
  return [stamp(app), stamp(info), stamp(resources), stamp(icon)].join(":");
});

const resolveNativeAppIconUncached = Effect.fn("NativeAppIconResolver.resolveUncached")(function* (
  app: NativeAppIconReference,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const appPath = yield* resolveApplicationPath(app);
  if (!appPath || appPath.startsWith("//") || containsControlCharacter(appPath)) return null;

  const canonicalAppPath = yield* fileSystem.realPath(appPath);
  if (
    !canonicalAppPath.endsWith(".app") ||
    (yield* fileSystem.stat(canonicalAppPath)).type !== "Directory"
  )
    return null;
  const infoPlistPath = path.join(canonicalAppPath, "Contents", "Info.plist");
  const resourcesDirectory = path.join(canonicalAppPath, "Contents", "Resources");
  if (
    (yield* fileSystem.realPath(infoPlistPath)) !== infoPlistPath ||
    (yield* fileSystem.realPath(resourcesDirectory)) !== resourcesDirectory ||
    !(yield* existingFile(infoPlistPath)) ||
    (yield* plistValue(infoPlistPath, "CFBundlePackageType")) !== "APPL"
  )
    return null;
  const iconName =
    (yield* plistValue(infoPlistPath, "CFBundleIconFile")) ||
    (yield* plistValue(infoPlistPath, "CFBundleIconName"));
  if (iconName && path.basename(iconName) !== iconName) return null;
  const iconFileName = iconName
    ? /\.icns$/iu.test(iconName)
      ? iconName
      : `${iconName}.icns`
    : null;
  const findFirstIcns = Effect.gen(function* () {
    const entries = yield* fileSystem
      .readDirectory(resourcesDirectory)
      .pipe(Effect.orElseSucceed(() => []));
    const firstIcns = entries.find((entry) => entry.toLowerCase().endsWith(".icns"));
    return firstIcns ? yield* existingFile(path.join(resourcesDirectory, firstIcns)) : null;
  });
  const catalog = path.join(resourcesDirectory, "Assets.car");
  const sourceIconPath =
    (iconFileName ? yield* existingFile(path.join(resourcesDirectory, iconFileName)) : null) ??
    (yield* existingFile(path.join(resourcesDirectory, "AppIcon.icns"))) ??
    (yield* existingFile(catalog)) ??
    (yield* findFirstIcns);
  if (!sourceIconPath) return null;
  const revision = yield* iconRevision(appPath, sourceIconPath);
  if (!revision) return null;
  const size = app._tag === "app-path" ? 32 : ICON_SIZE;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const cacheKey = yield* digest
    .digest(
      Digest.sha256,
      new TextEncoder().encode(`${canonicalAppPath}\0${revision}\0${sourceIconPath}`),
    )
    .pipe(Effect.map(Hex.encode), Effect.orDie);
  const cacheDirectory = path.join(config.providerStatusCacheDir, "native-app-icons");
  const cachePath = path.join(cacheDirectory, `${cacheKey}-${size}.png`);
  const resolved: ResolvedIcon = {
    path: cachePath,
    bundle: appPath,
    source: sourceIconPath,
    revision,
  };
  if (yield* existingFile(cachePath)) return resolved;

  if (sourceIconPath !== catalog) {
    // Do not let the converter interpret a different file format renamed to .icns.
    const magic = yield* fileSystem.open(sourceIconPath, { flag: "r" }).pipe(
      Effect.flatMap((file) => file.readAlloc(4)),
      Effect.scoped,
    );
    if (Option.isNone(magic) || new TextDecoder().decode(magic.value) !== "icns") return null;
  }
  yield* fileSystem.makeDirectory(cacheDirectory, { recursive: true });
  const temporaryPath = path.join(
    cacheDirectory,
    `.${cacheKey}-${process.pid}-${(yield* Clock.currentTimeMillis).toString(36)}-${yield* random.uuidV4()}.png`,
  );
  const render =
    sourceIconPath === catalog
      ? commandOutput("/usr/bin/osascript", [
          "-l",
          "JavaScript",
          "-e",
          RENDER_CATALOG_ICON,
          canonicalAppPath,
          temporaryPath,
          String(size),
        ])
      : commandOutput("/usr/bin/sips", [
          "-z",
          String(size),
          String(size),
          "-s",
          "format",
          "png",
          sourceIconPath,
          "--out",
          temporaryPath,
        ]);
  yield* render.pipe(
    Effect.tap(() => fileSystem.rename(temporaryPath, cachePath)),
    Effect.ensuring(
      fileSystem.remove(temporaryPath).pipe(Effect.catchTags({ PlatformError: () => Effect.void })),
    ),
  );
  return (yield* existingFile(cachePath)) ? resolved : null;
});

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const hostPlatform = yield* HostProcess.Platform;
  const path = yield* Path.Path;
  const resolutionSemaphore = yield* Semaphore.make(2);
  const resolutionCache: Cache.Cache<
    string,
    ResolvedIcon | null,
    PlatformError.PlatformError | Cause.TimeoutError
  > = yield* Cache.makeWith(
    (key: string) =>
      resolutionSemaphore.withPermits(1)(resolveNativeAppIconUncached(appFromCacheKey(key))),
    {
      capacity: RESOLUTION_CACHE_MAX_ENTRIES,
      timeToLive: Exit.match({
        onSuccess: (icon) => (icon ? RESOLUTION_CACHE_TTL : Duration.zero),
        onFailure: () => Duration.zero,
      }),
    },
  );

  const resolveAttempt = Effect.fn("NativeAppIconResolver.resolve")(function* (
    app: NativeAppIconReference,
  ) {
    if (
      hostPlatform !== "darwin" ||
      (app._tag === "display-name" && containsControlCharacter(app.displayName))
    ) {
      return null;
    }

    const key = appCacheKey(app);
    const cached = yield* Cache.get(resolutionCache, key);
    if (cached === null) return null;
    const revision = yield* iconRevision(cached.bundle, cached.source).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (revision === cached.revision && (yield* existingFile(cached.path))) return cached.path;

    yield* Cache.invalidate(resolutionCache, key);
    return (yield* Cache.get(resolutionCache, key))?.path ?? null;
  });

  const resolve: NativeAppIconResolver["Service"]["resolve"] = (app) =>
    resolveAttempt(app).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.tapError((cause) =>
        Effect.logDebug("Failed to resolve native application icon.", { app, cause }),
      ),
      Effect.orElseSucceed(() => null),
    );

  return NativeAppIconResolver.of({ resolve });
});

export const layer = Layer.effect(NativeAppIconResolver, make);
