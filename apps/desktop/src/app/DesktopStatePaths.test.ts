import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import {
  resolveDesktopBaseDir,
  resolveDesktopBaseDirEffect,
  resolveDesktopBaseDirIsExplicit,
  resolveDesktopStateDir,
} from "./DesktopStatePaths.ts";

describe("DesktopStatePaths", () => {
  const joinPath = (...segments: [string, ...Array<string>]) => segments.join("/");

  it("defaults fresh installs to ~/.z3-code when neither directory exists", () => {
    const baseDir = resolveDesktopBaseDir({
      homeDirectory: "/Users/alice",
      joinPath,
      t3Home: Option.none(),
      pathExists: () => false,
    });

    assert.equal(baseDir, "/Users/alice/.z3-code");
  });

  it("keeps existing ~/.ze-code directory when ~/.z3-code does not exist", () => {
    const baseDir = resolveDesktopBaseDir({
      homeDirectory: "/Users/alice",
      joinPath,
      t3Home: Option.none(),
      pathExists: (path) => path === "/Users/alice/.ze-code",
    });

    assert.equal(baseDir, "/Users/alice/.ze-code");
  });

  it("prefers ~/.z3-code when both ~/.z3-code and ~/.ze-code exist", () => {
    const baseDir = resolveDesktopBaseDir({
      homeDirectory: "/Users/alice",
      joinPath,
      t3Home: Option.none(),
      pathExists: (path) => path === "/Users/alice/.z3-code" || path === "/Users/alice/.ze-code",
    });

    assert.equal(baseDir, "/Users/alice/.z3-code");
  });

  it("honors explicit T3CODE_HOME over default and legacy directories", () => {
    const baseDir = resolveDesktopBaseDir({
      homeDirectory: "/Users/alice",
      joinPath,
      t3Home: Option.some("  /custom/z3-home  "),
      pathExists: () => true,
    });

    assert.equal(baseDir, "/custom/z3-home");
  });

  it.effect(
    "resolves fresh ~/.z3-code and reuses existing ~/.ze-code through resolveDesktopBaseDirEffect",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempHome = yield* fs.makeTempDirectoryScoped();

        const fresh = yield* resolveDesktopBaseDirEffect({
          homeDirectory: tempHome,
          joinPath: path.join,
          t3Home: Option.none(),
        });
        assert.equal(fresh, path.join(tempHome, ".z3-code"));

        yield* fs.makeDirectory(path.join(tempHome, ".ze-code"), { recursive: true });
        const legacy = yield* resolveDesktopBaseDirEffect({
          homeDirectory: tempHome,
          joinPath: path.join,
          t3Home: Option.none(),
        });
        assert.equal(legacy, path.join(tempHome, ".ze-code"));

        yield* fs.makeDirectory(path.join(tempHome, ".z3-code"), { recursive: true });
        const both = yield* resolveDesktopBaseDirEffect({
          homeDirectory: tempHome,
          joinPath: path.join,
          t3Home: Option.none(),
        });
        assert.equal(both, path.join(tempHome, ".z3-code"));
      }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodePath.layerPosix))),
  );

  it("respects explicitness flag so implicit homes stay in dev/ during development", () => {
    const implicitWithHome = resolveDesktopBaseDirIsExplicit({
      t3Home: Option.some("/Users/alice/.ze-code"),
      t3HomeIsExplicit: Option.some(false),
    });
    assert.isFalse(implicitWithHome);
    assert.equal(
      resolveDesktopStateDir({
        baseDir: "/Users/alice/.ze-code",
        isDevelopment: true,
        joinPath,
        t3Home: Option.some("/Users/alice/.ze-code"),
        baseDirIsExplicit: implicitWithHome,
      }),
      "/Users/alice/.ze-code/dev",
    );

    const explicitHome = resolveDesktopBaseDirIsExplicit({
      t3Home: Option.some("/tmp/custom"),
      t3HomeIsExplicit: Option.none(),
    });
    assert.isTrue(explicitHome);
    assert.equal(
      resolveDesktopStateDir({
        baseDir: "/tmp/custom",
        isDevelopment: true,
        joinPath,
        t3Home: Option.some("/tmp/custom"),
        baseDirIsExplicit: explicitHome,
      }),
      "/tmp/custom/userdata",
    );
  });
});
