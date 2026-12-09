import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  collectConfigurableStandaloneHttpQuotas,
  collectConfigurableUsageProviders,
  compactThreadDetailsWindowLabel,
  poolSources,
  resolveThreadDetailsUsageSections,
  standaloneHttpQuotaKey,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const antigravity = ProviderDriverKind.make("antigravity");
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const antigravityId = ProviderInstanceId.make("antigravity");
const claudeId = ProviderInstanceId.make("claudeAgent");
const codexId = ProviderInstanceId.make("codex");

function limitsAt(usedPercent: number, label = "Session"): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label,
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function providerInstance(
  driver: ProviderDriverKind,
  instanceId: ProviderInstanceId,
  usageLimits: ServerProviderUsageLimits,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
    ...overrides,
  };
}

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return providerInstance(claude, claudeId, usageLimits, {
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
  });
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function resolveSingle(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const [section] = resolveThreadDetailsUsageSections({
    activeProviderInstanceId: claudeId,
    pinnedProviderInstanceIds: [],
    model,
    providers: [claudeInstance(own)],
    sources,
    now,
  });
  const resolved = section?.kind === "provider" ? section.limits : null;
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsUsageSections", () => {
  it("keeps an instance's failed reading instead of a hub it is not sent to", () => {
    const failed: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      unavailable: { reason: "probeFailed" },
    };
    const direct = { ...claudeInstance(failed), auth: { status: "authenticated" as const } };
    const elsewhere = claudeInstance(unsupported);
    const readableHub = hub("Hub", [{ id: "a.json", limits: limitsAt(20) }]);
    const otherHub = hub("Other", [{ id: "a.json", limits: limitsAt(20) }], "http://hub");
    const directFirst = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: claudeId,
      pinnedProviderInstanceIds: [],
      model: null,
      providers: [direct],
      sources: [readableHub],
      now,
    })[0];
    expect(directFirst?.kind === "provider" ? directFirst.limits : null).toEqual({
      kind: "instance",
      limits: failed,
    });
    const elsewhereFirst = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: claudeId,
      pinnedProviderInstanceIds: [],
      model: null,
      providers: [elsewhere],
      sources: [otherHub],
      now,
    })[0];
    expect(elsewhereFirst?.kind === "provider" ? elsewhereFirst.limits : null).toEqual({
      kind: "instance",
      limits: unsupported,
    });
  });

  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(resolveSingle(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });

  it("keeps pinned providers in stable order and appends a non-pinned active provider", () => {
    const providers = [
      providerInstance(antigravity, antigravityId, limitsAt(23, "Claude & GPT (shared) · 5-hour")),
      providerInstance(codex, codexId, limitsAt(12)),
      providerInstance(claude, claudeId, limitsAt(40)),
    ];

    const onCodex = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: codexId,
      pinnedProviderInstanceIds: [antigravityId, codexId],
      model: "gpt-6.2-sol",
      providers,
      sources: [],
      now,
    });
    expect(
      onCodex.map((section) => [
        section.kind === "provider" ? section.providerInstanceId : section.key,
        section.label,
      ]),
    ).toEqual([
      [antigravityId, "Antigravity"],
      [codexId, "Codex"],
    ]);

    const onClaude = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: claudeId,
      pinnedProviderInstanceIds: [antigravityId, codexId],
      model: "claude-opus-5-5",
      providers,
      sources: [],
      now,
    });
    expect(
      onClaude.map((section) => [
        section.kind === "provider" ? section.providerInstanceId : section.key,
        section.label,
      ]),
    ).toEqual([
      [antigravityId, "Antigravity"],
      [codexId, "Codex"],
      [claudeId, "Claude"],
    ]);
  });

  it("skips disabled, unauthenticated, and unsupported non-active pinned providers while surfacing failed probes", () => {
    const probeFailed: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      unavailable: { reason: "probeFailed" },
    };
    const disabledAntigravity = providerInstance(antigravity, antigravityId, limitsAt(10), {
      enabled: false,
    });
    const unauthCodex = providerInstance(codex, codexId, probeFailed, {
      auth: { status: "unauthenticated" },
    });
    const unsupportedClaude = providerInstance(claude, claudeId, unsupported);
    const active = providerInstance(codex, ProviderInstanceId.make("codex-work"), limitsAt(20), {
      displayName: "Codex Work",
    });

    const sections = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: active.instanceId,
      pinnedProviderInstanceIds: [antigravityId, codexId, claudeId],
      model: null,
      providers: [disabledAntigravity, unauthCodex, unsupportedClaude, active],
      sources: [],
      now,
    });
    expect(
      sections.map((section) =>
        section.kind === "provider" ? section.providerInstanceId : section.key,
      ),
    ).toEqual([active.instanceId]);

    const failingCodex = providerInstance(codex, codexId, probeFailed);
    const withProbeFailure = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: active.instanceId,
      pinnedProviderInstanceIds: [codexId],
      model: null,
      providers: [failingCodex, active],
      sources: [],
      now,
    });
    expect(
      withProbeFailure.map((section) =>
        section.kind === "provider" ? section.providerInstanceId : section.key,
      ),
    ).toEqual([codexId, active.instanceId]);
  });

  it("keeps bound HTTP quotas on their provider and promotes unbound HTTP quotas to standalone sections", () => {
    const window = { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 } as const;
    const sourceId = UsageLimitSourceId.make("quota");
    const source: UsageLimitSourceSnapshot = {
      id: sourceId,
      kind: "http",
      label: "Quota server",
      checkedAt,
      accounts: [],
      quotaAccounts: [
        { id: "bound", label: "Work plan", providerInstanceId: claudeId, windows: [window] },
        { id: "unbound", label: "Custom Router", windows: [window] },
        { id: "empty", label: "Empty", windows: [] },
        {
          id: "other",
          label: "Other plan",
          providerInstanceId: ProviderInstanceId.make("other"),
          windows: [window],
        },
      ],
    };

    const sections = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: claudeId,
      pinnedProviderInstanceIds: [],
      model: null,
      providers: [],
      sources: [source],
      now,
    });
    expect(
      sections.map((section) => ({
        kind: section.kind,
        label: section.label,
        quotas: section.quotas.map((quota) => quota.accountLabel),
      })),
    ).toEqual([
      { kind: "provider", label: String(claudeId), quotas: ["Work plan"] },
      { kind: "httpQuota", label: "Custom Router", quotas: ["Custom Router"] },
    ]);

    const standaloneOnly = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: null,
      pinnedProviderInstanceIds: [],
      model: null,
      providers: [],
      sources: [source],
      now,
    });
    expect(standaloneOnly.map((section) => [section.kind, section.label])).toEqual([
      ["httpQuota", "Custom Router"],
    ]);

    const withMultipleProviders = resolveThreadDetailsUsageSections({
      activeProviderInstanceId: codexId,
      pinnedProviderInstanceIds: [codexId, antigravityId, claudeId],
      model: null,
      providers: [
        providerInstance(codex, codexId, limitsAt(12)),
        providerInstance(antigravity, antigravityId, limitsAt(23)),
        providerInstance(claude, claudeId, limitsAt(40)),
      ],
      sources: [source],
      now,
    });
    expect(withMultipleProviders.map((section) => [section.kind, section.label])).toEqual([
      ["provider", "Codex"],
      ["httpQuota", "Custom Router"],
      ["provider", "Antigravity"],
      ["provider", "Claude"],
    ]);

    expect(
      resolveThreadDetailsUsageSections({
        activeProviderInstanceId: null,
        pinnedProviderInstanceIds: [],
        hiddenUsageSourceKeys: [standaloneHttpQuotaKey(sourceId, "unbound")],
        model: null,
        providers: [],
        sources: [source],
        now,
      }),
    ).toEqual([]);

    expect(
      collectConfigurableStandaloneHttpQuotas([source]).map((entry) => [entry.key, entry.label]),
    ).toEqual([[standaloneHttpQuotaKey(sourceId, "unbound"), "Custom Router"]]);
  });
});

describe("compactThreadDetailsWindowLabel", () => {
  it("shortens shared Claude & GPT window labels without hiding the cadence", () => {
    expect(compactThreadDetailsWindowLabel("Claude & GPT (shared) · 5-hour")).toBe(
      "Claude/GPT · 5-hour",
    );
    expect(compactThreadDetailsWindowLabel("Claude & GPT (shared) · Weekly")).toBe(
      "Claude/GPT · Weekly",
    );
    expect(compactThreadDetailsWindowLabel("Gemini · 5-hour")).toBe("Gemini · 5-hour");
    expect(compactThreadDetailsWindowLabel("Weekly")).toBe("Weekly");
  });
});

describe("collectConfigurableUsageProviders", () => {
  it("lists unique enabled providers with resolved display names", () => {
    const providers = [
      providerInstance(antigravity, antigravityId, limitsAt(10)),
      providerInstance(codex, codexId, limitsAt(20), { displayName: "Codex Personal" }),
      providerInstance(claude, claudeId, limitsAt(30), { enabled: false }),
      providerInstance(codex, codexId, limitsAt(20)),
    ];
    expect(
      collectConfigurableUsageProviders(providers).map((entry) => [entry.instanceId, entry.label]),
    ).toEqual([
      [antigravityId, "Antigravity"],
      [codexId, "Codex Personal"],
    ]);
  });
});
