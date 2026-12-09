import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { buildNewThreadHandoffDraft } from "@t3tools/client-runtime/state/long-thread-handoff";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";

export async function openHandoffNewThread(input: {
  readonly handleNewThread: NewThreadHandler;
  readonly sourceThread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    readonly settledAt: string | null;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  };
  readonly summary: string;
  readonly followUpDraft?: string | null | undefined;
  readonly modelSelectionOverride?: ModelSelection | null | undefined;
  readonly runtimeModeOverride?: RuntimeMode | null | undefined;
  readonly interactionModeOverride?: ProviderInteractionMode | null | undefined;
}): Promise<{ readonly fellBackToRoot: boolean } | null> {
  const { sourceThread } = input;
  const prompt = buildNewThreadHandoffDraft({
    sourceThreadId: sourceThread.id,
    sourceThreadTitle: sourceThread.title,
    summary: input.summary,
    followUpDraft: input.followUpDraft,
  });
  // Settled threads may have had their worktree removed; fall back to the project root.
  const fellBackToRoot = sourceThread.worktreePath !== null && sourceThread.settledAt !== null;
  const workspaceOptions =
    sourceThread.worktreePath !== null && !fellBackToRoot
      ? {
          branch: sourceThread.branch,
          worktreePath: sourceThread.worktreePath,
          envMode: "worktree" as const,
        }
      : {
          branch: fellBackToRoot ? null : sourceThread.branch,
          worktreePath: null,
          envMode: "local" as const,
        };
  const created = await input.handleNewThread(
    scopeProjectRef(sourceThread.environmentId, sourceThread.projectId),
    {
      ...workspaceOptions,
      prompt,
    },
  );
  if (created === null) return null;
  const draftStore = useComposerDraftStore.getState();
  const modelSelection = input.modelSelectionOverride ?? sourceThread.modelSelection;
  draftStore.setModelSelection(created.draftId, modelSelection, { replaceOptions: true });
  draftStore.setRuntimeMode(created.draftId, input.runtimeModeOverride ?? sourceThread.runtimeMode);
  draftStore.setInteractionMode(
    created.draftId,
    input.interactionModeOverride ?? sourceThread.interactionMode,
  );
  return { fellBackToRoot };
}
