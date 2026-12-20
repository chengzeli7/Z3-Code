import { pipe } from "effect/Function";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
  resolveReportedProviderEnabled,
  type ModelSelection,
  type ProjectId,
  type ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
  type ServerSettings,
  type ServerProviderState,
} from "@t3tools/contracts";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
} from "@t3tools/client-runtime/state/provider-instance-display";

export { normalizeProviderAccentColor, resolveProviderInstanceInitials, shouldShowInstanceBadge };

/** Placeholder for untargetable drafts. Never persist or dispatch it; disable send until replaced. */
export const NO_PROVIDER_MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("t3code_no_provider"),
  model: "",
};

export interface ProviderInstanceEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly continuationGroupKey?: string | undefined;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly status: ServerProviderState;
  readonly isDefault: boolean;
  readonly isAvailable: boolean;
  readonly snapshot: ServerProvider;
  readonly models: ReadonlyArray<ServerProviderModel>;
}

/** Status dots share one corner per user, so a badge on one row can't move only that row's dot. */
export function hasInstanceBadge(entries: ReadonlyArray<ProviderInstanceEntry>): boolean {
  return entries.some((entry) => shouldShowInstanceBadge(entry, entries));
}

/**
 * Disabled instances may retain ready status until reconciliation. A warning still offers
 * the models of sub-providers that report no problem of their own.
 */
function isProviderInstanceHealthy(entry: ProviderInstanceEntry): boolean {
  if (!entry.enabled || !entry.isAvailable) return false;
  if (entry.status === "ready") return true;
  if (entry.status !== "warning") return false;
  const usable = new Set(
    entry.snapshot.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [subProvider.name] : [],
    ),
  );
  return entry.models.some(
    (model) => model.subProvider !== undefined && usable.has(model.subProvider),
  );
}

/** Also true after a check that only failed or ran late: an earlier check's models stay offered. */
export function isProviderInstancePickerReady(entry: ProviderInstanceEntry): boolean {
  if (isProviderInstanceHealthy(entry)) return true;
  const { subProviders, auth, modelsRetained } = entry.snapshot;
  if (!entry.enabled || !entry.isAvailable || subProviders !== undefined) return false;
  if (modelsRetained === true) return true;
  // The sign-in was confirmed, so the warning is about something else, such as a late catalog.
  return (
    entry.status === "warning" &&
    entry.installed &&
    auth.status === "authenticated" &&
    entry.models.length > 0
  );
}

export function isProviderInstancePickerVisible(entry: ProviderInstanceEntry): boolean {
  return entry.enabled;
}

export function deriveProviderInstanceEntries(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ProviderInstanceEntry> {
  return providers.map((snapshot) => {
    const instanceId = snapshot.instanceId;
    const driverKind = snapshot.driver;
    const defaultId = defaultInstanceIdForDriver(driverKind);
    const isDefault = instanceId === defaultId;
    return {
      instanceId,
      driverKind,
      displayName: resolveProviderInstanceDisplayName(snapshot),
      accentColor: normalizeProviderAccentColor(snapshot.accentColor),
      ...(driverKind === "acpRegistry" && snapshot.iconUrl
        ? { acpRegistryIconUrl: snapshot.iconUrl }
        : {}),
      continuationGroupKey: snapshot.continuation?.groupKey,
      enabled: snapshot.enabled,
      installed: snapshot.installed,
      status: snapshot.status,
      isDefault,
      isAvailable: snapshot.availability !== "unavailable",
      snapshot,
      models: snapshot.models,
    } satisfies ProviderInstanceEntry;
  });
}

/** Instance ids repeat across environments; lookups must stay scoped. */
export function deriveProviderEntriesByEnvironment(
  providersByEnvironment: Iterable<
    readonly [
      string,
      ReadonlyArray<ServerProvider>,
      Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">?,
    ]
  >,
): ReadonlyMap<string, ReadonlyMap<string, ProviderInstanceEntry>> {
  const byEnvironment = new Map<string, ReadonlyMap<string, ProviderInstanceEntry>>();
  for (const [environmentId, providers, settings] of providersByEnvironment) {
    const derived = deriveProviderInstanceEntries(providers);
    const entries = settings ? brandProviderInstanceEntries(derived, settings) : derived;
    byEnvironment.set(
      environmentId,
      new Map(entries.map((entry) => [entry.instanceId as string, entry] as const)),
    );
  }
  return byEnvironment;
}

// The snapshot includes instances enabled by any project; machine settings alone do not.
export function brandProviderInstanceEntries(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  settings: Pick<ServerSettings, "providerInstances">,
): ReadonlyArray<ProviderInstanceEntry> {
  return entries.map((entry) => applyProviderInstanceBranding(entry, settings));
}

/** projectId applies project overrides; explicit null uses machine settings. */
export function applyProviderInstanceSettings(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
): ReadonlyArray<ProviderInstanceEntry> {
  return entries.map((entry) => {
    const enabled = resolveReportedProviderEnabled(settings, projectId, entry.snapshot);
    return applyProviderInstanceBranding(
      enabled === entry.enabled ? entry : { ...entry, enabled },
      settings,
    );
  });
}

function applyProviderInstanceBranding(
  entry: ProviderInstanceEntry,
  settings: Pick<ServerSettings, "providerInstances">,
): ProviderInstanceEntry {
  const explicitInstance = Object.hasOwn(settings.providerInstances, entry.instanceId)
    ? settings.providerInstances[entry.instanceId]
    : undefined;
  if (entry.driverKind !== "acpRegistry" || explicitInstance === undefined) return entry;
  const config =
    explicitInstance.config !== null && typeof explicitInstance.config === "object"
      ? (explicitInstance.config as Readonly<Record<string, unknown>>)
      : null;
  if (config?.source === "local") {
    return { ...entry, acpRegistryAgentId: undefined, acpRegistryIconUrl: undefined };
  }
  const agentId = config?.agentId;
  const iconUrl = config?.registryIconUrl;
  return {
    ...entry,
    ...(typeof agentId === "string" && agentId.trim()
      ? { acpRegistryAgentId: agentId.trim() }
      : {}),
    ...(typeof iconUrl === "string" && iconUrl.trim()
      ? { acpRegistryIconUrl: iconUrl.trim() }
      : {}),
  };
}

/** Picker order: each driver's default instance first, then its custom instances. */
export function providerInstanceEntriesFor(
  providers: ReadonlyArray<ServerProvider>,
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
): ReadonlyArray<ProviderInstanceEntry> {
  return pipe(
    deriveProviderInstanceEntries(providers),
    (entries) => applyProviderInstanceSettings(entries, settings, projectId),
    sortProviderInstanceEntries,
  );
}

function sortProviderInstanceEntries(
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ReadonlyArray<ProviderInstanceEntry> {
  const byKind = new Map<ProviderDriverKind, ProviderInstanceEntry[]>();
  for (const entry of entries) {
    const bucket = byKind.get(entry.driverKind);
    if (bucket) {
      bucket.push(entry);
    } else {
      byKind.set(entry.driverKind, [entry]);
    }
  }
  const sorted: ProviderInstanceEntry[] = [];
  for (const bucket of byKind.values()) {
    const defaults = bucket.filter((entry) => entry.isDefault);
    const customs = bucket.filter((entry) => !entry.isDefault);
    sorted.push(...defaults, ...customs);
  }
  return sorted;
}

function getProviderInstanceEntry(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
): ProviderInstanceEntry | undefined {
  return deriveProviderInstanceEntries(providers).find((entry) => entry.instanceId === instanceId);
}

export function getDefaultProviderInstanceModel(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
): string | undefined {
  const entry = getProviderInstanceEntry(providers, instanceId);
  if (!entry) return undefined;
  return (
    entry.models.find((model) => model.isDefault && !model.isCustom)?.slug ??
    entry.models.find((model) => !model.isCustom)?.slug ??
    entry.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[entry.driverKind]
  );
}

const isSelectableProviderInstanceEntry = (entry: ProviderInstanceEntry): boolean =>
  entry.enabled && entry.isAvailable;

export function resolveSelectableProviderInstanceEntry(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  instanceId: ProviderInstanceId | undefined,
): ProviderInstanceEntry | undefined {
  if (instanceId !== undefined) {
    const requested = entries.find((entry) => entry.instanceId === instanceId);
    if (requested && isSelectableProviderInstanceEntry(requested)) {
      return requested;
    }
  }
  return (
    entries.find(isProviderInstanceHealthy) ??
    entries.find((entry) => isSelectableProviderInstanceEntry(entry) && entry.status !== "error")
  );
}

export function resolveSelectableProviderInstance(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId | undefined,
): ProviderInstanceId | undefined {
  const entries = deriveProviderInstanceEntries(providers);
  return resolveSelectableProviderInstanceEntry(entries, instanceId)?.instanceId;
}

export function resolveDefaultProviderModelSelection(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection | null | undefined,
): ModelSelection | null {
  const instanceId = resolveSelectableProviderInstance(providers, selection?.instanceId);
  if (instanceId === undefined) return null;
  if (selection?.instanceId === instanceId) return selection;
  const model = getDefaultProviderInstanceModel(providers, instanceId);
  return model ? { instanceId, model } : null;
}

const PREFERRED_ANTIGRAVITY_DEFAULT_MODEL = "gemini-4-neon";
const PREFERRED_CODEX_DEFAULT_MODEL = "gpt-6.3-astra";

function buildPreferredModelOptions(
  entry: ProviderInstanceEntry,
  modelSlug: string,
): ModelSelection["options"] | undefined {
  const model = entry.models.find((candidate) => candidate.slug === modelSlug);
  const descriptors = model?.capabilities?.optionDescriptors;
  if (!descriptors || descriptors.length === 0) return undefined;

  const options: Array<{ readonly id: string; readonly value: string }> = [];
  if (entry.driverKind === "antigravity") {
    const thought = descriptors.find(
      (descriptor) => descriptor.id === "thought_level" && descriptor.type === "select",
    );
    if (thought && thought.type === "select" && thought.options.some((opt) => opt.id === "high")) {
      options.push({ id: "thought_level", value: "high" });
    }
  } else if (entry.driverKind === "codex") {
    const reasoning = descriptors.find(
      (descriptor) => descriptor.id === "reasoningEffort" && descriptor.type === "select",
    );
    if (
      reasoning &&
      reasoning.type === "select" &&
      reasoning.options.some((opt) => opt.id === "high")
    ) {
      options.push({ id: "reasoningEffort", value: "high" });
    }
    const serviceTier = descriptors.find(
      (descriptor) => descriptor.id === "serviceTier" && descriptor.type === "select",
    );
    if (
      serviceTier &&
      serviceTier.type === "select" &&
      serviceTier.options.some((opt) => opt.id === "default")
    ) {
      options.push({ id: "serviceTier", value: "default" });
    }
  }
  return options.length > 0 ? options : undefined;
}

function supportsRequiredSelectOption(
  model: ServerProvider["models"][number],
  optionId: string,
  requiredValue: string,
): boolean {
  const descriptors = model.capabilities?.optionDescriptors;
  if (!descriptors || descriptors.length === 0) return true;
  const descriptor = descriptors.find((candidate) => candidate.id === optionId);
  if (!descriptor) return false;
  return descriptor.type === "select" && descriptor.options.some((opt) => opt.id === requiredValue);
}

function resolveStrictPreferredSelection(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  driverKind: "antigravity" | "codex",
): ModelSelection | null {
  const targetSlug =
    driverKind === "antigravity"
      ? PREFERRED_ANTIGRAVITY_DEFAULT_MODEL
      : PREFERRED_CODEX_DEFAULT_MODEL;
  const candidates = entries.filter((candidate) => {
    if (candidate.driverKind !== driverKind) return false;
    const model = candidate.models.find((item) => !item.isCustom && item.slug === targetSlug);
    if (!model) return false;
    if (driverKind === "antigravity") {
      return supportsRequiredSelectOption(model, "thought_level", "high");
    }
    return (
      supportsRequiredSelectOption(model, "reasoningEffort", "high") &&
      supportsRequiredSelectOption(model, "serviceTier", "default")
    );
  });
  const selected = resolveSelectableProviderInstanceEntry(candidates, undefined);
  if (!selected) return null;
  const options = buildPreferredModelOptions(selected, targetSlug);
  return options
    ? { instanceId: selected.instanceId, model: targetSlug, options }
    : { instanceId: selected.instanceId, model: targetSlug };
}

function resolvePreferredModelForEntry(
  providers: ReadonlyArray<ServerProvider>,
  entry: ProviderInstanceEntry,
): ModelSelection | null {
  let model: string | undefined;
  if (entry.driverKind === "antigravity") {
    model =
      entry.models.find(
        (candidate) =>
          !candidate.isCustom && candidate.slug === PREFERRED_ANTIGRAVITY_DEFAULT_MODEL,
      )?.slug ?? getDefaultProviderInstanceModel(providers, entry.instanceId);
  } else if (entry.driverKind === "codex") {
    model =
      entry.models.find(
        (candidate) => !candidate.isCustom && candidate.slug === PREFERRED_CODEX_DEFAULT_MODEL,
      )?.slug ?? getDefaultProviderInstanceModel(providers, entry.instanceId);
  } else {
    model = getDefaultProviderInstanceModel(providers, entry.instanceId);
  }
  if (!model) return null;
  const options = buildPreferredModelOptions(entry, model);
  return options
    ? { instanceId: entry.instanceId, model, options }
    : { instanceId: entry.instanceId, model };
}

export function resolveProjectDefaultProviderModelSelection(
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettings,
  projectId: ProjectId | null,
): ModelSelection | null {
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  // 1. Primary default: Antigravity with gemini-4-neon (thought_level: high).
  const preferredAntigravity = resolveStrictPreferredSelection(entries, "antigravity");
  if (preferredAntigravity) {
    return preferredAntigravity;
  }
  // 2. Fallback default: Codex with gpt-6.3-astra (reasoningEffort: high, serviceTier: default).
  const preferredCodex = resolveStrictPreferredSelection(entries, "codex");
  if (preferredCodex) {
    return preferredCodex;
  }
  // 3. Otherwise pick the first selectable provider instance that exposes a non-empty model catalog
  //    (do not let an empty-catalog instance preempt one with real models via static fallback slugs).
  const entriesWithModels = entries.filter((candidate) => candidate.models.length > 0);
  const candidatePool = entriesWithModels.length > 0 ? entriesWithModels : entries;
  const entry =
    resolveSelectableProviderInstanceEntry(
      candidatePool.filter((candidate) => candidate.driverKind === candidatePool[0]?.driverKind),
      undefined,
    ) ?? resolveSelectableProviderInstanceEntry(candidatePool, undefined);
  return entry ? resolvePreferredModelForEntry(providers, entry) : null;
}
