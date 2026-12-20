import { backgroundPolicyTestLayer } from "../../testkit/PullRequestFixtures.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  RpcClientId,
  SecretProviderId,
  SecretProviderKind,
  ServerConfigStreamEvent,
  UsageLimitSourceId,
  applyUsageLimitSourceCheckStamps,
  usageLimitSourceCheckStamps,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type ServerSettings as ServerSettingsValue,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
} from "@t3tools/shared/usageLimits";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "./UsageLimitSources.ts";

const encodeConfigEvent = Schema.encodeSync(ServerConfigStreamEvent);

const layerEmptySecretResolver = Layer.succeed(
  SecretResolver.SecretResolver,
  SecretResolver.SecretResolver.of({
    label: (provider) => Effect.succeed(provider),
    read: (references) => Effect.succeed(references.map(() => undefined)),
    invalidate: () => Effect.void,
  }),
);

const layerBackgroundPolicy = BackgroundPolicy.layer.pipe(
  Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
);

const layerUsageTestEnv = (
  overrides: Parameters<typeof ServerSettings.layerTest>[0],
  httpClient: HttpClient.HttpClient,
  secretResolver: Layer.Layer<SecretResolver.SecretResolver> = layerEmptySecretResolver,
) =>
  Layer.mergeAll(
    layerBackgroundPolicy,
    secretResolver,
    Layer.succeed(HttpClient.HttpClient, httpClient),
    NodeCrypto.layer,
  ).pipe(Layer.provideMerge(ServerSettings.layerTest(overrides)));

it.effect("keeps malformed source URLs encodable for config subscribers", () =>
  Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    yield* sources.refresh;
    const snapshots = yield* sources.current;
    expect(snapshots.map((source) => source.label)).toEqual([
      "local-hub",
      "opaque-hub",
      "Named hub",
      "hub.test:8317",
      "Usage limit source",
    ]);
    // Only an http(s) hub URL names an endpoint an agent can be sent to.
    expect(snapshots.map((source) => source.origin)).toEqual([
      undefined,
      undefined,
      undefined,
      "https://hub.test:8317",
      undefined,
    ]);
    expect(snapshots[3]?.endpoint).toBe("https://hub.test:8317/team-a");
    expect(() =>
      encodeConfigEvent({
        version: 1,
        type: "usageLimitSourcesUpdated",
        payload: { sources: snapshots },
      }),
    ).not.toThrow();
    expect(snapshots.every((source) => source.error === "No management key configured.")).toBe(
      true,
    );
  }).pipe(
    Effect.provide(
      layerUsageTestEnv(
        {
          usageLimitSources: {
            [UsageLimitSourceId.make("local-hub")]: {
              kind: "cliproxy",
              url: "localhost:8317",
              managementKey: "",
              enabled: true,
            },
            [UsageLimitSourceId.make("opaque-hub")]: {
              kind: "cliproxy",
              url: "file:///tmp/hub",
              managementKey: "",
              enabled: true,
            },
            [UsageLimitSourceId.make("named-hub")]: {
              kind: "cliproxy",
              url: "localhost:8317",
              label: "Named hub",
              managementKey: "",
              enabled: true,
            },
            [UsageLimitSourceId.make("valid-hub")]: {
              kind: "cliproxy",
              url: "https://hub.test:8317/team-a/management.html",
              managementKey: "",
              enabled: true,
            },
            [UsageLimitSourceId.make(" ")]: {
              kind: "cliproxy",
              url: "localhost:8317",
              managementKey: "",
              enabled: true,
            },
          },
        },
        HttpClient.make(() => Effect.die("Unexpected network request")),
      ),
    ),
  ),
);

it.effect("publishes validated HTTP quotas as display-only accounts", () => {
  const window = { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 };
  const accounts = [
    { id: "account", label: "External plan", providerInstanceId: "work-codex", windows: [window] },
  ];
  let usedPercent = 35;
  let oversized = false;
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      expect(url.href).toBe("https://quota.test/v1");
      expect(request.headers.authorization).toBe("Bearer test-token");
      return HttpClientResponse.fromWeb(
        request,
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({
                    version: 1,
                    accounts: [{ ...accounts[0], windows: [{ ...window, usedPercent }] }],
                  }),
                ),
              );
              if (oversized) controller.enqueue(new Uint8Array(1024 * 1024).fill(32));
              controller.close();
            },
          }),
        ),
      );
    }),
  );
  return Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    yield* sources.refresh;
    const [snapshot] = yield* sources.current;
    expect(snapshot).toMatchObject({ kind: "http", accounts: [], quotaAccounts: accounts });
    expect(snapshot?.origin).toBeUndefined();
    // The token may scope the dataset, so this source is never shared across environments.
    expect(snapshot?.endpoint).toBeUndefined();
    usedPercent = 101;
    yield* sources.refresh;
    const [failed] = yield* sources.current;
    expect(failed).toMatchObject({ accounts: [], error: "Could not read the HTTP quota source." });
    expect(failed?.quotaAccounts).toBeUndefined();
    usedPercent = 35;
    oversized = true;
    yield* sources.refresh;
    expect((yield* sources.current)[0]).toMatchObject({
      accounts: [],
      error: "Could not read the HTTP quota source.",
    });
  }).pipe(
    Effect.provide(
      layerUsageTestEnv(
        {
          usageLimitSources: {
            [UsageLimitSourceId.make("quota")]: {
              kind: "http",
              url: "https://quota.test/v1",
              managementKey: "test-token",
              enabled: true,
            },
          },
        },
        client,
      ),
    ),
  );
});

const countHttpQuotaReadsAfterProfileSwitch = (
  from: "performance" | "battery-saver",
  to: "performance" | "battery-saver",
) => {
  let requests = 0;
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      requests += 1;
      return HttpClientResponse.fromWeb(
        request,
        Response.json({
          version: 1,
          accounts: [
            {
              id: "account",
              label: "External plan",
              windows: [{ id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 }],
            },
          ],
        }),
      );
    }),
  );
  return Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
    yield* backgroundPolicy.reportClientActivity(
      AuthSessionId.make("session-1"),
      RpcClientId.make(1),
      {
        clientId: "test-client",
        clientKind: "web",
        visible: true,
        focused: true,
        recentlyInteracted: true,
        scopes: [{ type: "provider-status" }],
        ttlMs: 120_000,
        observedAt: yield* DateTime.now,
      },
    );
    const updates = yield* Queue.unbounded<ServerSettingsValue>();
    const seen = yield* Queue.unbounded<void>();
    const select = (profile: "performance" | "battery-saver") =>
      settings.updateSettings({ backgroundActivity: { profile, schemaVersion: 1, overrides: {} } });
    yield* select(from);
    const sources = yield* UsageLimitSources.make.pipe(
      Effect.provideService(
        ServerSettings.ServerSettingsService,
        ServerSettings.ServerSettingsService.of({
          ...settings,
          subscribeChanges: Effect.succeed(
            Stream.fromQueue(updates).pipe(Stream.tap(() => Queue.offer(seen, undefined))),
          ),
        }),
      ),
    );
    yield* sources.streamChanges.pipe(
      Stream.filter((rows) => rows.length > 0),
      Stream.runHead,
    );
    yield* TestClock.adjust("10 seconds");
    yield* Queue.offer(updates, yield* select(to));
    yield* Queue.take(seen);
    yield* TestClock.adjust("65 seconds");
    return requests;
  }).pipe(
    Effect.provide(
      layerUsageTestEnv(
        {
          usageLimitSources: {
            [UsageLimitSourceId.make("quota")]: {
              kind: "http",
              url: "https://quota.test/v1",
              managementKey: "test-token",
              enabled: true,
            },
          },
        },
        client,
      ),
    ),
  );
};

it.effect.each([
  {
    name: "moves to the shorter interval when the profile speeds up",
    // Battery Saver (15 min) to Performance (1 min) at 10s: the next read lands by 75s.
    from: "battery-saver" as const,
    to: "performance" as const,
    expected: 2,
  },
  {
    name: "drops the old shorter timer when the profile slows down",
    // Performance to Battery Saver at 10s: the old one-minute timer must not read at 60s.
    from: "performance" as const,
    to: "battery-saver" as const,
    expected: 1,
  },
])("an HTTP quota refresh $name", ({ from, to, expected }) =>
  Effect.gen(function* () {
    expect(yield* countHttpQuotaReadsAfterProfileSwitch(from, to)).toBe(expected);
  }),
);

it.effect("reads a management key from its secret provider", () => {
  const authorizations: Array<string | undefined> = [];
  const keySource = (reference: string) => ({
    provider: SecretProviderId.make("homelab"),
    reference,
  });
  return Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    const snapshots = yield* sources.streamChanges.pipe(
      Stream.filter((next) => next.length > 0),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    );
    expect(snapshots.map(({ id, error }) => ({ id, error }))).toEqual([
      { id: "resolved-hub", error: undefined },
      {
        id: "unresolved-hub",
        error: "Could not read the management key from its secret provider.",
      },
    ]);
    expect(authorizations).toEqual(["Bearer resolved-key"]);
  }).pipe(
    Effect.provide(
      layerUsageTestEnv(
        {
          usageLimitSources: {
            [UsageLimitSourceId.make("resolved-hub")]: {
              kind: "cliproxy",
              url: "https://resolved.test",
              managementKey: keySource("cliproxy#key"),
              enabled: true,
            },
            [UsageLimitSourceId.make("unresolved-hub")]: {
              kind: "cliproxy",
              url: "https://unresolved.test",
              managementKey: keySource("missing#key"),
              enabled: true,
            },
          },
        },
        HttpClient.make((request) =>
          Effect.sync(() => {
            authorizations.push(request.headers.authorization);
            return HttpClientResponse.fromWeb(request, Response.json({ files: [] }));
          }),
        ),
        Layer.succeed(
          SecretResolver.SecretResolver,
          SecretResolver.SecretResolver.of({
            label: (provider) => Effect.succeed(provider),
            read: (references) =>
              Effect.succeed(
                references.map((reference) =>
                  reference.reference === "cliproxy#key" ? "resolved-key" : undefined,
                ),
              ),
            invalidate: () => Effect.void,
          }),
        ),
      ),
    ),
  );
});

const NOW = Date.parse("2026-11-13T12:00:00.000Z");
const at = (hours: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW + hours * 3_600_000));
const spent = (id: string, hours: number): ServerProviderUsageWindow => ({
  id,
  kind: "weekly",
  label: id,
  usedPercent: 100,
  resetsAt: at(hours),
});
const hub = (
  accounts: ReadonlyArray<{
    driver?: string;
    models?: ReadonlyArray<string>;
    windows?: ReadonlyArray<ServerProviderUsageWindow>;
    unavailable?: true;
  }>,
): UsageLimitSourceSnapshot => ({
  id: UsageLimitSourceId.make("hub"),
  kind: "cliproxy",
  label: "hub",
  checkedAt: at(0),
  accounts: accounts.map((account, index) => ({
    id: `account-${index}`,
    driver: ProviderDriverKind.make(account.driver ?? "claudeAgent"),
    ...(account.models ? { models: account.models } : {}),
    usageLimits: {
      checkedAt: at(0),
      windows: account.windows ?? [],
      ...(account.unavailable ? { unavailable: { reason: "probeFailed" as const } } : {}),
    },
  })),
});

it.each([
  {
    name: "earliest refill when every account is spent, each at its latest spent window",
    accounts: [
      { windows: [spent("five_hour", 1), spent("seven_day", 3)] },
      { windows: [spent("five_hour", 2)] },
      { driver: "codex", windows: [] },
    ],
    model: "claude-haiku-5-5",
    expected: at(2),
  },
  {
    name: "unknown while an account still has room",
    accounts: [{ windows: [spent("five_hour", 1)] }, { windows: [] }],
    model: "claude-haiku-5-5",
    expected: null,
  },
  {
    name: "unknown while an account could not be read",
    accounts: [{ windows: [spent("five_hour", 1)] }, { unavailable: true as const }],
    model: "claude-haiku-5-5",
    expected: null,
  },
  {
    name: "unknown when a spent window has no reset",
    accounts: [{ windows: [{ ...spent("five_hour", 1), resetsAt: undefined }] }],
    model: "claude-haiku-5-5",
    expected: null,
  },
  {
    name: "a model-scoped weekly window does not block another model",
    accounts: [{ windows: [spent("seven_day_fable", 5)] }],
    model: "claude-haiku-5-5",
    expected: null,
  },
  {
    name: "a model-scoped weekly window blocks its own model",
    accounts: [{ windows: [spent("seven_day_fable", 5)] }],
    model: "claude-fable-5-2",
    expected: at(5),
  },
  // regression: #30778 only the accounts the hub routes the model to can refill it
  {
    name: "an account of another driver the hub routes the model to counts",
    accounts: [
      { driver: "codex", models: ["gpt-5.6-sol"], windows: [spent("five_hour", 3)] },
      { models: ["claude-sonnet-4-6"], windows: [] },
    ],
    model: "gpt-5.6-sol",
    expected: at(3),
  },
])("hub pool reset: $name", ({ accounts, model, expected }) => {
  expect(
    UsageLimitSources.hubPoolResetAt(
      [hub(accounts)],
      ProviderDriverKind.make("claudeAgent"),
      model,
      NOW,
    ),
  ).toBe(expected);
});

it.effect("the reset fallback refreshes its hub, and a stalled hub cannot hold the failure", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const roomLeft = { ...hub([{ windows: [spent("five_hour", 2)] }]), origin: "http://hub.test" };
    const cached = {
      ...roomLeft,
      accounts: roomLeft.accounts.map((account) => ({
        ...account,
        usageLimits: {
          ...account.usageLimits,
          windows: account.usageLimits.windows.map((window) => ({ ...window, usedPercent: 99 })),
        },
      })),
    };
    let current: ReadonlyArray<UsageLimitSourceSnapshot> = [cached];
    let refresh: Effect.Effect<void> = Effect.sync(() => {
      current = [roomLeft];
    });
    const lookup = UsageLimitSources.UsageLimitResetFallback.pipe(
      Effect.flatMap((fallback) =>
        fallback.resetAt(ProviderDriverKind.make("claudeAgent"), "http://hub.test", null),
      ),
      Effect.provide(
        UsageLimitSources.layerResetFallback.pipe(
          Layer.provide(
            Layer.succeed(
              UsageLimitSources.UsageLimitSources,
              UsageLimitSources.UsageLimitSources.of({
                current: Effect.sync(() => current),
                refresh: Effect.suspend(() => refresh),
                streamChanges: Stream.empty,
                consumeResetCredit: () => Effect.die("unused"),
              }),
            ),
          ),
        ),
      ),
    );
    // The last poll saw room; the account was spent after it.
    expect(yield* lookup).toBe(at(2));
    current = [cached];
    refresh = Effect.never;
    const stalled = yield* Effect.forkChild(lookup);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(stalled)).toBeNull();
  }),
);

it("projects standalone HTTP quota sources to opencode cliproxy pool accounts for mobile clients", () => {
  const dailyWindow: ServerProviderUsageWindow = {
    id: "daily",
    kind: "other",
    label: "今日 $12/$200",
    usedPercent: 6,
    resetsAt: at(4),
  };
  const weeklyWindow: ServerProviderUsageWindow = {
    id: "weekly",
    kind: "weekly",
    label: "本周 $45/$1000",
    usedPercent: 5,
  };
  const standaloneHttp: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("http-custom-router"),
    kind: "http",
    label: "Custom Router",
    checkedAt: at(0),
    accounts: [],
    quotaAccounts: [
      {
        id: "custom-router",
        label: "Custom Router",
        windows: [dailyWindow, weeklyWindow],
      },
      {
        id: "bound-account",
        label: "Bound Codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        windows: [dailyWindow],
      },
      {
        id: "empty-account",
        label: "Empty",
        windows: [],
      },
    ],
  };
  const duplicateLabelHttp: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("http-dup"),
    kind: "http",
    label: "Team Quotas",
    checkedAt: at(0),
    accounts: [],
    quotaAccounts: [
      { id: "acct-a", label: "Shared", windows: [dailyWindow] },
      { id: "acct-b", label: "Shared", windows: [weeklyWindow] },
    ],
  };
  const boundOnlyHttp: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("http-bound-only"),
    kind: "http",
    label: "Bound Only",
    checkedAt: at(0),
    accounts: [],
    quotaAccounts: [
      {
        id: "bound",
        label: "Bound",
        providerInstanceId: ProviderInstanceId.make("codex"),
        windows: [dailyWindow],
      },
    ],
  };
  const existingHub = hub([{ driver: "codex", windows: [weeklyWindow] }]);

  const projected = UsageLimitSources.projectUsageLimitSourcesForMobile([
    standaloneHttp,
    duplicateLabelHttp,
    boundOnlyHttp,
    existingHub,
  ]);

  expect(() =>
    encodeConfigEvent({
      version: 1,
      type: "usageLimitSourcesUpdated",
      payload: { sources: projected },
    }),
  ).not.toThrow();

  expect(projected[0]).toEqual({
    id: UsageLimitSourceId.make("http-custom-router"),
    kind: "cliproxy",
    label: "Custom Router",
    checkedAt: at(0),
    accounts: [
      {
        id: "Custom Router",
        driver: ProviderDriverKind.make("opencode"),
        usageLimits: {
          checkedAt: at(0),
          windows: [dailyWindow, weeklyWindow],
        },
      },
    ],
  });
  expect("quotaAccounts" in projected[0]!).toBe(false);
  expect(projected[1]?.accounts.map((account) => account.id)).toEqual([
    "Shared (acct-a)",
    "Shared (acct-b)",
  ]);
  expect(projected[2]).toBe(boundOnlyHttp);
  expect(projected[3]).toBe(existingHub);

  // Confirm projected snapshots feed mobile's pooled UI without duplicate plain-text HTTP cards.
  const presentations = new Map([
    [
      EnvironmentId.make("env-1"),
      {
        entry: { target: { label: "Desk" } },
        serverConfig: { providers: [], usageLimitSources: [projected[0]!] },
      },
    ],
  ]);
  expect(collectHttpQuotaSources(presentations)).toEqual([]);
  const accounts = collectLimitAccounts(presentations);
  expect(
    accounts.map((account) => [account.driver, account.displayName, account.sourceLabel]),
  ).toEqual([["opencode", "Custom Router", "Custom Router"]]);
  const pools = collectLimitPools(accounts, NOW);
  expect(pools).toHaveLength(1);
  expect(pools[0]?.driver).toBe("opencode");
  expect(
    pools[0]?.windows.map((window) => [window.id, window.label, window.remainingPercent]),
  ).toEqual([
    ["weekly", "本周 $45/$1000", 95],
    ["daily", "今日 $12/$200", 94],
  ]);
});

it.effect(
  "keeps checkedAt fresh for pooled multi-environment limits on unchanged polls while ignoring unrelated settings edits",
  () => {
    let usedPercent = 35;
    let pollCount = 0;
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (new URL(request.url).pathname.endsWith("/auth-files")) {
          pollCount += 1;
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              files: [
                {
                  id: "first.json",
                  auth_index: "a",
                  provider: "codex",
                  email: "first@example.com",
                  id_token: { chatgpt_account_id: "account-a" },
                },
              ],
            }),
          );
        }
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            status_code: 200,
            body: JSON.stringify({
              plan_type: "pro",
              rate_limit: {
                secondary_window: {
                  used_percent: usedPercent,
                  reset_at: 4070908800,
                  limit_window_seconds: 604800,
                },
              },
            }),
          }),
        );
      }),
    );
    const usageLimitSources = {
      [UsageLimitSourceId.make("hub")]: {
        kind: "cliproxy" as const,
        url: "http://hub.test:8317",
        managementKey: "management-secret",
        enabled: true,
      },
    };
    const otherEnvironmentProvider = (checkedAt: string): ServerProvider => ({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", email: "first@example.com", label: "Pro" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 60 }],
      },
    });
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const hubSettings = yield* settings.getSettings;
        const settingsChanges = yield* Queue.unbounded<ServerSettingsValue>();
        const settingsPulled = yield* Queue.unbounded<void>();
        const sources = yield* UsageLimitSources.make.pipe(
          Effect.provideService(
            ServerSettings.ServerSettingsService,
            ServerSettings.ServerSettingsService.of({
              ...settings,
              subscribeChanges: Effect.succeed(
                Stream.fromQueue(settingsChanges).pipe(
                  Stream.tap(() => Queue.offer(settingsPulled, undefined)),
                ),
              ),
            }),
          ),
        );

        const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
        yield* sources.streamChanges.pipe(
          Stream.filter((snapshot) => snapshot.length > 0),
          Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
          Effect.forkScoped,
        );
        // Wait for the startup refresh to settle before exercising subsequent refreshes and settings edits.
        const initial = yield* Queue.take(emissions);
        expect(initial[0]?.accounts[0]?.usageLimits.windows[0]?.usedPercent).toBe(35);
        const initialCheckedAt = initial[0]!.checkedAt;
        const peerCheckedAt = DateTime.formatIso(DateTime.makeUnsafe(NOW + 60_000));
        const expectedRefreshedAt = DateTime.formatIso(DateTime.makeUnsafe(NOW + 120_000));

        const hubEnv = EnvironmentId.make("env-hub");
        const peerEnv = EnvironmentId.make("env-peer");
        const pooledFor = (hubSources: ReadonlyArray<UsageLimitSourceSnapshot>) =>
          collectLimitAccounts(
            new Map([
              [
                hubEnv,
                {
                  entry: { target: { label: "Hub" } },
                  serverConfig: { providers: [], usageLimitSources: hubSources },
                },
              ],
              [
                peerEnv,
                {
                  entry: { target: { label: "Peer" } },
                  serverConfig: { providers: [otherEnvironmentProvider(peerCheckedAt)] },
                },
              ],
            ]),
          );

        // Before the hub re-polls, the peer's newer reading wins.
        expect(pooledFor(initial)[0]?.limits.windows[0]?.usedPercent).toBe(60);

        // A successful hub poll with unchanged quota advances checkedAt so the hub wins again.
        yield* TestClock.adjust("2 minutes");
        yield* sources.refresh;
        const refreshed = yield* Queue.take(emissions);
        const refreshedCheckedAt = refreshed[0]!.checkedAt;
        expect(refreshedCheckedAt).toBe(expectedRefreshedAt);
        expect(refreshedCheckedAt > initialCheckedAt).toBe(true);
        expect((yield* sources.current)[0]?.checkedAt).toBe(refreshedCheckedAt);

        // Applying only the compact check-stamp delta keeps the pooled hub reading freshest.
        const stamps = usageLimitSourceCheckStamps(initial, refreshed);
        const clientSources = applyUsageLimitSourceCheckStamps(initial, stamps);
        expect(pooledFor(clientSources)[0]?.limits.checkedAt).toBe(expectedRefreshedAt);
        expect(pooledFor(clientSources)[0]?.limits.windows[0]?.usedPercent).toBe(35);

        // Unrelated settings edits with structurally identical usageLimitSources do not trigger a poll.
        const pollsBeforeSettingsEdit = pollCount;
        const toggled = yield* settings.updateSettings({
          defaultAutoPull: !hubSettings.defaultAutoPull,
        });
        yield* Queue.offer(settingsChanges, {
          ...toggled,
          usageLimitSources: structuredClone(toggled.usageLimitSources),
        });
        yield* Queue.take(settingsPulled);
        const restored = yield* settings.updateSettings({
          defaultAutoPull: hubSettings.defaultAutoPull,
        });
        yield* Queue.offer(settingsChanges, {
          ...restored,
          usageLimitSources: structuredClone(restored.usageLimitSources),
        });
        yield* Queue.take(settingsPulled);
        yield* Effect.yieldNow;
        expect(pollCount).toBe(pollsBeforeSettingsEdit);

        // A real quota change publishes immediately as the very next stream item.
        usedPercent = 52;
        yield* TestClock.adjust("1 minute");
        yield* sources.refresh;
        const updated = yield* Queue.take(emissions);
        expect(updated[0]?.accounts[0]?.usageLimits.windows[0]?.usedPercent).toBe(52);
      }).pipe(Effect.provide(layerUsageTestEnv({ usageLimitSources }, client)));
    });
  },
);

it.effect(
  "subscribes to settings changes before the initial getSettings read so edits in flight are not missed",
  () => {
    const addedSettings: ServerSettingsValue = {
      ...DEFAULT_SERVER_SETTINGS,
      usageLimitSources: {
        [UsageLimitSourceId.make("late-hub")]: {
          kind: "cliproxy",
          url: "http://late-hub.test:8317",
          managementKey: "management-secret",
          enabled: true,
        },
      },
    };
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (new URL(request.url).pathname.endsWith("/auth-files")) {
          return HttpClientResponse.fromWeb(request, Response.json({ files: [] }));
        }
        return HttpClientResponse.fromWeb(request, Response.json({ status_code: 200, body: "{}" }));
      }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const changesPubSub = yield* PubSub.unbounded<ServerSettingsValue>();
        const releaseInitialReads = yield* Deferred.make<void>();
        const allInitialReadsStarted = yield* Deferred.make<void>();
        let initialPhase = true;
        let waitingInitialReads = 0;
        let currentSettings: ServerSettingsValue = DEFAULT_SERVER_SETTINGS;

        const sources = yield* UsageLimitSources.make.pipe(
          Effect.provideService(
            ServerSettings.ServerSettingsService,
            ServerSettings.ServerSettingsService.of({
              ...settings,
              getSettings: Effect.suspend(() => {
                // Hold startup getSettings reads (watcher, interval, initial refresh) while an edit lands.
                if (initialPhase) {
                  waitingInitialReads += 1;
                  const notify =
                    waitingInitialReads === 3
                      ? Deferred.succeed(allInitialReadsStarted, undefined)
                      : Effect.void;
                  return notify.pipe(
                    Effect.andThen(Deferred.await(releaseInitialReads)),
                    Effect.as(DEFAULT_SERVER_SETTINGS),
                  );
                }
                return Effect.sync(() => currentSettings);
              }),
              subscribeChanges: PubSub.subscribe(changesPubSub).pipe(
                Effect.map((subscription) => Stream.fromSubscription(subscription)),
              ),
            }),
          ),
        );
        const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
        yield* sources.streamChanges.pipe(
          Stream.filter((snapshot) => snapshot.length > 0),
          Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
          Effect.forkScoped,
        );

        yield* Deferred.await(allInitialReadsStarted);
        // Publish the new source while the watcher's initial getSettings is still in flight.
        initialPhase = false;
        currentSettings = addedSettings;
        yield* PubSub.publish(changesPubSub, addedSettings);
        yield* Deferred.succeed(releaseInitialReads, undefined);

        const snapshots = yield* Queue.take(emissions);
        expect(snapshots.map((source) => source.id)).toEqual(["late-hub"]);
      }).pipe(Effect.provide(layerUsageTestEnv({}, client)));
    });
  },
);

it.effect(
  "re-polls secret-backed usage limit sources when secretProviders changes without polling on unrelated settings",
  () => {
    let secretReady = false;
    let pollCount = 0;
    const providerId = SecretProviderId.make("homelab");
    const usageLimitSources = {
      [UsageLimitSourceId.make("hub")]: {
        kind: "cliproxy" as const,
        url: "http://hub.test:8317",
        managementKey: { provider: providerId, reference: "hub-key" },
        enabled: true,
      },
    };
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (new URL(request.url).pathname.endsWith("/auth-files")) {
          pollCount += 1;
          return HttpClientResponse.fromWeb(request, Response.json({ files: [] }));
        }
        return HttpClientResponse.fromWeb(request, Response.json({ status_code: 200, body: "{}" }));
      }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const settingsChanges = yield* Queue.unbounded<ServerSettingsValue>();
        const settingsPulled = yield* Queue.unbounded<void>();
        const sources = yield* UsageLimitSources.make.pipe(
          Effect.provideService(
            ServerSettings.ServerSettingsService,
            ServerSettings.ServerSettingsService.of({
              ...settings,
              subscribeChanges: Effect.succeed(
                Stream.fromQueue(settingsChanges).pipe(
                  Stream.tap(() => Queue.offer(settingsPulled, undefined)),
                ),
              ),
            }),
          ),
        );

        const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
        yield* sources.streamChanges.pipe(
          Stream.filter((snapshot) => snapshot.length > 0),
          Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
          Effect.forkScoped,
        );
        const initial = yield* Queue.take(emissions);
        expect(initial[0]?.error).toBe(
          "Could not read the management key from its secret provider.",
        );
        expect(pollCount).toBe(0);

        const currentSettings = yield* settings.getSettings;
        const unrelated = yield* settings.updateSettings({
          defaultAutoPull: !currentSettings.defaultAutoPull,
        });
        yield* Queue.offer(settingsChanges, {
          ...unrelated,
          usageLimitSources: structuredClone(unrelated.usageLimitSources),
          secretProviders: structuredClone(unrelated.secretProviders),
        });
        yield* Queue.take(settingsPulled);
        yield* Effect.yieldNow;
        expect(pollCount).toBe(0);

        secretReady = true;
        const withProvider = yield* settings.updateSettings({
          secretProviders: {
            [providerId]: {
              kind: SecretProviderKind.make("vault"),
              label: "Homelab",
              config: { url: "https://vault.test" },
            },
          },
        });
        yield* Queue.offer(settingsChanges, withProvider);
        yield* Queue.take(settingsPulled);
        const recovered = yield* Queue.take(emissions);
        expect(recovered[0]?.error).toBeUndefined();
        expect(pollCount).toBe(1);
      }).pipe(
        Effect.provide(
          layerUsageTestEnv(
            { usageLimitSources },
            client,
            Layer.succeed(
              SecretResolver.SecretResolver,
              SecretResolver.SecretResolver.of({
                label: (provider) => Effect.succeed(provider),
                read: (references) =>
                  Effect.succeed(
                    references.map(() => (secretReady ? "resolved-secret" : undefined)),
                  ),
                invalidate: () => Effect.void,
              }),
            ),
          ),
        ),
      );
    });
  },
);

it.effect(
  "retains last good HTTP quotaAccounts across failed or empty polls, updates on recovery, and never resurrects after URL change or deletion",
  () => {
    const routerSourceId = UsageLimitSourceId.make("router-local");
    const makeWindow = (usedPercent: number) => ({
      id: "daily",
      kind: "session" as const,
      label: `Daily ${usedPercent}%`,
      usedPercent,
    });
    const makeAccounts = (usedPercent: number) => [
      { id: "router-personal", label: "API Router", windows: [makeWindow(usedPercent)] },
    ];
    let mode: "ok-25" | "error" | "empty" | "ok-60" = "ok-25";
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        if (url.pathname === "/quota-v2" || mode === "error") {
          return HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ error: "router_budget_unavailable" }), { status: 502 }),
          );
        }
        if (mode === "empty") {
          return HttpClientResponse.fromWeb(request, Response.json({ version: 1, accounts: [] }));
        }
        const usedPercent = mode === "ok-60" ? 60 : 25;
        return HttpClientResponse.fromWeb(
          request,
          Response.json({ version: 1, accounts: makeAccounts(usedPercent) }),
        );
      }),
    );
    const makeSettings = (url?: string): ServerSettingsValue => ({
      ...DEFAULT_SERVER_SETTINGS,
      usageLimitSources: url
        ? {
            [routerSourceId]: {
              kind: "http",
              url,
              label: "API Router",
              managementKey: "",
              enabled: true,
            },
          }
        : {},
    });
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      let currentSettings = makeSettings("http://127.0.0.1:18473/quota");
      const settingsChanges = yield* Queue.unbounded<ServerSettingsValue>();
      const settingsPulled = yield* Queue.unbounded<void>();
      const settingsLayer = Layer.effect(
        ServerSettings.ServerSettingsService,
        Effect.map(ServerSettings.ServerSettingsService, (settings) => ({
          ...settings,
          getSettings: Effect.sync(() => currentSettings),
          subscribeChanges: Effect.succeed(
            Stream.fromQueue(settingsChanges).pipe(
              Stream.tap(() => Queue.offer(settingsPulled, undefined)),
            ),
          ),
        })),
      ).pipe(Layer.provide(ServerSettings.layerTest()));
      const sources = yield* UsageLimitSources.make.pipe(Effect.provide(settingsLayer));
      yield* sources.refresh;

      const [initial] = yield* sources.current;
      expect(initial).toMatchObject({
        id: routerSourceId,
        kind: "http",
        endpoint: "http://127.0.0.1:18473/quota",
        quotaAccounts: makeAccounts(25),
      });
      expect(initial?.error).toBeUndefined();
      const initialCheckedAt = initial!.checkedAt;

      // Failed poll retains previous quotaAccounts and checkedAt for the same endpoint.
      mode = "error";
      yield* TestClock.adjust("1 minute");
      yield* sources.refresh;
      const [afterError] = yield* sources.current;
      expect(afterError).toMatchObject({
        id: routerSourceId,
        kind: "http",
        endpoint: "http://127.0.0.1:18473/quota",
        checkedAt: initialCheckedAt,
        quotaAccounts: makeAccounts(25),
        error: "Could not read the HTTP quota source.",
      });

      // Empty response also retains previous quotaAccounts without clearing the card.
      mode = "empty";
      yield* TestClock.adjust("1 minute");
      yield* sources.refresh;
      const [afterEmpty] = yield* sources.current;
      expect(afterEmpty).toMatchObject({
        id: routerSourceId,
        checkedAt: initialCheckedAt,
        quotaAccounts: makeAccounts(25),
      });
      expect(afterEmpty?.error).toBeUndefined();

      // Recovery overwrites quotaAccounts, clears error, and advances checkedAt.
      mode = "ok-60";
      yield* TestClock.adjust("1 minute");
      yield* sources.refresh;
      const [recovered] = yield* sources.current;
      expect(recovered).toMatchObject({
        id: routerSourceId,
        quotaAccounts: makeAccounts(60),
      });
      expect(recovered?.error).toBeUndefined();
      expect(recovered!.checkedAt > initialCheckedAt).toBe(true);

      // Changing the source URL to a failing endpoint must not resurrect old quotaAccounts.
      currentSettings = makeSettings("http://127.0.0.1:18473/quota-v2");
      yield* Queue.offer(settingsChanges, currentSettings);
      yield* Queue.take(settingsPulled);
      yield* sources.refresh;
      const [afterUrlChange] = yield* sources.current;
      expect(afterUrlChange).toMatchObject({
        id: routerSourceId,
        endpoint: "http://127.0.0.1:18473/quota-v2",
        error: "Could not read the HTTP quota source.",
      });
      expect(afterUrlChange?.quotaAccounts).toBeUndefined();

      // Removing the source clears it completely without resurrecting previous snapshots.
      currentSettings = makeSettings(undefined);
      yield* Queue.offer(settingsChanges, currentSettings);
      yield* Queue.take(settingsPulled);
      yield* sources.refresh;
      expect(yield* sources.current).toEqual([]);

      // Re-adding and populating a fresh reading, then deleting and re-adding the exact same ID/URL
      // while failing must never resurrect the pre-deletion quotaAccounts.
      mode = "ok-25";
      currentSettings = makeSettings("http://127.0.0.1:18473/quota");
      yield* Queue.offer(settingsChanges, currentSettings);
      yield* Queue.take(settingsPulled);
      yield* sources.refresh;
      expect((yield* sources.current)[0]?.quotaAccounts).toEqual(makeAccounts(25));

      currentSettings = makeSettings(undefined);
      yield* Queue.offer(settingsChanges, currentSettings);
      yield* Queue.take(settingsPulled);

      mode = "error";
      currentSettings = makeSettings("http://127.0.0.1:18473/quota");
      yield* Queue.offer(settingsChanges, currentSettings);
      yield* Queue.take(settingsPulled);
      yield* sources.refresh;
      const [afterDeleteReadd] = yield* sources.current;
      expect(afterDeleteReadd).toMatchObject({
        id: routerSourceId,
        endpoint: "http://127.0.0.1:18473/quota",
        error: "Could not read the HTTP quota source.",
      });
      expect(afterDeleteReadd?.quotaAccounts).toBeUndefined();
    }).pipe(
      Effect.provide([
        backgroundPolicyTestLayer({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: (references) => Effect.succeed(references.map(() => undefined)),
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, client),
        NodeCrypto.layer,
      ]),
    );
  },
);

it.effect(
  "preserves upstream X-Quota-Fetched-At and surfaces X-Quota-Refresh-Error without dropping quotaAccounts",
  () => {
    const routerSourceId = UsageLimitSourceId.make("router-headers");
    const accounts = [
      {
        id: "router-personal",
        label: "API Router",
        windows: [{ id: "daily", kind: "session" as const, label: "Daily 20%", usedPercent: 20 }],
      },
    ];
    const fetchedAt = "2026-11-13T11:30:00.000Z";
    let refreshError = true;
    const client = HttpClient.make((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ version: 1, accounts }), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "X-Quota-Fetched-At": fetchedAt,
              ...(refreshError ? { "X-Quota-Refresh-Error": "1" } : {}),
            },
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const sources = yield* UsageLimitSources.make;
      yield* sources.refresh;

      const [staleWithError] = yield* sources.current;
      expect(staleWithError).toMatchObject({
        id: routerSourceId,
        checkedAt: fetchedAt,
        quotaAccounts: accounts,
        error: "HTTP quota source refresh failed; showing cached data.",
      });

      refreshError = false;
      yield* TestClock.adjust("2 minutes");
      yield* sources.refresh;
      const [healthy] = yield* sources.current;
      expect(healthy).toMatchObject({
        id: routerSourceId,
        checkedAt: fetchedAt,
        quotaAccounts: accounts,
      });
      expect(healthy?.error).toBeUndefined();
    }).pipe(
      Effect.provide([
        ServerSettings.layerTest({
          usageLimitSources: {
            [routerSourceId]: {
              kind: "http",
              url: "http://127.0.0.1:18473/quota",
              managementKey: "",
              enabled: true,
            },
          },
        }),
        backgroundPolicyTestLayer({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: (references) => Effect.succeed(references.map(() => undefined)),
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, client),
        NodeCrypto.layer,
      ]),
    );
  },
);

it.effect(
  "does not emit an uninitialized empty array on streamChanges before the initial startup refresh completes",
  () => {
    const routerSourceId = UsageLimitSourceId.make("router-cold-stream");
    const accounts = [
      {
        id: "router-personal",
        label: "API Router",
        windows: [{ id: "daily", kind: "session" as const, label: "Daily 15%", usedPercent: 15 }],
      },
    ];
    return Effect.gen(function* () {
      const releaseStartupRead = yield* Deferred.make<void>();
      const startupReadStarted = yield* Deferred.make<void>();
      const client = HttpClient.make((request) =>
        Deferred.succeed(startupReadStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseStartupRead)),
          Effect.as(HttpClientResponse.fromWeb(request, Response.json({ version: 1, accounts }))),
        ),
      );
      const sources = yield* UsageLimitSources.make.pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );
      yield* Deferred.await(startupReadStarted);

      const received: Array<ReadonlyArray<UsageLimitSourceSnapshot>> = [];
      const firstEmission = yield* Deferred.make<ReadonlyArray<UsageLimitSourceSnapshot>>();
      yield* sources.streamChanges.pipe(
        Stream.runForEach((snapshot) =>
          Effect.sync(() => {
            received.push(snapshot);
          }).pipe(Effect.andThen(Deferred.succeed(firstEmission, snapshot))),
        ),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      expect(received).toEqual([]);

      yield* Deferred.succeed(releaseStartupRead, undefined);
      const settled = yield* Deferred.await(firstEmission);
      expect(settled).toHaveLength(1);
      expect(settled[0]?.quotaAccounts).toEqual(accounts);
    }).pipe(
      Effect.provide([
        ServerSettings.layerTest({
          usageLimitSources: {
            [routerSourceId]: {
              kind: "http",
              url: "http://127.0.0.1:18473/quota",
              managementKey: "",
              enabled: true,
            },
          },
        }),
        backgroundPolicyTestLayer({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: (references) => Effect.succeed(references.map(() => undefined)),
          invalidate: () => Effect.void,
        }),
        NodeCrypto.layer,
      ]),
    );
  },
);

it.effect(
  "retries only failed startup sources once and skips retry when an overlapping manual refresh already recovered them",
  () => {
    const failingId = UsageLimitSourceId.make("router-flaky");
    const healthyId = UsageLimitSourceId.make("router-healthy");
    const accounts = [
      {
        id: "router-personal",
        label: "API Router",
        windows: [{ id: "daily", kind: "session" as const, label: "Daily 10%", usedPercent: 10 }],
      },
    ];
    let flakyCount = 0;
    let healthyCount = 0;
    let flakyShouldFail = true;
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        if (url.pathname === "/healthy") {
          healthyCount += 1;
          return HttpClientResponse.fromWeb(request, Response.json({ version: 1, accounts }));
        }
        flakyCount += 1;
        if (flakyShouldFail) {
          return HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ error: "warming_up" }), { status: 502 }),
          );
        }
        return HttpClientResponse.fromWeb(request, Response.json({ version: 1, accounts }));
      }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const sources = yield* UsageLimitSources.make;
      const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
      yield* sources.streamChanges.pipe(
        Stream.filter((snapshot) => snapshot.length > 0),
        Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
        Effect.forkScoped,
      );

      const initial = yield* Queue.take(emissions);
      expect(initial.find((s) => s.id === failingId)?.error).toBe(
        "Could not read the HTTP quota source.",
      );
      expect(initial.find((s) => s.id === healthyId)?.quotaAccounts).toEqual(accounts);
      expect(flakyCount).toBe(1);
      expect(healthyCount).toBe(1);

      // Startup retry only re-queries the failed source without touching the already-healthy source.
      flakyShouldFail = false;
      yield* TestClock.adjust("4 seconds");
      const retried = yield* Queue.take(emissions);
      expect(retried.find((s) => s.id === failingId)?.error).toBeUndefined();
      expect(retried.find((s) => s.id === failingId)?.quotaAccounts).toEqual(accounts);
      expect(flakyCount).toBe(2);
      expect(healthyCount).toBe(1);

      // No further startup retries occur after the single backoff retry.
      yield* TestClock.adjust("20 seconds");
      yield* Effect.yieldNow;
      expect(flakyCount).toBe(2);
      expect(healthyCount).toBe(1);
    }).pipe(
      Effect.provide([
        ServerSettings.layerTest({
          usageLimitSources: {
            [failingId]: {
              kind: "http",
              url: "http://127.0.0.1:18473/flaky",
              managementKey: "",
              enabled: true,
            },
            [healthyId]: {
              kind: "http",
              url: "http://127.0.0.1:18473/healthy",
              managementKey: "",
              enabled: true,
            },
          },
        }),
        backgroundPolicyTestLayer({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: (references) => Effect.succeed(references.map(() => undefined)),
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, client),
        NodeCrypto.layer,
      ]),
    );
  },
);

it.effect(
  "retries once after a short delay when the initial startup HTTP quota fetch fails",
  () => {
    const routerSourceId = UsageLimitSourceId.make("router-startup");
    const accounts = [
      {
        id: "router-personal",
        label: "API Router",
        windows: [{ id: "daily", kind: "session" as const, label: "Daily 10%", usedPercent: 10 }],
      },
    ];
    let requestCount = 0;
    let shouldFail = true;
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        requestCount += 1;
        if (shouldFail) {
          return HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ error: "warming_up" }), { status: 502 }),
          );
        }
        return HttpClientResponse.fromWeb(request, Response.json({ version: 1, accounts }));
      }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const sources = yield* UsageLimitSources.make;
      const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
      yield* sources.streamChanges.pipe(
        Stream.filter((snapshot) => snapshot.length > 0),
        Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
        Effect.forkScoped,
      );

      const initial = yield* Queue.take(emissions);
      expect(initial[0]?.error).toBe("Could not read the HTTP quota source.");
      expect(initial[0]?.quotaAccounts).toBeUndefined();
      expect(requestCount).toBe(1);

      shouldFail = false;
      yield* TestClock.adjust("4 seconds");
      const retried = yield* Queue.take(emissions);
      expect(retried[0]?.error).toBeUndefined();
      expect(retried[0]?.quotaAccounts).toEqual(accounts);
      expect(requestCount).toBe(2);

      // No further startup retries occur after the single backoff retry.
      yield* TestClock.adjust("20 seconds");
      yield* Effect.yieldNow;
      expect(requestCount).toBe(2);
    }).pipe(
      Effect.provide([
        ServerSettings.layerTest({
          usageLimitSources: {
            [routerSourceId]: {
              kind: "http",
              url: "http://127.0.0.1:18473/quota",
              managementKey: "",
              enabled: true,
            },
          },
        }),
        backgroundPolicyTestLayer({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: (references) => Effect.succeed(references.map(() => undefined)),
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, client),
        NodeCrypto.layer,
      ]),
    );
  },
);

it.effect(
  "skips the startup retry when an overlapping manual refresh already recovered the failed source",
  () => {
    const routerSourceId = UsageLimitSourceId.make("router-overlap");
    const accounts = [
      {
        id: "router-personal",
        label: "API Router",
        windows: [{ id: "daily", kind: "session" as const, label: "Daily 18%", usedPercent: 18 }],
      },
    ];
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const manualStarted = yield* Deferred.make<void>();
      const releaseManual = yield* Deferred.make<void>();
      let requestCount = 0;
      const client = HttpClient.make((request) =>
        Effect.suspend(() => {
          requestCount += 1;
          if (requestCount === 1) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(JSON.stringify({ error: "warming_up" }), { status: 502 }),
              ),
            );
          }
          if (requestCount === 2) {
            return Deferred.succeed(manualStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseManual)),
              Effect.as(
                HttpClientResponse.fromWeb(request, Response.json({ version: 1, accounts })),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, Response.json({ version: 1, accounts })),
          );
        }),
      );
      const sources = yield* UsageLimitSources.make.pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );
      const emissions = yield* Queue.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>();
      yield* sources.streamChanges.pipe(
        Stream.runForEach((snapshot) => Queue.offer(emissions, snapshot)),
        Effect.forkScoped,
      );

      // Initial startup fails at t=0.
      const initial = yield* Queue.take(emissions);
      expect(initial[0]?.error).toBe("Could not read the HTTP quota source.");
      expect(requestCount).toBe(1);

      // Manual refresh begins at t=3s and stays in flight across the t=4s startup retry boundary.
      yield* TestClock.adjust("3 seconds");
      const manualFiber = yield* Effect.forkChild(sources.refresh);
      yield* Deferred.await(manualStarted);
      expect(requestCount).toBe(2);

      // Startup retry wakes at t=4s, queues behind refreshLock while manual refresh completes.
      yield* TestClock.adjust("2 seconds");
      yield* Deferred.succeed(releaseManual, undefined);
      yield* Fiber.join(manualFiber);

      const recovered = yield* Queue.take(emissions);
      expect(recovered[0]?.error).toBeUndefined();
      expect(recovered[0]?.quotaAccounts).toEqual(accounts);

      // Startup retry re-checked stateRef under refreshLock and skipped a redundant 3rd request.
      yield* Effect.yieldNow;
      expect(requestCount).toBe(2);
    }).pipe(
      Effect.provide([
        ServerSettings.layerTest({
          usageLimitSources: {
            [routerSourceId]: {
              kind: "http",
              url: "http://127.0.0.1:18473/quota",
              managementKey: "",
              enabled: true,
            },
          },
        }),
        backgroundPolicyTestLayer({
          shouldRunScopeWork: () => Effect.succeed(false),
        }),
        Layer.succeed(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: (references) => Effect.succeed(references.map(() => undefined)),
          invalidate: () => Effect.void,
        }),
        NodeCrypto.layer,
      ]),
    );
  },
);
