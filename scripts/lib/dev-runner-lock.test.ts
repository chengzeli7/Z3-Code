import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  isDefaultLiveHomeDir,
  resolveDefaultHomeBaseDirEffect,
  resolveHomeStatePaths,
  resolveStateDir,
} from "@t3tools/shared/statePaths";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { acquireDevRunnerLock } from "./dev-runner-lock.ts";

it.layer(NodeServices.layer)("acquireDevRunnerLock", (it) => {
  it.effect("refuses a second runner on the same state directory and names the owner", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const stateDir = path.join(root, "userdata");

        yield* acquireDevRunnerLock(stateDir, "pid 1, dev:server");
        const error = yield* Effect.scoped(acquireDevRunnerLock(stateDir, "pid 2, dev")).pipe(
          Effect.flip,
        );
        assert.equal(error._tag, "DevRunnerStateDirInUseError");
        assert.include(error.message, "pid 1, dev:server");

        yield* Effect.scoped(acquireDevRunnerLock(path.join(root, "other"), "pid 3, dev"));
      }),
    ),
  );

  it.effect("allows two runners from the same checkout when given different home directories", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const homeA = resolveHomeStatePaths({
          homeDirectory: root,
          configuredHome: path.join(root, "home-a"),
          isDevelopment: true,
          joinPath: path.join,
          resolvePath: path.resolve,
        });
        const homeB = resolveHomeStatePaths({
          homeDirectory: root,
          configuredHome: path.join(root, "home-b"),
          isDevelopment: true,
          joinPath: path.join,
          resolvePath: path.resolve,
        });

        assert.notEqual(homeA.stateDir, homeB.stateDir);
        yield* acquireDevRunnerLock(homeA.stateDir, "pid 101, checkout /repo, dev:desktop");
        yield* acquireDevRunnerLock(homeB.stateDir, "pid 102, checkout /repo, dev:desktop");
      }),
    ),
  );

  it.effect(
    "blocks different checkouts sharing the same home without deleting or stealing the lock",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          const sharedStateDir = resolveStateDir({
            baseDir: path.join(root, "shared-home"),
            isDevelopment: true,
            baseDirIsExplicit: true,
            joinPath: path.join,
          });

          yield* acquireDevRunnerLock(sharedStateDir, "pid 201, checkout /repo-a, dev:desktop");
          const error = yield* Effect.scoped(
            acquireDevRunnerLock(sharedStateDir, "pid 202, checkout /repo-b, dev:desktop"),
          ).pipe(Effect.flip);

          assert.equal(error._tag, "DevRunnerStateDirInUseError");
          assert.include(error.message, "pid 201, checkout /repo-a, dev:desktop");
          const ownerText = yield* fs.readFileString(
            path.join(sharedStateDir, "dev-runner-owner.txt"),
          );
          assert.equal(ownerText, "pid 201, checkout /repo-a, dev:desktop");
        }),
      ),
  );

  it.effect("unifies default new (.z3-code) and legacy (.ze-code) state dirs under dev/", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fakeHome = yield* fs.makeTempDirectoryScoped();

        const freshBase = yield* resolveDefaultHomeBaseDirEffect({
          homeDirectory: fakeHome,
          joinPath: path.join,
        });
        assert.equal(freshBase, path.join(fakeHome, ".z3-code"));
        assert.equal(
          resolveStateDir({
            baseDir: freshBase,
            isDevelopment: true,
            baseDirIsExplicit: false,
            joinPath: path.join,
          }),
          path.join(fakeHome, ".z3-code", "dev"),
        );

        yield* fs.makeDirectory(path.join(fakeHome, ".ze-code"), { recursive: true });
        const legacyBase = yield* resolveDefaultHomeBaseDirEffect({
          homeDirectory: fakeHome,
          joinPath: path.join,
        });
        assert.equal(legacyBase, path.join(fakeHome, ".ze-code"));
        assert.equal(
          resolveStateDir({
            baseDir: legacyBase,
            isDevelopment: true,
            baseDirIsExplicit: false,
            joinPath: path.join,
          }),
          path.join(fakeHome, ".ze-code", "dev"),
        );

        yield* fs.makeDirectory(path.join(fakeHome, ".z3-code"), { recursive: true });
        const preferredBase = yield* resolveDefaultHomeBaseDirEffect({
          homeDirectory: fakeHome,
          joinPath: path.join,
        });
        assert.equal(preferredBase, path.join(fakeHome, ".z3-code"));

        for (const dirName of [".z3-code", ".ze-code", ".t3"]) {
          assert.isTrue(
            isDefaultLiveHomeDir({
              baseDir: path.join(fakeHome, dirName),
              homeDirectory: fakeHome,
              joinPath: path.join,
              resolvePath: path.resolve,
            }),
          );
        }
      }),
    ),
  );

  it.effect("allows a clean restart after the previous lock scope exits", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const stateDir = path.join(root, ".z3-code", "dev");

        yield* Effect.scoped(acquireDevRunnerLock(stateDir, "pid 301, crashed-runner"));
        yield* acquireDevRunnerLock(stateDir, "pid 302, restarted-runner");

        const ownerText = yield* fs.readFileString(path.join(stateDir, "dev-runner-owner.txt"));
        assert.equal(ownerText, "pid 302, restarted-runner");
      }),
    ),
  );
});
