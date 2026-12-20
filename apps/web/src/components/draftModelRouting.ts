import {
  fallbackModels,
  resolveNewThreadModelSelection,
  type ModelRoutingInput,
} from "@t3tools/shared/usageLimits";

type DraftRouting = Pick<ModelRoutingInput, "defaultSelection" | "providers" | "projectId"> & {
  readonly settings: NonNullable<ModelRoutingInput["settings"]>;
  readonly selected: ModelRoutingInput["explicitSelection"];
  readonly explicit: boolean;
  readonly restored: boolean;
};

export function draftModelDeadlines(input: DraftRouting | null) {
  if (!input || input.restored) return [];
  const source = input.explicit ? input.selected : input.defaultSelection;
  const chain = fallbackModels(input.settings);
  if (!source || !chain.length) return [];
  const ids = new Set([source.instanceId, ...chain.map((entry) => entry.instanceId)]);
  const deadlines = new Set<number>();
  for (const provider of input.providers) {
    if (!ids.has(provider.instanceId)) continue;
    for (const window of provider.usageLimits?.windows ?? []) {
      if ((window.usedPercent ?? 0) < 100 || !window.resetsAt) continue;
      const reset = Date.parse(window.resetsAt);
      if (Number.isFinite(reset)) deadlines.add(reset);
    }
  }
  return Array.from(deadlines);
}

export function resolveDraftModel(input: DraftRouting, now: number) {
  return resolveNewThreadModelSelection({
    defaultSelection: input.defaultSelection,
    explicitSelection: input.explicit || input.restored ? (input.selected ?? null) : null,
    allowFallback: !input.restored,
    providers: input.providers,
    projectId: input.projectId ?? null,
    settings: input.settings,
    now,
  });
}
