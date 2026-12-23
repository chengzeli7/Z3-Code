import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

// A private, per-home opt-in. Never inherit it into spawned servers or expose it via settings RPC.
const persisted = Context.Reference<boolean>("t3/guaguaDot/persisted", {
  defaultValue: () => false,
});
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ enabled: Schema.Boolean })),
);

export const layer = (stateDir: string) =>
  Layer.effect(
    persisted,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const json = yield* fs.readFileString(path.join(stateDir, "guagua-dot.json"));
      return (yield* decode(json)).enabled;
    }).pipe(Effect.orElseSucceed(() => false)),
  );

export const guaguaDotEnabled = Effect.gen(function* () {
  const override = (yield* HostProcess.Environment).Z3_GUAGUA_DOT;
  if (override === "0" || override === "1") return override === "1";
  return yield* persisted;
});
