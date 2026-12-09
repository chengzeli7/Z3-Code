import {
  isLongThreadHandoffAutoOfferSuppressedForProject,
  type LongThreadHandoffProject,
} from "@t3tools/client-runtime/state/long-thread-handoff";

/**
 * Enables the right-hand Guagua activity rail strictly on the pinned front-desk Guagua / manager
 * thread inside the Z3 Dot (or legacy Ze Dot) project so unpinned troubleshooting or scheduled
 * handoff threads whose titles happen to contain "呱呱" or "总管" never activate the rail.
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
  if (typeof input.thread.pinnedAt !== "string" || input.thread.pinnedAt.trim().length === 0) {
    return false;
  }
  const title = input.thread.title ?? "";
  return title.includes("呱呱") || title.includes("总管");
}
