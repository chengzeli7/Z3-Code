import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

// A private, per-home opt-in. Never inherit it into spawned servers or expose it via settings RPC.
const disabled = { enabled: false, workRequestsEnabled: false, inspections: new Set<string>() };
const persisted = Context.Reference<typeof disabled>("t3/guaguaDot/persisted", {
  defaultValue: () => disabled,
});
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      enabled: Schema.Boolean,
      workRequestsEnabled: Schema.optional(Schema.Unknown),
      internalInspectionIds: Schema.optional(Schema.Unknown),
    }),
  ),
);

export const layer = (stateDir: string) =>
  Layer.effect(
    persisted,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const json = yield* fs.readFileString(path.join(stateDir, "guagua-dot.json"));
      const settings = yield* decode(json);
      return {
        enabled: settings.enabled,
        workRequestsEnabled: settings.workRequestsEnabled === true,
        inspections: new Set<string>(
          Array.isArray(settings.internalInspectionIds)
            ? settings.internalInspectionIds.filter((id): id is string => typeof id === "string")
            : [],
        ),
      };
    }).pipe(Effect.orElseSucceed(() => disabled)),
  );

export const guaguaDotEnabled = Effect.gen(function* () {
  const override = (yield* HostProcess.Environment).Z3_GUAGUA_DOT;
  if (override === "0" || override === "1") return override === "1";
  return (yield* persisted).enabled;
});

export const workRequestsEnabled = Effect.gen(function* () {
  return (yield* guaguaDotEnabled) && (yield* persisted).workRequestsEnabled;
});

// Only local operator configuration can opt a schedule into the quiet lane.
// A manual run or a webhook remains an explicit delivery, even for the same task.
export const internalInspection = Effect.fn("GuaguaDot.internalInspection")(function* (
  id: string,
  trigger: "scheduled" | "manual" | "webhook",
) {
  return (
    trigger === "scheduled" && (yield* guaguaDotEnabled) && (yield* persisted).inspections.has(id)
  );
});
