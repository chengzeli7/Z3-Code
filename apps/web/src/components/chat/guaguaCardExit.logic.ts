export type GuaguaCardExitPhase = "fading" | "collapsing";

export const GUAGUA_EXIT_FADE_MS = 180;
export const GUAGUA_EXIT_COLLAPSE_MS = 220;
export const GUAGUA_BANNER_COLLAPSE_MS = 200;

export interface GuaguaExitingCardEntry<T extends { readonly key: string }> {
  readonly item: T;
  readonly index: number;
  readonly phase: GuaguaCardExitPhase;
}

export interface GuaguaDisplayCardEntry<T extends { readonly key: string }> {
  readonly item: T;
  readonly exitPhase: GuaguaCardExitPhase | null;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Merges live list items with cards currently running their two-stage exit animation.
 * Cards removed from the live list before their fade + collapse finishes stay anchored
 * at their original index until the exit completes; cards that finished exiting stay
 * hidden while waiting for the next snapshot push.
 */
export function mergeLiveAndExitingItems<T extends { readonly key: string }>(
  liveItems: ReadonlyArray<T>,
  exitingByKey: ReadonlyMap<string, GuaguaExitingCardEntry<T>>,
  settledKeys: ReadonlySet<string>,
): ReadonlyArray<GuaguaDisplayCardEntry<T>> {
  const result: Array<GuaguaDisplayCardEntry<T>> = [];
  const presentKeys = new Set<string>();

  for (const item of liveItems) {
    const exiting = exitingByKey.get(item.key);
    if (exiting !== undefined) {
      presentKeys.add(item.key);
      result.push({ item, exitPhase: exiting.phase });
      continue;
    }
    if (settledKeys.has(item.key)) {
      continue;
    }
    presentKeys.add(item.key);
    result.push({ item, exitPhase: null });
  }

  const detachedExiting = [...exitingByKey.values()]
    .filter((entry) => !presentKeys.has(entry.item.key))
    .toSorted((left, right) => left.index - right.index);

  for (const entry of detachedExiting) {
    const targetIndex = Math.max(0, Math.min(entry.index, result.length));
    result.splice(targetIndex, 0, { item: entry.item, exitPhase: entry.phase });
  }

  return result;
}
