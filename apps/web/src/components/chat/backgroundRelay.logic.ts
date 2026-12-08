import {
  isLongThreadHandoffAutoOfferSuppressedForProject,
  type LongThreadHandoffProject,
} from "@t3tools/client-runtime/state/long-thread-handoff";

/**
 * Enables the right-hand Guagua activity rail strictly on the front-desk Guagua / legacy manager
 * thread inside the Ze Dot project (requiring explicit "呱呱" or "总管" title match so ordinary
 * pinned threads inside Ze Dot never activate the rail by mistake).
 */
export function isBackgroundRelayEnabledForThread(input: {
  readonly embedded: boolean;
  readonly isServerThread: boolean;
  readonly isSubagentConversation: boolean;
  readonly project: LongThreadHandoffProject | null | undefined;
  readonly thread:
    | {
        readonly title?: string | null | undefined;
        readonly pinnedAt?: string | null | undefined;
      }
    | null
    | undefined;
}): boolean {
  if (input.embedded || !input.isServerThread || input.isSubagentConversation) return false;
  if (!isLongThreadHandoffAutoOfferSuppressedForProject(input.project)) return false;
  if (input.thread == null) return false;
  const title = input.thread.title ?? "";
  return title.includes("呱呱") || title.includes("总管");
}
