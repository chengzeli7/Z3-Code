import {
  isLongThreadHandoffAutoOfferSuppressedForProject,
  type LongThreadHandoffProject,
} from "@t3tools/client-runtime/state/long-thread-handoff";

/**
 * Enables the right-hand Guagua activity rail and hides noisy background relay turns strictly on
 * the front-desk manager thread inside the Ze Dot project (matching pinned threads or titles
 * containing "呱呱" or legacy "总管"), so normal coding projects stay untouched.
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
  if (input.thread.pinnedAt != null) return true;
  const title = input.thread.title ?? "";
  return title.includes("呱呱") || title.includes("总管");
}
