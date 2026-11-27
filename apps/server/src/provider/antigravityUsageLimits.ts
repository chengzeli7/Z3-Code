import type { AntigravitySettings, ServerProviderUsageWindow } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import type { AntigravityCliQuota } from "./antigravityCliQuota.ts";

// Quota comes only from the CLI's own status output, never from Google's internal APIs.
const SUMMARY_WINDOW_MINS = new Map([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);

interface QuotaBucket {
  readonly bucketId: string;
  readonly window: "5h" | "weekly" | undefined;
  readonly remainingFraction: number | undefined;
  readonly resetTime: string | undefined;
  readonly disabled: boolean | undefined;
}

const decodeCliAuthState = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ methodId: Schema.String })),
);

function iso(value: string | undefined): string | undefined {
  const parsed = value ? DateTime.make(value) : Option.none();
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
}

function summaryResetTime(
  bucket: QuotaBucket,
  windowDurationMins: number | undefined,
  observedAt: number,
): string | undefined {
  // Untouched buckets report a rolling full-window reset.
  const untouched =
    bucket.remainingFraction === 1 &&
    windowDurationMins !== undefined &&
    Math.abs(Date.parse(bucket.resetTime ?? "") - observedAt - windowDurationMins * 60_000) <=
      60_000;
  return untouched ? undefined : bucket.resetTime;
}

function quotaWindows(buckets: ReadonlyArray<QuotaBucket>, observedAt: number) {
  const windows: ServerProviderUsageWindow[] = [];
  for (const bucket of buckets) {
    if (bucket.disabled || bucket.remainingFraction === undefined) continue;
    if (!Number.isFinite(bucket.remainingFraction)) continue;
    // Argon and Carbon are metered separately from the default Gemini buckets.
    const family = bucket.bucketId.startsWith("gemini-argon-")
      ? "Gemini Argon"
      : bucket.bucketId.startsWith("gemini-carbon-")
        ? "Gemini Carbon"
        : bucket.bucketId.startsWith("gemini-")
          ? "Gemini"
          : bucket.bucketId.startsWith("3p-")
            ? "Claude & GPT (shared)"
            : bucket.bucketId;
    const windowDurationMins = SUMMARY_WINDOW_MINS.get(bucket.window ?? "");
    const resetsAt = iso(summaryResetTime(bucket, windowDurationMins, observedAt));
    windows.push({
      id: bucket.bucketId,
      label: `${family} · ${bucket.window === "weekly" ? "Weekly" : bucket.window === "5h" ? "5-hour" : "Quota"}`,
      kind: bucket.window === "weekly" ? "weekly" : bucket.window === "5h" ? "session" : "other",
      usedPercent: (1 - Math.max(0, Math.min(1, bucket.remainingFraction))) * 100,
      ...(resetsAt ? { resetsAt } : {}),
      ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
    });
  }
  return windows;
}

const sha256 = Effect.fnUntraced(function* (text: string) {
  const digest = yield* (yield* Digest.Digest).digest(
    Digest.sha256,
    new TextEncoder().encode(text),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
});

const readPersonalKeyringAccount = Effect.fn("readPersonalKeyringAccount")(function* (
  acpDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(acpDirectory, "log");
  const entries = yield* fs.readDirectoryEntries(directory);
  const latest = entries
    .filter(
      (entry) => entry.type === "File" && /^acp-server-\d{8}_\d{6}-\d+\.log$/.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort()
    .at(-1);
  if (!latest) return undefined;
  const log = yield* fs.open(path.join(directory, latest), { flag: "r" });
  const limit = 128 * 1024;
  const { size } = yield* log.stat;
  const bytes = yield* log.readAlloc(limit, {
    position: size > BigInt(limit) ? size - BigInt(limit) : 0n,
  });
  if (Option.isNone(bytes)) return undefined;
  const text = new TextDecoder().decode(bytes.value);
  const start = text.lastIndexOf("] ACP authenticate:");
  if (start < 0) return undefined;
  const auth = text.slice(start);
  if (
    !auth.startsWith('] ACP authenticate: methodId="oauth-personal"') ||
    !auth.includes("ChainedAuth: authenticated via keyring (effective: keyring)")
  ) {
    return undefined;
  }
  return /\] OAuth: authenticated successfully as ([^\s@]+@[^\s@]+)\s*$/m
    .exec(auth)?.[1]
    ?.toLowerCase();
}, Effect.scoped);

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly readCliQuota?: Effect.Effect<AntigravityCliQuota | undefined>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Digest.Digest;
  const acpDirectory = path.join(input.profileDirectory, "antigravity-acp");
  const cliAuthStatePath = path.join(acpDirectory, "cache", "acp-auth-state.json");
  const [readCliQuota, clearCliQuota] = yield* Effect.cachedInvalidateWithTTL(
    (input.readCliQuota ?? Effect.undefined).pipe(
      Effect.flatMap((status) =>
        Clock.currentTimeMillis.pipe(Effect.map((observedAt) => ({ status, observedAt }))),
      ),
    ),
    "10 minutes",
  );

  const read = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (input.authMethod !== "oauth-personal" || !input.readCliQuota) {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    const authState = yield* fs
      .readFileString(cliAuthStatePath)
      .pipe(Effect.flatMap(decodeCliAuthState), Effect.option);
    if (Option.isNone(authState) || authState.value.methodId !== input.authMethod) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: "Sign in with Google to see Antigravity limits.",
      });
    }
    // The CLI's OS keyring is shared; only publish when the account matches this ACP profile.
    const expected = yield* readPersonalKeyringAccount(acpDirectory).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.orElseSucceed(() => undefined),
    );
    const quota = expected ? yield* readCliQuota : undefined;
    if (quota?.status && quota.status.email.toLowerCase() !== expected) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: "Antigravity CLI is signed in with a different Google account.",
      });
    }
    const windows = quota?.status
      ? quotaWindows(
          Object.entries(quota.status.quota).map(([bucketId, bucket]) => ({
            bucketId,
            window: bucketId.endsWith("-weekly")
              ? "weekly"
              : bucketId.endsWith("-5h")
                ? "5h"
                : undefined,
            remainingFraction: bucket.remaining_fraction,
            resetTime: bucket.reset_time,
            disabled: bucket.disabled,
          })),
          quota.observedAt,
        )
      : [];
    if (!quota || windows.length === 0) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Antigravity quota data is unavailable for this sign-in.",
      });
    }
    return {
      ...makeUsageLimits({
        checkedAt: DateTime.formatIso(DateTime.makeUnsafe(quota.observedAt)),
        windows,
      }),
      credentialFingerprint: yield* sha256(`antigravity-cli-email\0${expected}`),
    };
  });
  const probe = read.pipe(
    Effect.provideService(Digest.Digest, crypto),
    Effect.timeout("30 seconds"),
    Effect.catch(() =>
      Effect.gen(function* () {
        return makeUnavailableUsageLimits({
          checkedAt: DateTime.formatIso(yield* DateTime.now),
          reason: "probeFailed",
          message: "Could not read Antigravity limits. Refresh provider status to retry.",
        });
      }),
    ),
    Effect.tap((limits) =>
      Effect.annotateCurrentSpan({
        "antigravity.quota.window_count": limits.windows.length,
        "antigravity.quota.unavailable": limits.unavailable?.reason ?? "none",
      }),
    ),
    Effect.withSpan("AntigravityUsageProbe.read"),
  );
  return { probe, clear: clearCliQuota };
});
