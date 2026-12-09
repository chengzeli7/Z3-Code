import { describe, expect, it } from "vite-plus/test";

import { DRAFT_STARTER_CHIPS, shouldShowDraftStarterChips } from "./draftStarterChips.logic";

describe("draftStarterChips", () => {
  it("exposes three practical starter chips", () => {
    expect(DRAFT_STARTER_CHIPS.map((chip) => chip.id)).toEqual([
      "architecture",
      "branch-fix",
      "diff-pr-checks",
    ]);
  });

  it("shows chips only on an empty hero draft for a non-scratch project", () => {
    expect(
      shouldShowDraftStarterChips({
        isDraftHeroState: true,
        hasProject: true,
        isScratchProject: false,
        isTriageDraft: false,
        hasDraftContent: false,
      }),
    ).toBe(true);

    expect(
      shouldShowDraftStarterChips({
        isDraftHeroState: true,
        hasProject: true,
        isScratchProject: false,
        isTriageDraft: false,
        hasDraftContent: true,
      }),
    ).toBe(false);

    expect(
      shouldShowDraftStarterChips({
        isDraftHeroState: true,
        hasProject: true,
        isScratchProject: true,
        isTriageDraft: false,
        hasDraftContent: false,
      }),
    ).toBe(false);

    expect(
      shouldShowDraftStarterChips({
        isDraftHeroState: false,
        hasProject: true,
        isScratchProject: false,
        isTriageDraft: false,
        hasDraftContent: false,
      }),
    ).toBe(false);
  });
});
