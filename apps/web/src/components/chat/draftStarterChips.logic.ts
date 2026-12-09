import { msg, type Msg } from "gt-react";

export type DraftStarterChipId = "architecture" | "branch-fix" | "diff-pr-checks";

export interface DraftStarterChip {
  readonly id: DraftStarterChipId;
  readonly label: string | Msg;
  readonly prompt: string | Msg;
}

export const DRAFT_STARTER_CHIPS: ReadonlyArray<DraftStarterChip> = [
  {
    id: "architecture",
    label: msg("Map out project architecture"),
    prompt: msg(
      "Summarize this repository's core architecture, key entry points, and how data flows between main modules.",
    ),
  },
  {
    id: "branch-fix",
    label: msg("Investigate & fix on a branch"),
    prompt: msg(
      "Inspect the repository and help me reproduce, diagnose, and fix an issue on an isolated branch: ",
    ),
  },
  {
    id: "diff-pr-checks",
    label: msg("Review current diff & PR checks"),
    prompt: msg(
      "Inspect the current branch's git diff, summarize key changes and potential risks, and check whether tests or PR checks need attention.",
    ),
  },
];

export function shouldShowDraftStarterChips(input: {
  readonly isDraftHeroState: boolean;
  readonly hasProject: boolean;
  readonly isScratchProject: boolean;
  readonly isTriageDraft: boolean;
  readonly hasDraftContent: boolean;
}): boolean {
  return (
    input.isDraftHeroState &&
    input.hasProject &&
    !input.isScratchProject &&
    !input.isTriageDraft &&
    !input.hasDraftContent
  );
}
