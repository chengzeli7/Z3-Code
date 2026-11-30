import type { LongThreadHandoffState } from "@t3tools/client-runtime/state/long-thread-handoff";
import type { RunId } from "@t3tools/contracts";
import { msg } from "gt-react";
import { ArrowUpRightIcon, FileTextIcon } from "lucide-react";

import { m, type MessageResolver } from "../../i18n/messages";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function longThreadHandoffBannerItem(
  input: {
    readonly state: LongThreadHandoffState;
    readonly summarizeDisabled: boolean;
    readonly continueDisabled: boolean;
    readonly onSummarize: () => void;
    readonly onContinueInNewThread: (assistantItemId: string, runId: RunId) => void;
    readonly onDismissOffer: (milestone: number) => void;
    readonly onDismissReady: (runId: RunId) => void;
  },
  resolve: MessageResolver = m,
): ComposerBannerStackItem | null {
  const { state } = input;
  if (state.kind === "none") return null;

  if (state.kind === "summarizing") {
    return {
      id: "long-thread-handoff",
      variant: "info",
      icon: <FileTextIcon />,
      title: resolve(msg("Summarizing thread for handoff…")),
      description: resolve(msg("Continue in a fresh thread as soon as the summary finishes.")),
    };
  }

  if (state.kind === "ready") {
    return {
      id: "long-thread-handoff",
      variant: "info",
      icon: <ArrowUpRightIcon />,
      title: resolve(msg("Handoff summary is ready")),
      description: resolve(msg("Open a fresh thread with this summary pre-filled.")),
      actions: (
        <Button
          size="xs"
          variant="default"
          disabled={input.continueDisabled}
          onClick={() => input.onContinueInNewThread(state.assistantItemId, state.runId)}
        >
          {resolve(msg("Continue in new thread"))}
        </Button>
      ),
      dismissLabel: resolve(msg("Dismiss handoff summary")),
      onDismiss: () => input.onDismissReady(state.runId),
    };
  }

  return {
    id: "long-thread-handoff",
    variant: "info",
    icon: <ArrowUpRightIcon />,
    title: resolve(msg("This thread has reached {count} turns", { count: state.turnCount })),
    description: resolve(msg("Summarize and continue in a fresh thread to keep context sharp.")),
    actions: (
      <Button
        size="xs"
        variant="outline"
        disabled={input.summarizeDisabled}
        onClick={input.onSummarize}
      >
        {resolve(msg("Summarize for new thread"))}
      </Button>
    ),
    dismissLabel: resolve(msg("Keep going here")),
    onDismiss: () => input.onDismissOffer(state.milestone),
  };
}
