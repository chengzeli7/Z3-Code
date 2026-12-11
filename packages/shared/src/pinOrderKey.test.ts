import { describe, expect, it } from "vite-plus/test";
import {
  generateSpreadPinOrderKeysAfterFloor,
  isValidPinOrderKey,
  pinOrderKeyAfterFloor,
  pinOrderKeyBetween,
  resolveGuaguaLockedPinOrder,
  strictlyBeforePinOrderKey,
} from "./pinOrderKey.ts";

describe("Guagua pin order helpers", () => {
  it("places a newly pinned non-Guagua thread at #2 when only Guagua is pinned", () => {
    const result = resolveGuaguaLockedPinOrder({
      operation: "pin",
      targetId: "thread-a",
      targetAlreadyPinned: false,
      targetCurrentOrderKey: null,
      requestedOrderKey: pinOrderKeyBetween(null, "g"),
      primaryGuagua: { id: "guagua", pinOrderKey: "g" },
      targetIsPrimaryGuagua: false,
      pinnedThreads: [{ id: "guagua", pinOrderKey: "g" }],
    });

    expect(result.guaguaRepairOrderKey).toBeNull();
    expect(result.targetOrderKey).toBe(pinOrderKeyBetween("g", null));
    expect("g" < result.targetOrderKey!).toBe(true);
  });

  it("inserts a newly pinned thread between Guagua and the previous #2 thread", () => {
    const result = resolveGuaguaLockedPinOrder({
      operation: "pin",
      targetId: "thread-d",
      targetAlreadyPinned: false,
      targetCurrentOrderKey: null,
      requestedOrderKey: "d",
      primaryGuagua: { id: "guagua", pinOrderKey: "g" },
      targetIsPrimaryGuagua: false,
      pinnedThreads: [
        { id: "guagua", pinOrderKey: "g" },
        { id: "thread-b", pinOrderKey: "m" },
        { id: "thread-c", pinOrderKey: "t" },
      ],
    });

    expect(result.guaguaRepairOrderKey).toBeNull();
    expect(result.targetOrderKey).toBe(pinOrderKeyBetween("g", "m"));
    expect("g" < result.targetOrderKey! && result.targetOrderKey! < "m").toBe(true);
  });

  it("drops a reordered non-Guagua thread dragged above Guagua back into #2", () => {
    const result = resolveGuaguaLockedPinOrder({
      operation: "reorder",
      targetId: "thread-c",
      targetAlreadyPinned: true,
      targetCurrentOrderKey: "t",
      requestedOrderKey: "d",
      primaryGuagua: { id: "guagua", pinOrderKey: "g" },
      targetIsPrimaryGuagua: false,
      pinnedThreads: [
        { id: "guagua", pinOrderKey: "g" },
        { id: "thread-b", pinOrderKey: "m" },
        { id: "thread-c", pinOrderKey: "t" },
      ],
    });

    expect(result.guaguaRepairOrderKey).toBeNull();
    expect(result.targetOrderKey).toBe(pinOrderKeyBetween("g", "m"));
    expect("g" < result.targetOrderKey! && result.targetOrderKey! < "m").toBe(true);
  });

  it("changes the key when #2 is dragged above Guagua so clients drop pending drags", () => {
    const result = resolveGuaguaLockedPinOrder({
      operation: "reorder",
      targetId: "thread-b",
      targetAlreadyPinned: true,
      targetCurrentOrderKey: "m",
      requestedOrderKey: "d",
      primaryGuagua: { id: "guagua", pinOrderKey: "g" },
      targetIsPrimaryGuagua: false,
      pinnedThreads: [
        { id: "guagua", pinOrderKey: "g" },
        { id: "thread-b", pinOrderKey: "m" },
        { id: "thread-c", pinOrderKey: "t" },
      ],
    });

    expect(result.guaguaRepairOrderKey).toBeNull();
    expect(result.targetOrderKey).not.toBe("m");
    expect("g" < result.targetOrderKey! && result.targetOrderKey! < "t").toBe(true);
  });

  it("repairs Guagua ahead of historical threads with pinOrderKey <= guaguaKey", () => {
    const result = resolveGuaguaLockedPinOrder({
      operation: "pin",
      targetId: "thread-new",
      targetAlreadyPinned: false,
      targetCurrentOrderKey: null,
      requestedOrderKey: undefined,
      primaryGuagua: { id: "guagua", pinOrderKey: "m" },
      targetIsPrimaryGuagua: false,
      pinnedThreads: [
        { id: "guagua", pinOrderKey: "m" },
        { id: "legacy", pinOrderKey: "g" },
      ],
    });

    expect(result.guaguaRepairOrderKey).not.toBeNull();
    expect(result.guaguaRepairOrderKey! < "g").toBe(true);
    expect(result.guaguaRepairOrderKey! < result.targetOrderKey!).toBe(true);
    expect(result.targetOrderKey! < "g").toBe(true);
  });

  it("handles corrupt legacy keys without throwing and keeps Guagua strictly first", () => {
    const corruptCases: ReadonlyArray<string | null> = [null, "a", "a0", "0a", "aa"];
    for (const badKey of corruptCases) {
      const before = strictlyBeforePinOrderKey(badKey);
      expect(before.length).toBeGreaterThan(0);
      if (badKey !== null) {
        expect(before < badKey).toBe(true);
      }

      const resolved = resolveGuaguaLockedPinOrder({
        operation: "pin",
        targetId: "thread-new",
        targetAlreadyPinned: false,
        targetCurrentOrderKey: null,
        requestedOrderKey: badKey,
        primaryGuagua: { id: "guagua", pinOrderKey: badKey },
        targetIsPrimaryGuagua: false,
        pinnedThreads: [
          { id: "guagua", pinOrderKey: badKey },
          { id: "legacy", pinOrderKey: badKey === null ? "a0" : badKey },
        ],
      });
      const guaguaKey = resolved.guaguaRepairOrderKey ?? badKey!;
      expect(resolved.targetOrderKey).toBeTruthy();
      expect(guaguaKey < resolved.targetOrderKey!).toBe(true);
    }
  });

  it("keeps Guagua strictly first when re-pinned or dragged down", () => {
    const repin = resolveGuaguaLockedPinOrder({
      operation: "pin",
      targetId: "guagua",
      targetAlreadyPinned: false,
      targetCurrentOrderKey: null,
      requestedOrderKey: "z",
      primaryGuagua: null,
      targetIsPrimaryGuagua: true,
      pinnedThreads: [
        { id: "thread-a", pinOrderKey: "g" },
        { id: "thread-b", pinOrderKey: "m" },
      ],
    });
    expect(repin.targetOrderKey).toBe(pinOrderKeyBetween(null, "g"));
    expect(repin.targetOrderKey! < "g").toBe(true);

    const draggedDown = resolveGuaguaLockedPinOrder({
      operation: "reorder",
      targetId: "guagua",
      targetAlreadyPinned: true,
      targetCurrentOrderKey: "g",
      requestedOrderKey: "q",
      primaryGuagua: { id: "guagua", pinOrderKey: "g" },
      targetIsPrimaryGuagua: true,
      pinnedThreads: [
        { id: "guagua", pinOrderKey: "g" },
        { id: "thread-a", pinOrderKey: "m" },
        { id: "thread-b", pinOrderKey: "t" },
      ],
    });
    expect(draggedDown.targetOrderKey).not.toBe("g");
    expect(draggedDown.targetOrderKey! < "m").toBe(true);
  });

  it("generates strictly increasing valid spread keys after a floor key", () => {
    const keys = generateSpreadPinOrderKeysAfterFloor("g", 5, new Set(["q"]));
    expect(keys).toHaveLength(5);
    for (let i = 0; i < keys.length; i += 1) {
      expect(isValidPinOrderKey(keys[i]!)).toBe(true);
      expect(keys[i]! > "g").toBe(true);
      expect(keys[i]).not.toBe("q");
      if (i > 0) {
        expect(keys[i - 1]! < keys[i]!).toBe(true);
      }
    }
  });

  it("places a key after floor avoiding corrupt neighbor crashes", () => {
    const key = pinOrderKeyAfterFloor({
      floorKey: "0n",
      otherKeys: ["a0", "m"],
    });
    expect(isValidPinOrderKey(key)).toBe(true);
    expect("0n" < key && key < "a0").toBe(true);
  });
});
