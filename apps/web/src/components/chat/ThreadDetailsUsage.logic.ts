import {
  EnvironmentId,
  PROVIDER_DISPLAY_NAMES,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceId,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  instanceHubs,
  sortUsageWindows,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

interface ThreadHttpQuotaRow {
  readonly key: string;
  readonly accountLabel: string;
  readonly window: ServerProviderUsageWindow;
}

type ThreadDetailsUsageSection =
  | {
      readonly kind: "provider";
      readonly key: string;
      readonly providerInstanceId: ProviderInstanceId;
      readonly provider: ServerProvider | null;
      readonly label: string;
      readonly limits: ThreadDetailsLimits | null;
      readonly quotas: readonly ThreadHttpQuotaRow[];
    }
  | {
      readonly kind: "httpQuota";
      readonly key: string;
      readonly sourceId: UsageLimitSourceId;
      readonly accountId: string;
      readonly label: string;
      readonly quotas: readonly ThreadHttpQuotaRow[];
    };

interface ConfigurableUsageProvider {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  readonly accentColor: string | undefined;
  readonly iconUrl: string | undefined;
}

interface ConfigurableStandaloneHttpQuota {
  readonly key: string;
  readonly sourceId: UsageLimitSourceId;
  readonly accountId: string;
  readonly label: string;
}

export function standaloneHttpQuotaKey(sourceId: UsageLimitSourceId, accountId: string): string {
  return JSON.stringify([sourceId, accountId]);
}

// Shorten verbose server labels in the narrow details card; tooltips still show the full label.
const COMPACT_WINDOW_LABEL_PARTS: ReadonlyMap<string, string> = new Map([
  ["Claude & GPT (shared)", "Claude/GPT"],
]);

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");

export function compactThreadDetailsWindowLabel(label: string): string {
  return label
    .split(" · ")
    .map((part) => COMPACT_WINDOW_LABEL_PARTS.get(part) ?? part)
    .join(" · ");
}

function resolveThreadDetailsProviderLabel(provider: ServerProvider): string {
  return (
    provider.displayName?.trim() ||
    PROVIDER_DISPLAY_NAMES[provider.driver] ||
    String(provider.driver)
  );
}

export function collectConfigurableUsageProviders(
  providers: readonly ServerProvider[],
): readonly ConfigurableUsageProvider[] {
  const seen = new Set<ProviderInstanceId>();
  const result: ConfigurableUsageProvider[] = [];
  for (const provider of providers) {
    if (!provider.enabled || seen.has(provider.instanceId)) continue;
    seen.add(provider.instanceId);
    result.push({
      instanceId: provider.instanceId,
      driver: provider.driver,
      label: resolveThreadDetailsProviderLabel(provider),
      accentColor: provider.accentColor,
      iconUrl: provider.iconUrl,
    });
  }
  return result;
}

export function collectConfigurableStandaloneHttpQuotas(
  sources: UsageLimitSourceSnapshots,
): readonly ConfigurableStandaloneHttpQuota[] {
  const seen = new Set<string>();
  const result: ConfigurableStandaloneHttpQuota[] = [];
  for (const source of sources) {
    if (source.kind !== "http") continue;
    for (const account of source.quotaAccounts ?? []) {
      if (account.providerInstanceId !== undefined || account.windows.length === 0) continue;
      const key = standaloneHttpQuotaKey(source.id, account.id);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        key,
        sourceId: source.id,
        accountId: account.id,
        label: account.label.trim() || source.label.trim(),
      });
    }
  }
  return result;
}

function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const fallbackOwn = provider.usageLimits;
  const fallbackWindows = fallbackOwn
    ? sortUsageWindows(provider.driver, fallbackOwn.windows)
    : undefined;
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    (fallbackOwn && fallbackWindows !== fallbackOwn.windows
      ? { ...fallbackOwn, windows: fallbackWindows! }
      : fallbackOwn);
  if (!own) return null;
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return { kind: "instance", limits: own };
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  return hubPool(provider.driver, model, providers, hubs, now) ?? { kind: "instance", limits: own };
}

function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

export function resolveThreadDetailsUsageSections(input: {
  readonly activeProviderInstanceId: ProviderInstanceId | null;
  readonly pinnedProviderInstanceIds: readonly ProviderInstanceId[];
  readonly hiddenUsageSourceKeys?: readonly string[] | undefined;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}): readonly ThreadDetailsUsageSection[] {
  const orderedIds: ProviderInstanceId[] = [];
  const seen = new Set<ProviderInstanceId>();
  for (const id of input.pinnedProviderInstanceIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }
  if (input.activeProviderInstanceId !== null && !seen.has(input.activeProviderInstanceId)) {
    seen.add(input.activeProviderInstanceId);
    orderedIds.push(input.activeProviderInstanceId);
  }

  const providerSections: ThreadDetailsUsageSection[] = [];
  for (const instanceId of orderedIds) {
    const isActive = instanceId === input.activeProviderInstanceId;
    const provider = input.providers.find((entry) => entry.instanceId === instanceId) ?? null;
    if (!isActive && (!provider || !provider.enabled)) continue;

    const limits = resolveThreadDetailsLimits(
      instanceId,
      isActive ? input.model : null,
      input.providers,
      input.sources,
      input.now,
    );
    const quotas = resolveThreadHttpQuotas(instanceId, input.sources);
    if (!limits && quotas.length === 0) continue;

    if (!isActive && quotas.length === 0 && limits?.kind === "instance") {
      const hasNotice = limitsNotice(limits.limits) !== null;
      const showFailedProbe =
        limits.limits.unavailable?.reason === "probeFailed" &&
        provider?.auth.status !== "unauthenticated";
      if (hasNotice && !showFailedProbe) continue;
    }

    providerSections.push({
      kind: "provider",
      key: `provider:${instanceId}`,
      providerInstanceId: instanceId,
      provider,
      label: provider ? resolveThreadDetailsProviderLabel(provider) : String(instanceId),
      limits,
      quotas,
    });
  }

  const httpQuotaSections: ThreadDetailsUsageSection[] = [];
  const hiddenSourceKeys = new Set(input.hiddenUsageSourceKeys ?? []);
  const seenStandaloneKeys = new Set<string>();
  for (const source of input.sources) {
    if (source.kind !== "http") continue;
    for (const account of source.quotaAccounts ?? []) {
      if (account.providerInstanceId !== undefined || account.windows.length === 0) continue;
      const sourceKey = standaloneHttpQuotaKey(source.id, account.id);
      if (hiddenSourceKeys.has(sourceKey) || seenStandaloneKeys.has(sourceKey)) continue;
      seenStandaloneKeys.add(sourceKey);
      const accountLabel = account.label.trim();
      httpQuotaSections.push({
        kind: "httpQuota",
        key: `httpQuota:${sourceKey}`,
        sourceId: source.id,
        accountId: account.id,
        label: accountLabel || source.label.trim(),
        quotas: account.windows.map((window) => ({
          key: JSON.stringify([source.id, account.id, window.id]),
          accountLabel,
          window,
        })),
      });
    }
  }

  if (providerSections.length === 0) return httpQuotaSections;
  if (httpQuotaSections.length === 0) return providerSections;
  return [providerSections[0]!, ...httpQuotaSections, ...providerSections.slice(1)];
}

export function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

export function poolSources(window: Pick<LimitPoolWindow, "members">) {
  const hubs = window.members.flatMap(({ account }) =>
    account.environments.length === 0 && account.sourceLabel ? [account.sourceLabel] : [],
  );
  const signedIn = window.members.some(({ account }) => account.environments.length > 0);
  return { hubs: [...new Set(hubs)], signedIn };
}
