import { describe, expect, it } from "vite-plus/test";
import { mergeLiveAndExitingItems, type GuaguaExitingCardEntry } from "./guaguaCardExit.logic";

interface TestCard {
  readonly key: string;
  readonly label: string;
}

describe("mergeLiveAndExitingItems", () => {
  const cardA: TestCard = { key: "a", label: "Card A" };
  const cardB: TestCard = { key: "b", label: "Card B" };
  const cardC: TestCard = { key: "c", label: "Card C" };

  it("keeps a card anchored in place while fading and collapsing even after removal from live items", () => {
    const exiting = new Map<string, GuaguaExitingCardEntry<TestCard>>([
      ["b", { item: cardB, index: 1, phase: "fading" }],
    ]);

    expect(mergeLiveAndExitingItems([cardA, cardC], exiting, new Set())).toEqual([
      { item: cardA, exitPhase: null },
      { item: cardB, exitPhase: "fading" },
      { item: cardC, exitPhase: null },
    ]);

    exiting.set("b", { item: cardB, index: 1, phase: "collapsing" });
    expect(mergeLiveAndExitingItems([cardA, cardC], exiting, new Set())).toEqual([
      { item: cardA, exitPhase: null },
      { item: cardB, exitPhase: "collapsing" },
      { item: cardC, exitPhase: null },
    ]);
  });

  it("supports rapid consecutive exits on multiple cards without reordering", () => {
    const exiting = new Map<string, GuaguaExitingCardEntry<TestCard>>([
      ["a", { item: cardA, index: 0, phase: "collapsing" }],
      ["c", { item: cardC, index: 2, phase: "fading" }],
    ]);

    expect(mergeLiveAndExitingItems([cardB], exiting, new Set())).toEqual([
      { item: cardA, exitPhase: "collapsing" },
      { item: cardB, exitPhase: null },
      { item: cardC, exitPhase: "fading" },
    ]);
  });

  it("hides settled cards waiting for snapshot refresh while keeping active cards interactive", () => {
    expect(mergeLiveAndExitingItems([cardA, cardB, cardC], new Map(), new Set(["a"]))).toEqual([
      { item: cardB, exitPhase: null },
      { item: cardC, exitPhase: null },
    ]);
  });
});
