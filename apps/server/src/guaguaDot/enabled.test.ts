import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { guaguaDotEnabled, internalInspection, layer, workRequestsEnabled } from "./enabled.ts";
import { makeManagerTodos } from "./todos.ts";

it.effect("loads the local opt-in once per home and respects explicit overrides", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const config = path.join(home, "guagua-dot.json");
    const enabled = (env: NodeJS.ProcessEnv) =>
      guaguaDotEnabled.pipe(
        Effect.provideService(HostProcess.Environment, env),
        Effect.provide(layer(home)),
      );
    assert.isFalse(yield* enabled({}));
    yield* fs.writeFileString(config, "broken");
    assert.isFalse(yield* enabled({}));
    yield* fs.writeFileString(config, '{"enabled":false}');
    assert.isTrue(yield* enabled({ Z3_GUAGUA_DOT: "1" }));
    yield* fs.writeFileString(config, '{"enabled":true}');
    assert.isFalse(yield* enabled({ Z3_GUAGUA_DOT: "0" }));
    assert.isTrue(yield* enabled({}));
    const work = (env: NodeJS.ProcessEnv = {}) =>
      workRequestsEnabled.pipe(
        Effect.provideService(HostProcess.Environment, env),
        Effect.provide(layer(home)),
      );
    assert.isFalse(yield* work({ Z3_GUAGUA_DOT: "1" }));
    yield* fs.writeFileString(config, '{"enabled":true,"workRequestsEnabled":"true"}');
    assert.isFalse(yield* work());
    assert.isTrue(yield* enabled({}));
    yield* fs.writeFileString(config, '{"enabled":true,"workRequestsEnabled":true}');
    assert.isTrue(yield* work());
    assert.isFalse(yield* work({ Z3_GUAGUA_DOT: "0" }));
    yield* fs.writeFileString(config, '{"enabled":true,"internalInspectionIds":["trusted-check"]}');
    const inspection = (id: string, trigger: "scheduled" | "manual" | "webhook") =>
      internalInspection(id, trigger).pipe(
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(layer(home)),
      );
    assert.isTrue(yield* inspection("trusted-check", "scheduled"));
    assert.isFalse(yield* inspection("daily-brief", "scheduled"));
    assert.isFalse(yield* inspection("trusted-check", "manual"));
    assert.isFalse(yield* inspection("trusted-check", "webhook"));
    const dir = path.join(home, ".z3-code-dot", "memory");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, "TODOS.md"), "## Working\n- [ ] Build");
    const read = (env: NodeJS.ProcessEnv) =>
      makeManagerTodos.pipe(
        Effect.flatMap((stream) => Stream.runCollect(Stream.take(stream, 1))),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.Environment, env),
        Effect.provide(layer(home)),
      );
    assert.equal((yield* read({}))[0]?.items?.[0]?.title, "Build");
    assert.isNull((yield* read({ Z3_GUAGUA_DOT: "0" }))[0]?.items);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
