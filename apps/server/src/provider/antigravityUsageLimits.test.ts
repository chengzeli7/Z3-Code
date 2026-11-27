import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";
import type { AntigravityCliQuota } from "./antigravityCliQuota.ts";

const fixture = Effect.fn("AntigravityUsageTest.fixture")(function* (
  options: {
    authMethod?: "oauth-personal" | "oauth-business" | "gemini-api-key";
    readCliQuota?: Effect.Effect<AntigravityCliQuota | undefined>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const profileDirectory = yield* fs.makeTempDirectoryScoped();
  const acpDirectory = path.join(profileDirectory, "antigravity-acp");
  yield* fs.makeDirectory(path.join(acpDirectory, "cache"), { recursive: true });
  yield* fs.makeDirectory(path.join(acpDirectory, "log"));
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: options.authMethod ?? "oauth-personal",
    ...(options.readCliQuota ? { readCliQuota: options.readCliQuota } : {}),
  });
  return {
    ...usage,
    writeAuthState: (state: string) =>
      fs.writeFileString(path.join(acpDirectory, "cache", "acp-auth-state.json"), state),
    writeLog: (email: string) =>
      fs.writeFileString(
        path.join(acpDirectory, "log", "acp-server-20261009_120000-123.log"),
        [
          'I1009 12:00:01.000000 1 manager.go:819] ACP authenticate: methodId="oauth-personal" meta=map[]',
          "I1009 12:00:01.000001 1 auth.go:157] ChainedAuth: authenticated via keyring (effective: keyring)",
          `I1009 12:00:01.000002 1 server_oauth.go:226] OAuth: authenticated successfully as ${email}`,
        ].join("\n"),
      ),
  };
});

const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

describe("Antigravity subscription limits", () => {
  it.effect("uses CLI quota only for the Google account authenticated in this profile", () =>
    Effect.gen(function* () {
      let email = "someone@example.com";
      let reads = 0;
      const { probe, clear, writeAuthState, writeLog } = yield* fixture({
        readCliQuota: Effect.sync(() => {
          reads++;
          return {
            email,
            quota: {
              "gemini-weekly": { remaining_fraction: 0.75, reset_time: "2026-10-11T12:00:00Z" },
              "3p-5h": { remaining_fraction: 0.5 },
              "gemini-carbon-weekly": { remaining_fraction: 1, disabled: true },
            },
          };
        }),
      });
      yield* writeAuthState('{"methodId":"oauth-personal"}');
      expect(yield* probe).toMatchObject({
        windows: [],
        unavailable: {
          reason: "probeFailed",
          message: "Antigravity quota data is unavailable for this sign-in.",
        },
      });
      expect(reads).toBe(0);

      yield* writeLog("Someone@example.com");
      const limits = yield* probe;
      expect(limits.unavailable).toBeUndefined();
      expect(limits.windows).toMatchObject([
        { id: "3p-5h", label: "Claude & GPT (shared) · 5-hour", kind: "session", usedPercent: 50 },
        {
          id: "gemini-weekly",
          label: "Gemini · Weekly",
          kind: "weekly",
          usedPercent: 25,
          resetsAt: "2026-10-11T12:00:00.000Z",
        },
      ]);
      expect(JSON.stringify(limits)).not.toContain(email);
      expect(yield* probe).toMatchObject({ windows: limits.windows });
      expect(reads).toBe(1);

      email = "another@example.com";
      yield* clear;
      expect(yield* probe).toMatchObject({ windows: [], unavailable: { reason: "unsupported" } });
      expect(reads).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("asks for a Google sign-in when the CLI uses another method", () =>
    Effect.gen(function* () {
      const { probe, writeAuthState } = yield* fixture({ readCliQuota: Effect.undefined });
      for (const state of ['{"methodId":"oauth-business"}', "invalid JSON"]) {
        yield* writeAuthState(state);
        expect((yield* probe).unavailable?.message).toBe(
          "Sign in with Google to see Antigravity limits.",
        );
      }
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("does not read the CLI for API keys, business sign-ins, or without a reader", () =>
    Effect.gen(function* () {
      let reads = 0;
      const readCliQuota = Effect.sync(() => {
        reads++;
        return undefined;
      });
      for (const options of [
        { authMethod: "gemini-api-key" as const, readCliQuota },
        { authMethod: "oauth-business" as const, readCliQuota },
        {},
      ]) {
        const { probe } = yield* fixture(options);
        expect((yield* probe).unavailable?.reason).toBe("unsupported");
      }
      expect(reads).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );
});
