/**
 * Fractional order keys for the sidebar's Pinned section. Keys are lowercase
 * digit strings compared as plain strings; a smaller key sorts higher. Shared
 * so the server places an agent-issued pin the same way a client pin is placed.
 */
const PIN_ORDER_DIGITS = "abcdefghijklmnopqrstuvwxyz";
/** Prefix of a tier that sorts before every plain key (see `activeThreadSortKey`). */
export const LEADING_ORDER_TIER = "0";

export function isValidPinOrderKey(key: string): boolean {
  if (key.startsWith(LEADING_ORDER_TIER)) key = key.slice(LEADING_ORDER_TIER.length);
  if (key.length === 0) return false;
  for (const char of key) {
    if (!PIN_ORDER_DIGITS.includes(char)) return false;
  }
  // A trailing minimum digit would leave no room to sort a key immediately
  // before this one; generators never produce it, so treat it as corrupt.
  return key.at(-1) !== PIN_ORDER_DIGITS[0];
}

/** Midpoint of two digit strings interpreted as fractions in (0, 1).
    "" stands for the open bound on either side. Requires a < b. */
function pinOrderMidpoint(a: string, b: string): string {
  if (b !== "" && a >= b) throw new Error("pinOrderMidpoint: bounds out of order");
  if (b !== "") {
    let n = 0;
    while ((a.charAt(n) || PIN_ORDER_DIGITS[0]) === b.charAt(n)) n += 1;
    if (n > 0) return b.slice(0, n) + pinOrderMidpoint(a.slice(n), b.slice(n));
  }
  const digitA = a === "" ? 0 : PIN_ORDER_DIGITS.indexOf(a.charAt(0));
  const digitB = b === "" ? PIN_ORDER_DIGITS.length : PIN_ORDER_DIGITS.indexOf(b.charAt(0));
  if (digitB - digitA > 1) {
    return PIN_ORDER_DIGITS.charAt(Math.round((digitA + digitB) / 2));
  }
  if (b.length > 1) return b.charAt(0);
  return PIN_ORDER_DIGITS.charAt(digitA) + pinOrderMidpoint(a.slice(1), "");
}

/** Key that sorts strictly between two neighbors; null bounds mean "top of
    the pinned block" / "bottom of the keyed run". Returns null instead of
    throwing when existing keys are corrupt or out of order — callers fall
    back to rewriting the section. */
export function pinOrderKeyBetween(before: string | null, after: string | null): string | null {
  const a = before ?? "";
  const b = after ?? "";
  if (a !== "" && !isValidPinOrderKey(a)) return null;
  if (b !== "" && !isValidPinOrderKey(b)) return null;
  if (b !== "" && a >= b) return null;
  const tier = LEADING_ORDER_TIER;
  if (b.startsWith(tier))
    return tier + pinOrderMidpoint(a.slice(tier.length), b.slice(tier.length));
  if (a.startsWith(tier)) return tier + pinOrderMidpoint(a.slice(tier.length), "");
  return pinOrderMidpoint(a, b);
}

/** Key for a newly pinned thread at the top of the pinned run: before the
    smallest existing key, or a fresh key when there is none. Null when the
    smallest key is corrupt; callers then send no key. */
export function topOfPinnedRunOrderKey(
  existingKeys: Iterable<string | null | undefined>,
): string | null {
  let firstKey: string | null = null;
  for (const key of existingKeys) {
    if (key == null) continue;
    if (firstKey === null || key < firstKey) firstKey = key;
  }
  return pinOrderKeyBetween(null, firstKey);
}

export function generateSpreadPinOrderKeys(count: number): string[] {
  let width = 2;
  let space = PIN_ORDER_DIGITS.length ** width;
  while (space <= (count + 1) * 2) {
    width += 1;
    space *= PIN_ORDER_DIGITS.length;
  }
  const step = space / (count + 1);
  const keys: string[] = [];
  for (let i = 0; i < count; i += 1) {
    let value = Math.round(step * (i + 1));
    if (value % PIN_ORDER_DIGITS.length === 0) value += 1;
    let key = "";
    for (let digit = 0; digit < width; digit += 1) {
      key = PIN_ORDER_DIGITS.charAt(value % PIN_ORDER_DIGITS.length) + key;
      value = Math.floor(value / PIN_ORDER_DIGITS.length);
    }
    keys.push(key);
  }
  return keys;
}

const MAX_KEY_SEARCH_STEPS = 32;

/**
 * Returns a valid pinOrderKey strictly less than `minKey` (or a fresh key when
 * `minKey` is null). Handles corrupt legacy keys such as `"a"` or `"a0"` by
 * dropping into the leading tier (`"0..."`) so callers never crash.
 */
export function strictlyBeforePinOrderKey(minKey: string | null): string {
  if (minKey === null) {
    return pinOrderKeyBetween(null, null)!;
  }
  const direct = pinOrderKeyBetween(null, minKey);
  if (direct !== null) {
    return direct;
  }
  for (const candidate of [
    `${LEADING_ORDER_TIER}n`,
    `${LEADING_ORDER_TIER}an`,
    `${LEADING_ORDER_TIER}aan`,
  ]) {
    if (candidate < minKey) {
      return candidate;
    }
  }
  if (LEADING_ORDER_TIER < minKey) {
    return LEADING_ORDER_TIER;
  }
  return `${LEADING_ORDER_TIER}an`;
}

/**
 * Returns a valid pinOrderKey strictly greater than `floorKey` and (whenever
 * possible) strictly less than the smallest existing key above `floorKey`.
 */
export function pinOrderKeyAfterFloor(input: {
  readonly floorKey: string;
  readonly otherKeys: Iterable<string | null | undefined>;
  readonly avoidKey?: string | null | undefined;
}): string {
  const { floorKey, otherKeys, avoidKey = null } = input;
  const reserved = new Set<string>();
  let nextKey: string | null = null;
  for (const key of otherKeys) {
    if (key == null) continue;
    reserved.add(key);
    if (key > floorKey && (nextKey === null || key < nextKey)) {
      nextKey = key;
    }
  }

  const isUsable = (key: string | null): key is string =>
    key !== null && key > floorKey && !reserved.has(key) && key !== avoidKey;

  const narrowBetween = (lower: string, upper: string | null): string | null => {
    let bound = upper;
    for (let step = 0; step < MAX_KEY_SEARCH_STEPS; step += 1) {
      const candidate = pinOrderKeyBetween(lower, bound);
      if (candidate === null) return null;
      if (isUsable(candidate)) return candidate;
      bound = candidate;
    }
    return null;
  };

  if (isValidPinOrderKey(floorKey)) {
    if (nextKey === null) {
      const candidate = narrowBetween(floorKey, null);
      if (candidate !== null) return candidate;
    } else if (isValidPinOrderKey(nextKey)) {
      const candidate = narrowBetween(floorKey, nextKey);
      if (candidate !== null) return candidate;
    } else {
      // Next key is corrupt (e.g. "a0", "h0", "ga"); stay below it when possible
      // without ever violating `candidate > floorKey`.
      const openCandidate = narrowBetween(floorKey, null);
      if (openCandidate !== null && openCandidate < nextKey) {
        return openCandidate;
      }
      const extended = `${floorKey}n`;
      if (extended < nextKey) {
        if (isUsable(extended)) return extended;
        const narrowed = narrowBetween(floorKey, extended);
        if (narrowed !== null && narrowed < nextKey) return narrowed;
      }
      if (openCandidate !== null) return openCandidate;
    }
  }

  let fallback = `${LEADING_ORDER_TIER}n`;
  if (fallback <= floorKey) {
    fallback = pinOrderKeyBetween(isValidPinOrderKey(floorKey) ? floorKey : null, null) ?? "n";
  }
  for (let step = 0; step < MAX_KEY_SEARCH_STEPS; step += 1) {
    if (isUsable(fallback)) return fallback;
    const next = pinOrderKeyBetween(fallback, null);
    if (next === null) break;
    fallback = next;
  }
  return fallback;
}

/**
 * Generates `count` strictly increasing valid pinOrderKeys all strictly greater
 * than `floorKey`, avoiding any keys in `reservedKeys`.
 */
export function generateSpreadPinOrderKeysAfterFloor(
  floorKey: string,
  count: number,
  reservedKeys?: ReadonlySet<string>,
): string[] {
  if (count <= 0) return [];
  const effectiveFloor = isValidPinOrderKey(floorKey) ? floorKey : `${LEADING_ORDER_TIER}n`;
  const taken = new Set<string>(reservedKeys);
  taken.add(effectiveFloor);

  const pickMidpoint = (lo: string, hi: string | null): string | null => {
    let cursorLo = lo;
    for (let step = 0; step < MAX_KEY_SEARCH_STEPS; step += 1) {
      const candidate = pinOrderKeyBetween(cursorLo, hi);
      if (candidate === null) return null;
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
      cursorLo = candidate;
    }
    return null;
  };

  const fill = (lo: string, hi: string | null, remaining: number): string[] => {
    if (remaining <= 0) return [];
    const mid = pickMidpoint(lo, hi);
    if (mid === null) return [];
    const leftCount = Math.floor(remaining / 2);
    const rightCount = remaining - leftCount - 1;
    return [...fill(lo, mid, leftCount), mid, ...fill(mid, hi, rightCount)];
  };

  return fill(effectiveFloor, null, count);
}

export interface PinnedThreadOrderEntry {
  readonly id: string;
  readonly pinOrderKey: string | null;
}

export interface GuaguaPinOrderResolution {
  /** Final pinOrderKey for the target thread; `undefined` preserves existing key on no-op pin. */
  readonly targetOrderKey: string | null | undefined;
  /** Optional repair key to write to the primary Guagua thread when its key was missing/invalid/out-of-order. */
  readonly guaguaRepairOrderKey: string | null;
}

function smallestNonNullKey(keys: Iterable<string | null | undefined>): string | null {
  let smallest: string | null = null;
  for (const key of keys) {
    if (key == null) continue;
    if (smallest === null || key < smallest) {
      smallest = key;
    }
  }
  return smallest;
}

/**
 * Enforces the invariant that a pinned primary Guagua thread always occupies
 * position #1 (smallest `pinOrderKey`) in the Pinned section.
 */
export function resolveGuaguaLockedPinOrder(input: {
  readonly operation: "pin" | "reorder";
  readonly targetId: string;
  readonly targetAlreadyPinned: boolean;
  readonly targetCurrentOrderKey: string | null;
  readonly requestedOrderKey: string | null | undefined;
  readonly primaryGuagua: PinnedThreadOrderEntry | null;
  readonly targetIsPrimaryGuagua: boolean;
  readonly pinnedThreads: ReadonlyArray<PinnedThreadOrderEntry>;
}): GuaguaPinOrderResolution {
  const {
    operation,
    targetId,
    targetAlreadyPinned,
    targetCurrentOrderKey,
    requestedOrderKey,
    primaryGuagua,
    targetIsPrimaryGuagua,
    pinnedThreads,
  } = input;

  if (targetIsPrimaryGuagua) {
    const otherKeys = pinnedThreads.flatMap((entry) =>
      entry.id !== targetId && entry.pinOrderKey != null ? [entry.pinOrderKey] : [],
    );
    const minOtherKey = smallestNonNullKey(otherKeys);
    const currentIsFirst =
      targetCurrentOrderKey !== null &&
      isValidPinOrderKey(targetCurrentOrderKey) &&
      (minOtherKey === null || targetCurrentOrderKey < minOtherKey);
    const requestedIsFirst =
      requestedOrderKey != null &&
      isValidPinOrderKey(requestedOrderKey) &&
      (minOtherKey === null || requestedOrderKey < minOtherKey);

    if (operation === "pin" && targetAlreadyPinned) {
      if (currentIsFirst) {
        return { targetOrderKey: undefined, guaguaRepairOrderKey: null };
      }
      return {
        targetOrderKey: strictlyBeforePinOrderKey(minOtherKey),
        guaguaRepairOrderKey: null,
      };
    }

    if (requestedIsFirst) {
      return { targetOrderKey: requestedOrderKey, guaguaRepairOrderKey: null };
    }

    if (operation === "reorder") {
      // Emit a different valid key still strictly ahead of `minOtherKey` so clients
      // holding an optimistic drag (e.g. official mobile app) drop their pending hold immediately.
      if (currentIsFirst && targetCurrentOrderKey !== null) {
        const nudged =
          (minOtherKey !== null && isValidPinOrderKey(minOtherKey)
            ? pinOrderKeyBetween(targetCurrentOrderKey, minOtherKey)
            : null) ?? pinOrderKeyBetween(null, targetCurrentOrderKey);
        if (
          nudged !== null &&
          nudged !== targetCurrentOrderKey &&
          (minOtherKey === null || nudged < minOtherKey)
        ) {
          return { targetOrderKey: nudged, guaguaRepairOrderKey: null };
        }
      }
      let nextKey = strictlyBeforePinOrderKey(minOtherKey);
      if (nextKey === targetCurrentOrderKey && isValidPinOrderKey(nextKey)) {
        nextKey = pinOrderKeyBetween(null, nextKey) ?? nextKey;
      }
      return { targetOrderKey: nextKey, guaguaRepairOrderKey: null };
    }

    return {
      targetOrderKey: strictlyBeforePinOrderKey(minOtherKey),
      guaguaRepairOrderKey: null,
    };
  }

  if (primaryGuagua === null) {
    return {
      targetOrderKey: operation === "pin" && targetAlreadyPinned ? undefined : requestedOrderKey,
      guaguaRepairOrderKey: null,
    };
  }

  const otherNonGuaguaKeys = pinnedThreads.flatMap((entry) =>
    entry.id !== targetId && entry.id !== primaryGuagua.id && entry.pinOrderKey != null
      ? [entry.pinOrderKey]
      : [],
  );
  const minOtherNonGuaguaKey = smallestNonNullKey(otherNonGuaguaKeys);
  const guaguaKey = primaryGuagua.pinOrderKey;
  const guaguaKeyHealthy =
    guaguaKey !== null &&
    isValidPinOrderKey(guaguaKey) &&
    (minOtherNonGuaguaKey === null || guaguaKey < minOtherNonGuaguaKey);

  const effectiveGuaguaKey = guaguaKeyHealthy
    ? guaguaKey
    : strictlyBeforePinOrderKey(minOtherNonGuaguaKey);
  const guaguaRepairOrderKey = guaguaKeyHealthy ? null : effectiveGuaguaKey;

  if (operation === "pin" && targetAlreadyPinned) {
    if (
      targetCurrentOrderKey !== null &&
      isValidPinOrderKey(targetCurrentOrderKey) &&
      targetCurrentOrderKey > effectiveGuaguaKey
    ) {
      return { targetOrderKey: undefined, guaguaRepairOrderKey };
    }
    return {
      targetOrderKey: pinOrderKeyAfterFloor({
        floorKey: effectiveGuaguaKey,
        otherKeys: otherNonGuaguaKeys,
        avoidKey: targetCurrentOrderKey,
      }),
      guaguaRepairOrderKey,
    };
  }

  const requestedIsSafe =
    requestedOrderKey != null &&
    isValidPinOrderKey(requestedOrderKey) &&
    requestedOrderKey > effectiveGuaguaKey;

  if (requestedIsSafe) {
    return { targetOrderKey: requestedOrderKey, guaguaRepairOrderKey };
  }

  return {
    targetOrderKey: pinOrderKeyAfterFloor({
      floorKey: effectiveGuaguaKey,
      otherKeys: otherNonGuaguaKeys,
      avoidKey: operation === "reorder" ? targetCurrentOrderKey : null,
    }),
    guaguaRepairOrderKey,
  };
}
