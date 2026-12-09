import { useGT, useMessages } from "gt-react";
import { CompassIcon, GitBranchIcon } from "lucide-react";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";

import { Button } from "../ui/button";
import { DRAFT_STARTER_CHIPS, type DraftStarterChipId } from "./draftStarterChips.logic";

function StarterChipIcon({ id }: { readonly id: DraftStarterChipId }) {
  switch (id) {
    case "architecture":
      return <CompassIcon aria-hidden className="size-3.5" />;
    case "branch-fix":
      return <GitBranchIcon aria-hidden className="size-3.5" />;
    case "diff-pr-checks":
      return <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />;
  }
}

export function DraftStarterChips({
  onSelectPrompt,
}: {
  readonly onSelectPrompt: (prompt: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();

  return (
    <div
      role="group"
      aria-label={gt`Starter prompts`}
      data-draft-starter-chips=""
      className="pointer-events-auto flex flex-wrap items-center justify-center gap-2"
    >
      {DRAFT_STARTER_CHIPS.map((chip) => {
        const label = messages(chip.label);
        const prompt = messages(chip.prompt);
        return (
          <Button
            key={chip.id}
            size="sm-pill"
            variant="outline"
            onClick={() => onSelectPrompt(prompt)}
          >
            <StarterChipIcon id={chip.id} />
            {label}
          </Button>
        );
      })}
    </div>
  );
}
