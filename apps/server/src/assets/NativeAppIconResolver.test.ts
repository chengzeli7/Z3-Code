import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import { make } from "./NativeAppIconResolver.ts";

const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const testLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "native-app-icons-",
}).pipe(Layer.provideMerge(services));

it.live("does not inspect bundles on other platforms", () =>
  Effect.gen(function* () {
    const resolver = yield* make.pipe(Effect.provideService(HostProcess.Platform, "linux"));
    expect(
      yield* resolver.resolve({ _tag: "app-path", path: "/Applications/Test.app" }),
    ).toBeNull();
  }).pipe(Effect.provide(testLayer)),
);

it.live.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "revalidates a same-version bundle, rejects escapes, and survives removal",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const resolver = yield* make;
      const dir = yield* fs.makeTempDirectoryScoped();
      const bundle = path.join(dir, "Test App.app");
      const resources = path.join(bundle, "Contents", "Resources");
      const icon = path.join(resources, "AppIcon.icns");
      const plist = path.join(bundle, "Contents", "Info.plist");
      const fixture =
        "/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericApplicationIcon.icns";
      const resolve = (target = bundle) => resolver.resolve({ _tag: "app-path", path: target });
      expect(yield* resolve()).toBeNull();
      yield* fs.writeFileString(bundle, "not a directory");
      expect(yield* resolve()).toBeNull();
      yield* fs.remove(bundle);
      yield* fs.makeDirectory(resources, { recursive: true });
      yield* fs.copyFile(fixture, icon);
      expect(yield* resolve()).toBeNull();
      yield* fs.writeFileString(
        plist,
        `<?xml version="1.0" encoding="UTF-8"?>
      <plist version="1.0"><dict><key>CFBundlePackageType</key><string>APPL</string>
      <key>CFBundleIconFile</key><string>AppIcon</string></dict></plist>`,
      );
      const first = yield* resolve();
      expect(first).toMatch(/-32\.png$/);
      const png = yield* fs.readFile(first!);
      const header = new DataView(png.buffer, png.byteOffset, png.length);
      expect([header.getUint32(16), header.getUint32(20)]).toEqual([32, 32]);
      expect(yield* resolve()).toBe(first);
      // A substituted cache link must never be served as a PNG.
      yield* fs.remove(first!);
      yield* fs.symlink(plist, first!);
      expect(yield* resolve()).toBe(first);
      expect((yield* fs.lstat(first!)).type).toBe("File");
      expect(yield* fs.readFile(first!)).toEqual(png);
      const updated = 1_704_067_200;
      yield* fs.utimes(icon, updated, updated);
      const second = yield* resolve();
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
      yield* fs.utimes(bundle, updated, updated);
      const third = yield* resolve();
      expect(third).not.toBeNull();
      expect(third).not.toBe(second);
      yield* fs.writeFile(icon, png);
      expect(yield* resolve()).toBeNull();
      yield* fs.remove(icon);
      yield* fs.symlink(fixture, icon);
      expect(yield* resolve()).toBeNull();
      yield* fs.remove(icon);
      yield* fs.copyFile(fixture, icon);
      const external = path.join(dir, "External.plist");
      yield* fs.rename(plist, external);
      yield* fs.symlink(external, plist);
      expect(yield* resolve()).toBeNull();
      yield* fs.remove(plist);
      yield* fs.rename(external, plist);
      const other = path.join(dir, "NotAnApp");
      yield* fs.rename(bundle, other);
      expect(yield* resolve()).toBeNull();
      yield* fs.symlink(other, bundle);
      expect(yield* resolve()).toBeNull();
      expect(yield* resolve(other)).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
