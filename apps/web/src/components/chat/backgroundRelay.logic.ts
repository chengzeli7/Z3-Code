import {
  isGuaguaManagerThread,
  type GuaguaManagerIdentity,
  type GuaguaProjectLike,
  type GuaguaThreadLike,
} from "@t3tools/shared/guaguaManagerThread";

/**
 * Enables the right-hand Guagua activity rail strictly on the pinned front-desk Guagua / manager
 * thread inside the Z3 Dot (or legacy Ze Dot) project so unpinned troubleshooting or scheduled
 * handoff threads whose titles happen to contain "呱呱" or "总管" never activate the rail.
 */
export function isBackgroundRelayEnabledForThread(input: {
  readonly embedded: boolean;
  readonly isServerThread: boolean;
  readonly isSubagentConversation: boolean;
  readonly project: GuaguaProjectLike | null | undefined;
  readonly thread: GuaguaThreadLike | null | undefined;
  readonly managerIdentity?: GuaguaManagerIdentity | null | undefined;
}): boolean {
  if (input.embedded || !input.isServerThread || input.isSubagentConversation) return false;
  return isGuaguaManagerThread({
    project: input.project,
    thread: input.thread,
    managerIdentity: input.managerIdentity,
  });
}
