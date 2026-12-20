import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  HttpQuotaResponse,
  ProviderDriverKind,
  UsageLimitSourceError,
  type UsageLimitSourceAccount,
  type UsageLimitSourceConsumeResetCreditInput,
  type ProviderConsumeResetCreditResult,
  type ServerSettings,
  UsageLimitSourceConfig,
  settingsSecretLiteral,
  type UsageLimitSourceId,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { hubRoutes } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Queue from "effect/Queue";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClientError from "effect/http/HttpClientError";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { resolveSettingsSecrets } from "../secrets/settingsSecretValue.ts";
import * as Settings from "../serverSettings.ts";
import { windowLimitsModel } from "@t3tools/shared/usageLimits";
import { makeCliproxyApi } from "./cliproxyApi.ts";

const decodeHttpQuotaJson = Schema.decodeUnknownEffect(Schema.fromJsonString(HttpQuotaResponse));
const decodeHttpQuotaResponse = Effect.fn("UsageLimitSources.decodeHttpQuotaResponse")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  let bytes = 0;
  const text = yield* response.stream.pipe(
    Stream.mapEffect((chunk) => {
      bytes += chunk.byteLength;
      return bytes > 1024 * 1024
        ? Effect.fail(
            new HttpClientError.DecodeError({
              request: response.request,
              response,
              description: "HTTP quota response exceeds 1 MiB.",
            }),
          )
        : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (text, chunk) => text + chunk,
    ),
  );
  return yield* decodeHttpQuotaJson(text);
});

export class UsageLimitSources extends Context.Service<
  UsageLimitSources,
  {
    readonly current: Effect.Effect<ReadonlyArray<UsageLimitSourceSnapshot>>;
    readonly streamChanges: Stream.Stream<ReadonlyArray<UsageLimitSourceSnapshot>>;
    readonly refresh: Effect.Effect<void>;
    readonly consumeResetCredit: (
      input: UsageLimitSourceConsumeResetCreditInput,
    ) => Effect.Effect<ProviderConsumeResetCreditResult, UsageLimitSourceError>;
  }
>()("t3/usage/UsageLimitSources") {}

function sourceLabel(id: string, config: UsageLimitSourceConfig): string {
  if (config.label) return config.label;
  const fallback = id.trim() || "Usage limit source";
  try {
    return new URL(config.url).host || fallback;
  } catch {
    return fallback;
  }
}

const STARTUP_RETRY_DELAY = Duration.seconds(4);

function hasValidHttpQuotaAccounts(
  quotaAccounts: UsageLimitSourceSnapshot["quotaAccounts"],
): quotaAccounts is NonNullable<UsageLimitSourceSnapshot["quotaAccounts"]> {
  return quotaAccounts !== undefined && quotaAccounts.some((account) => account.windows.length > 0);
}

function parseHttpQuotaFetchedAt(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const trimmed = header.trim();
  if (trimmed.length === 0) return undefined;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return undefined;
  return DateTime.formatIso(DateTime.makeUnsafe(ms));
}

function sameSourceIdentityConfig(
  left: UsageLimitSourceConfig | undefined,
  right: UsageLimitSourceConfig | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.enabled === right.enabled &&
    left.kind === right.kind &&
    left.url === right.url &&
    samePlainValue(left.managementKey, right.managementKey)
  );
}

const STATIC_CONFIG_ERRORS = new Set([
  "Invalid HTTP quota source URL.",
  "No management key configured.",
]);

function isStartupRetryCandidate(source: UsageLimitSourceSnapshot): boolean {
  if (source.error !== undefined) {
    return !STATIC_CONFIG_ERRORS.has(source.error);
  }
  return source.kind === "http" && !hasValidHttpQuotaAccounts(source.quotaAccounts);
}

/**
 * A refused read of one account keeps its last good reading, as provider probes keep their bars
 * (see ServerProviderUsageLimits); a reading with none to keep stays listed as unreadable.
 * Anonymous bare-URL HTTP quota sources also keep their last good `quotaAccounts` on failed or
 * empty reads so transient bridge errors do not blank out the sidebar or usage overview.
 */
function keepLastGoodReadings(
  previous: ReadonlyArray<UsageLimitSourceSnapshot>,
  next: ReadonlyArray<UsageLimitSourceSnapshot>,
  previousEpochs?: ReadonlyMap<UsageLimitSourceId, number>,
  nextEpochs?: ReadonlyMap<UsageLimitSourceId, number>,
): ReadonlyArray<UsageLimitSourceSnapshot> {
  return next.map((source) => {
    if (
      previousEpochs !== undefined &&
      nextEpochs !== undefined &&
      (previousEpochs.get(source.id) ?? 0) !== (nextEpochs.get(source.id) ?? 0)
    ) {
      return source;
    }
    // Auth file names can be reused, so only the same hub and login may lend a reading.
    const before = previous.find(
      (candidate) =>
        candidate.id === source.id &&
        candidate.kind === source.kind &&
        candidate.endpoint === source.endpoint,
    );
    if (!before) return source;
    if (source.kind === "http") {
      // Only an anonymous bare URL carries `endpoint` to prove the target has not changed.
      if (
        source.endpoint !== undefined &&
        !hasValidHttpQuotaAccounts(source.quotaAccounts) &&
        hasValidHttpQuotaAccounts(before.quotaAccounts)
      ) {
        return {
          ...source,
          quotaAccounts: before.quotaAccounts,
          checkedAt: before.checkedAt,
        };
      }
      return source;
    }
    return {
      ...source,
      accounts: source.accounts.map((account) => {
        if (account.usageLimits.unavailable?.reason !== "probeFailed") return account;
        // Without a listed login, a reused auth file name cannot be told apart from the old one.
        if (account.email === undefined && account.workspaceId === undefined) return account;
        const last = before.accounts.find(
          (candidate) =>
            candidate.id === account.id &&
            candidate.driver === account.driver &&
            // Fingerprinted Antigravity readings omit the listed identity, so they are never lent.
            candidate.usageLimits.credentialFingerprint === undefined &&
            candidate.email === account.email &&
            candidate.workspaceId === account.workspaceId,
        );
        if (!last || last.usageLimits.unavailable) return account;
        // Only the reading is lent; an unread model list stays unknown.
        return { ...last, models: account.models };
      }),
    };
  });
}

function samePlainValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!samePlainValue(left[index], right[index])) return false;
    }
    return true;
  }
  const before = left as Record<string, unknown>;
  const after = right as Record<string, unknown>;
  for (const key of Object.keys(before)) {
    if (!samePlainValue(before[key], Object.hasOwn(after, key) ? after[key] : undefined)) {
      return false;
    }
  }
  for (const key of Object.keys(after)) {
    if (!Object.hasOwn(before, key) && after[key] !== undefined) {
      return false;
    }
  }
  return true;
}

function watchedUsageLimitSettings(
  settings: Pick<ServerSettings, "usageLimitSources" | "secretProviders">,
) {
  const hasEnabledSecretSource = Object.values(settings.usageLimitSources).some(
    (config) => config.enabled && typeof config.managementKey !== "string",
  );
  return {
    usageLimitSources: settings.usageLimitSources,
    ...(hasEnabledSecretSource ? { secretProviders: settings.secretProviders } : {}),
  };
}

function missingManagementKey(config: UsageLimitSourceConfig): string {
  return typeof config.managementKey === "string"
    ? "No management key configured."
    : "Could not read the management key from its secret provider.";
}

/** @public */
const HUB_AUTOMATIC_READ_INTERVAL_MS = 5 * 60_000;
export const make = Effect.gen(function* () {
  const api = yield* makeCliproxyApi;
  const http = yield* HttpClient.HttpClient;
  const settingsService = yield* Settings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const readManagementKey = Effect.fn("UsageLimitSources.readManagementKey")(function* (
    config: UsageLimitSourceConfig,
  ) {
    const resolved = yield* resolveSettingsSecrets(secrets, UsageLimitSourceConfig, config);
    return settingsSecretLiteral(resolved.managementKey);
  });
  // `null` until the first authoritative refresh completes so reconnecting clients
  // keep their carried snapshot instead of flashing empty during server startup/reload.
  const stateRef = yield* Ref.make<ReadonlyArray<UsageLimitSourceSnapshot> | null>(null);
  const configEpochRef = yield* Ref.make<ReadonlyMap<UsageLimitSourceId, number>>(new Map());
  const snapshotEpochRef = yield* Ref.make<ReadonlyMap<UsageLimitSourceId, number>>(new Map());
  const lastObservedSourcesRef = yield* Ref.make<ServerSettings["usageLimitSources"] | null>(null);
  const changes = yield* Effect.acquireRelease(
    PubSub.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>(),
    PubSub.shutdown,
  );

  const recordWatchedSources = Effect.fn("UsageLimitSources.recordWatchedSources")(function* (
    nextSources: ServerSettings["usageLimitSources"],
  ) {
    const previousSources = yield* Ref.getAndSet(lastObservedSourcesRef, nextSources);
    if (previousSources === null) return;
    const allIds = new Set([...Object.keys(previousSources), ...Object.keys(nextSources)]);
    const changedIds: Array<UsageLimitSourceId> = [];
    for (const rawId of allIds) {
      const id = rawId as UsageLimitSourceId;
      if (!sameSourceIdentityConfig(previousSources[id], nextSources[id])) {
        changedIds.push(id);
      }
    }
    if (changedIds.length === 0) return;
    yield* Ref.update(configEpochRef, (epochs) => {
      const next = new Map(epochs);
      for (const id of changedIds) {
        next.set(id, (next.get(id) ?? 0) + 1);
      }
      return next;
    });
  });

  const readSource = Effect.fn("UsageLimitSources.readSource")(function* (
    id: UsageLimitSourceId,
    config: UsageLimitSourceConfig,
  ) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const url = URL.parse(config.url);
    const base = {
      id,
      kind: config.kind,
      label: sourceLabel(id, config),
      ...(config.kind === "cliproxy" && url && /^https?:$/.test(url.protocol)
        ? {
            origin: url.origin,
            endpoint: `${url.origin}${url.pathname.replace(/(\/management\.html)?\/*$/i, "")}`,
          }
        : {}),
      // A token or query can scope the dataset, and neither may reach clients, so only an
      // anonymous bare URL names a source that environments share. Its path is kept as is.
      ...(config.kind === "http" &&
      url &&
      /^https?:$/.test(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      config.managementKey === ""
        ? { endpoint: `${url.origin}${url.pathname}` }
        : {}),
      checkedAt,
    } as const;
    const managementKey = yield* readManagementKey(config);
    if (config.kind === "http") {
      if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
        return { ...base, accounts: [], error: "Invalid HTTP quota source URL." };
      }
      if (typeof config.managementKey !== "string" && !managementKey) {
        return { ...base, accounts: [], error: "Could not resolve the quota source token." };
      }
      const request = HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeader("Accept", "application/json"),
      );
      const result = yield* http
        .execute(
          managementKey
            ? request.pipe(HttpClientRequest.setHeader("Authorization", `Bearer ${managementKey}`))
            : request,
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((response) =>
            decodeHttpQuotaResponse(response).pipe(
              Effect.map((body) => ({
                body,
                fetchedAt: parseHttpQuotaFetchedAt(response.headers["x-quota-fetched-at"]),
                refreshError: response.headers["x-quota-refresh-error"] === "1",
              })),
            ),
          ),
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.timeout("10 seconds"),
          Effect.result,
        );
      return result._tag === "Success"
        ? {
            ...base,
            checkedAt: result.success.fetchedAt ?? base.checkedAt,
            accounts: [],
            quotaAccounts: result.success.body.accounts,
            ...(result.success.refreshError
              ? { error: "HTTP quota source refresh failed; showing cached data." }
              : {}),
          }
        : { ...base, accounts: [], error: "Could not read the HTTP quota source." };
    }
    if (managementKey.length === 0) {
      return { ...base, accounts: [], error: missingManagementKey(config) };
    }
    const accounts = yield* api
      .readAccounts({ url: config.url, managementKey })
      .pipe(Effect.result);
    if (accounts._tag === "Failure") {
      yield* Effect.logDebug("usage limit source read failed", { id, cause: accounts.failure });
      return { ...base, accounts: [], error: accounts.failure.detail };
    }
    const { unreadProviders } = accounts.success;
    return {
      ...base,
      accounts: accounts.success.accounts,
      ...(unreadProviders.length > 0 ? { unreadProviders } : {}),
    };
  });

  const publish = Effect.fn("UsageLimitSources.publish")(function* (
    next: ReadonlyArray<UsageLimitSourceSnapshot>,
    nextEpochs: ReadonlyMap<UsageLimitSourceId, number>,
  ) {
    const changed = yield* Ref.modify(stateRef, (previous) =>
      previous !== null && samePlainValue(previous, next) ? [false, previous] : [true, next],
    );
    yield* Ref.set(snapshotEpochRef, nextEpochs);
    if (changed) yield* PubSub.publish(changes, next);
  });

  // Serialize refreshes so slow old-settings reads cannot resurrect removed sources after newer refreshes.
  const refreshLock = yield* Semaphore.make(1);
  const refreshSources = Effect.fn("UsageLimitSources.refresh")(
    function* (automatic: boolean) {
      const settings = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed((): ServerSettings | null => null),
      );
      if (settings === null) return;
      const configuredSources = settings.usageLimitSources;
      yield* Ref.update(lastObservedSourcesRef, (current) => current ?? configuredSources);
      const epochsBefore = new Map(yield* Ref.get(configEpochRef));
      const entries = Object.entries(configuredSources).filter(([, config]) => config.enabled);
      const before = yield* Ref.get(stateRef);
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const priorEpochs = yield* Ref.get(snapshotEpochRef);
      const snapshots = yield* Effect.forEach(
        entries,
        ([id, config]) => {
          const last =
            automatic && config.kind === "cliproxy"
              ? before?.find((source) => source.id === id)
              : undefined;
          return last &&
            priorEpochs.get(last.id) === (epochsBefore.get(last.id) ?? 0) &&
            now - Date.parse(last.checkedAt) < HUB_AUTOMATIC_READ_INTERVAL_MS
            ? Effect.succeed(last)
            : readSource(id as UsageLimitSourceId, config);
        },
        { concurrency: "unbounded" },
      );
      const epochsAfter = yield* Ref.get(configEpochRef);
      const previous = (yield* Ref.get(stateRef)) ?? [];
      const previousEpochs = yield* Ref.get(snapshotEpochRef);
      const validSnapshots = snapshots.filter(
        (snapshot) => (epochsAfter.get(snapshot.id) ?? 0) === (epochsBefore.get(snapshot.id) ?? 0),
      );
      const nextEpochs = new Map<UsageLimitSourceId, number>();
      for (const snapshot of validSnapshots) {
        nextEpochs.set(snapshot.id, epochsBefore.get(snapshot.id) ?? 0);
      }
      yield* publish(
        keepLastGoodReadings(previous, validSnapshots, previousEpochs, epochsBefore),
        nextEpochs,
      );
    },
    refreshLock.withPermits(1),
    Effect.ignoreCause({ log: true }),
  );
  const refresh = refreshSources(false);
  const automaticRefresh = refreshSources(true);

  // Shares the refresh lock so a stale in-flight read cannot overwrite a redemption.
  const consumeResetCredit = Effect.fn("UsageLimitSources.consumeResetCredit")(function* (
    input: UsageLimitSourceConsumeResetCreditInput,
  ) {
    const settings = yield* settingsService.getSettings.pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; clients show only this detail
      Effect.mapError(() => new UsageLimitSourceError({ detail: "Could not read hub settings." })),
    );
    const config = settings.usageLimitSources[input.sourceId];
    if (!config?.enabled || config.kind !== "cliproxy") {
      return yield* new UsageLimitSourceError({
        detail: "The usage limit source is missing or disabled.",
      });
    }
    const managementKey = yield* readManagementKey(config);
    if (managementKey.length === 0) {
      return yield* new UsageLimitSourceError({ detail: missingManagementKey(config) });
    }
    const result = yield* api.consume(
      { url: config.url, managementKey },
      input.accountId,
      input.creditId,
    );
    // A redemption changes the reading, so a refused re-read must not bring back the one before it.
    const snapshot = yield* readSource(input.sourceId, config);
    const previous = (yield* Ref.get(stateRef)) ?? [];
    const previousEpochs = yield* Ref.get(snapshotEpochRef);
    yield* publish(
      previous.map((source) => (source.id === input.sourceId ? snapshot : source)),
      previousEpochs,
    );
    return result;
  }, refreshLock.withPermits(1));

  const emptyWatchedSettings = {
    usageLimitSources: {} as ServerSettings["usageLimitSources"],
  };
  const intervalOf = (settings: ServerSettings) =>
    Duration.toMillis(
      resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
    );
  const intervalChanges = yield* Queue.sliding<void>(1);
  const lastInterval = yield* Ref.make<number | undefined>(undefined);
  const settingsChanges = (yield* settingsService.subscribeChanges).pipe(
    Stream.tap((settings) =>
      Ref.getAndSet(lastInterval, intervalOf(settings)).pipe(
        Effect.flatMap((previous) =>
          previous === intervalOf(settings)
            ? Effect.void
            : Queue.offer(intervalChanges, undefined).pipe(Effect.asVoid),
        ),
      ),
    ),
  );
  yield* Stream.concat(
    Stream.fromEffect(
      settingsService.getSettings.pipe(
        Effect.map(watchedUsageLimitSettings),
        Effect.orElseSucceed(() => emptyWatchedSettings),
      ),
    ),
    settingsChanges.pipe(Stream.map(watchedUsageLimitSettings)),
  ).pipe(
    Stream.changesWith((previous, next) => samePlainValue(previous, next)),
    Stream.tap((watched) => recordWatchedSources(watched.usageLimitSources)),
    Stream.drop(1),
    Stream.runForEach(() => refresh),
    Effect.forkScoped,
  );

  const interval = settingsService.getSettings.pipe(
    Effect.map(
      (settings) => resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
    ),
    Effect.orElseSucceed(() => DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL),
  );
  yield* Effect.forever(
    interval.pipe(
      Effect.tap((wait) => Ref.set(lastInterval, Duration.toMillis(wait))),
      Effect.flatMap((wait) =>
        // oxlint-disable-next-line effecttsgo/race-first-with-sleep-to-timeout -- races the interval against a settings-change signal, not a timeout
        Effect.raceFirst(
          Effect.sleep(Duration.isPositive(wait) ? wait : "60 seconds").pipe(Effect.as(true)),
          Queue.take(intervalChanges).pipe(Effect.as(false)),
        ),
      ),
      Effect.flatMap((elapsed) => (elapsed ? interval : Effect.succeed(Duration.zero))),
      Effect.flatMap((current) =>
        Duration.isPositive(current)
          ? backgroundPolicy.shouldRunScopeWork({ type: "provider-status" })
          : Effect.succeed(false),
      ),
      Effect.flatMap((shouldRun) => (shouldRun ? automaticRefresh : Effect.void)),
      Effect.ignoreCause({ log: true }),
    ),
  ).pipe(Effect.forkScoped);

  const retryStartupFailedSources = Effect.gen(function* () {
    const current = yield* Ref.get(stateRef);
    if (current === null) return;
    const failedIds = new Set(current.filter(isStartupRetryCandidate).map((source) => source.id));
    if (failedIds.size === 0) return;
    const settings = yield* settingsService.getSettings.pipe(
      Effect.orElseSucceed((): ServerSettings | null => null),
    );
    if (settings === null) return;
    const epochsBefore = new Map(yield* Ref.get(configEpochRef));
    const entries = Object.entries(settings.usageLimitSources).filter(
      ([id, config]) => config.enabled && failedIds.has(id as UsageLimitSourceId),
    );
    if (entries.length === 0) return;
    const retried = yield* Effect.forEach(
      entries,
      ([id, config]) =>
        readSource(id as UsageLimitSourceId, config).pipe(
          Effect.map((snapshot) => [id as UsageLimitSourceId, snapshot] as const),
        ),
      { concurrency: "unbounded" },
    );
    const epochsAfter = yield* Ref.get(configEpochRef);
    const retriedById = new Map<UsageLimitSourceId, UsageLimitSourceSnapshot>();
    for (const [id, snapshot] of retried) {
      if ((epochsAfter.get(id) ?? 0) === (epochsBefore.get(id) ?? 0)) {
        retriedById.set(id, snapshot);
      }
    }
    if (retriedById.size === 0) return;
    const latest = (yield* Ref.get(stateRef)) ?? [];
    const previousEpochs = yield* Ref.get(snapshotEpochRef);
    const merged = latest.map((existing) => retriedById.get(existing.id) ?? existing);
    const nextEpochs = new Map(previousEpochs);
    for (const id of retriedById.keys()) {
      nextEpochs.set(id, epochsBefore.get(id) ?? 0);
    }
    yield* publish(keepLastGoodReadings(latest, merged, previousEpochs, nextEpochs), nextEpochs);
  }).pipe(refreshLock.withPermits(1), Effect.ignoreCause({ log: true }));

  const startupRefresh = Effect.gen(function* () {
    yield* refresh;
    const initial = yield* Ref.get(stateRef);
    if (initial === null || !initial.some(isStartupRetryCandidate)) return;
    yield* Effect.sleep(STARTUP_RETRY_DELAY);
    yield* retryStartupFailedSources;
  }).pipe(Effect.ignoreCause({ log: true }));

  yield* startupRefresh.pipe(Effect.forkScoped);

  return {
    current: Ref.get(stateRef).pipe(Effect.map((state) => state ?? [])),
    consumeResetCredit,
    refresh,
    get streamChanges() {
      return Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          const snapshot = yield* Ref.get(stateRef);
          const sourceStream =
            snapshot === null
              ? Stream.fromSubscription(subscription)
              : Stream.concat(Stream.make(snapshot), Stream.fromSubscription(subscription));
          return sourceStream.pipe(
            Stream.changesWith((previous, next) => samePlainValue(previous, next)),
          );
        }),
      );
    },
  } satisfies UsageLimitSources["Service"];
});

export const layer = Layer.effect(UsageLimitSources, make).pipe(
  Layer.provide(SecretResolverLayer.layer),
);

const MOBILE_HTTP_QUOTA_DRIVER = ProviderDriverKind.make("opencode");

/**
 * Official mobile clients drop `kind: "http"` snapshots or render them as plain text.
 * Project standalone HTTP quota accounts into `cliproxy` `opencode` accounts so mobile
 * renders native progress-bar cards without changing desktop output.
 */
export function projectUsageLimitSourcesForMobile(
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
): ReadonlyArray<UsageLimitSourceSnapshot> {
  return sources.map((source) => {
    if (source.kind !== "http") return source;
    const standalone = (source.quotaAccounts ?? []).filter(
      (account) => account.providerInstanceId === undefined && account.windows.length > 0,
    );
    if (standalone.length === 0) return source;

    const labelCounts = new Map<string, number>();
    for (const account of standalone) {
      const label = account.label.trim();
      if (label.length > 0) {
        labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
      }
    }

    const usedIds = new Set<string>();
    const accounts: UsageLimitSourceAccount[] = standalone.map((account) => {
      const label = account.label.trim();
      const preferredId =
        label.length > 0 && labelCounts.get(label) === 1
          ? label
          : label.length > 0
            ? `${label} (${account.id})`
            : account.id;
      let id = preferredId;
      let suffix = 2;
      while (usedIds.has(id)) {
        id = `${preferredId} #${suffix}`;
        suffix += 1;
      }
      usedIds.add(id);
      return {
        id,
        driver: MOBILE_HTTP_QUOTA_DRIVER,
        usageLimits: {
          checkedAt: source.checkedAt,
          windows: account.windows,
        },
      };
    });

    const { quotaAccounts: _quotaAccounts, ...rest } = source;
    return {
      ...rest,
      kind: "cliproxy",
      accounts,
    };
  });
}

/** A hub returns a usage limit only when every account it routes the model to is spent. */
export function hubPoolResetAt(
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
  driver: ProviderDriverKind,
  model: string | null,
  now: number,
): string | null {
  let earliest: number | null = null;
  const routes = hubRoutes(sources, driver, model);
  for (const account of sources.flatMap((source) => source.accounts).filter(routes)) {
    // An unread account may be the one still blocked, so its refill is unknown.
    if (account.usageLimits.unavailable) return null;
    const spent = account.usageLimits.windows.filter(
      (window) => window.usedPercent >= 100 && windowLimitsModel(window, model),
    );
    if (spent.length === 0) return null;
    const resets = spent.map((window) => Date.parse(window.resetsAt ?? ""));
    if (resets.some((reset) => !Number.isFinite(reset))) return null;
    const recoversAt = Math.max(...resets);
    if (recoversAt <= now) return null;
    earliest = earliest === null ? recoversAt : Math.min(earliest, recoversAt);
  }
  return earliest === null ? null : DateTime.formatIso(DateTime.makeUnsafe(earliest));
}

export class UsageLimitResetFallback extends Context.Reference<{
  readonly resetAt: (
    driver: ProviderDriverKind,
    endpoint: string,
    model: string | null,
  ) => Effect.Effect<string | null>;
}>("t3/usage/UsageLimitResetFallback", {
  defaultValue: () => ({ resetAt: () => Effect.succeed(null) }),
}) {}

export const layerResetFallback = Layer.effect(
  UsageLimitResetFallback,
  Effect.gen(function* () {
    const sources = yield* UsageLimitSources;
    return {
      resetAt: Effect.fn("UsageLimitResetFallback.resetAt")(function* (driver, endpoint, model) {
        // Only the hub at the instance's endpoint serves its turns.
        const atEndpoint = Effect.map(sources.current, (current) =>
          current.filter((source) => source.origin === endpoint),
        );
        if ((yield* atEndpoint).length === 0) return null;
        // The pool usually ran out after the last poll, so the cached accounts still show room.
        yield* sources.refresh.pipe(Effect.timeout("5 seconds"), Effect.ignore);
        return hubPoolResetAt(
          yield* atEndpoint,
          driver,
          model,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
      }),
    };
  }),
);
