import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ScopedProjectRef,
} from "@t3tools/contracts";
import type { ComposerThreadDraftState, DraftThreadEnvMode } from "../composerDraftStore";

type ComposerModelSelectionState = Pick<
  ComposerThreadDraftState,
  "activeProvider" | "modelSelectionByProvider" | "modelSelectionExplicit"
>;

interface ThreadContextLike {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}

interface NewThreadHandler {
  (
    projectRef: ScopedProjectRef,
    options?: {
      branch?: string | null;
      worktreePath?: string | null;
      envMode?: DraftThreadEnvMode;
      startFromOrigin?: boolean;
    },
  ): Promise<unknown>;
}

export interface ChatThreadActionContext {
  readonly activeDraftThread: ThreadContextLike | null;
  readonly activeThread: ThreadContextLike | undefined;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly handleNewThread: NewThreadHandler;
}

export function resolveNewDraftStartFromOrigin(input: {
  envMode: DraftThreadEnvMode;
  newWorktreesStartFromOrigin: boolean;
}): boolean {
  return input.envMode === "worktree" && input.newWorktreesStartFromOrigin;
}

export function resolveNewThreadModelSelectionOverride(input: {
  readonly projectDefaultSelection: ModelSelection | null;
  readonly carrySelection: ModelSelection | null;
  readonly carrySourceDraftId: string | null;
  readonly destinationDraftId: string;
}): ModelSelection | null {
  return (
    input.projectDefaultSelection ??
    (input.carrySourceDraftId === input.destinationDraftId ? null : input.carrySelection)
  );
}

export function hasExplicitComposerModelSelection(
  draft: ComposerModelSelectionState | null | undefined,
): boolean {
  const activeProvider = draft?.activeProvider;
  return (
    draft?.modelSelectionExplicit === true &&
    activeProvider !== null &&
    activeProvider !== undefined &&
    draft.modelSelectionByProvider[activeProvider] !== undefined
  );
}

export function threadHasStarted(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "itemCount" | "runtime"> | null | undefined,
): boolean {
  return Boolean(thread && (thread.latestRun !== null || thread.itemCount > 0 || thread.runtime));
}

/**
 * A draft is seeded from sticky state, project defaults, prompt links, or a carried selection.
 * That seed is what an unstarted thread sends; once the thread has started, its own selection
 * wins unless the user picked a model or traits for it.
 */
export function draftModelSelectionApplies(
  draft: Pick<ComposerThreadDraftState, "modelSelectionExplicit"> | null | undefined,
  threadStarted: boolean,
): boolean {
  return !threadStarted || draft?.modelSelectionExplicit === true;
}

export function resolveThreadActionProjectRef(
  context: ChatThreadActionContext,
): ScopedProjectRef | null {
  if (context.activeThread) {
    return scopeProjectRef(context.activeThread.environmentId, context.activeThread.projectId);
  }
  if (context.activeDraftThread) {
    return scopeProjectRef(
      context.activeDraftThread.environmentId,
      context.activeDraftThread.projectId,
    );
  }
  return context.defaultProjectRef;
}

export async function startNewThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  const projectRef = resolveThreadActionProjectRef(context);
  if (!projectRef) {
    return false;
  }

  await context.handleNewThread(projectRef);
  return true;
}

export interface ScopedProjectGroupLike {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
}

export interface ContextualNewThreadTargetInput {
  readonly activeDraftThread: ThreadContextLike | null;
  readonly activeThread: ThreadContextLike | undefined;
  readonly projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id" | "archivedAt">>;
  readonly scopedProjectGroups?: ReadonlyArray<ScopedProjectGroupLike>;
}

/**
 * Resolves the direct target project for New Thread:
 * 1. The active thread or draft's project (when still unarchived).
 * 2. The single active sidebar project filter (when no live thread project applies).
 * 3. Otherwise `null`, letting the caller start a thread without a project.
 */
export function resolveContextualNewThreadProjectRef(
  input: ContextualNewThreadTargetInput,
): ScopedProjectRef | null {
  const findLiveProject = (environmentId: EnvironmentId, projectId: ProjectId) =>
    input.projects.find(
      (candidate) =>
        candidate.environmentId === environmentId &&
        candidate.id === projectId &&
        candidate.archivedAt == null,
    );

  const viewed = input.activeThread ?? input.activeDraftThread;
  if (viewed) {
    const project = findLiveProject(viewed.environmentId, viewed.projectId);
    if (project) {
      return scopeProjectRef(project.environmentId, project.id);
    }
  }

  const scopedGroups = input.scopedProjectGroups ?? [];
  if (scopedGroups.length === 1) {
    const group = scopedGroups[0]!;
    const primary = findLiveProject(group.environmentId, group.id);
    if (primary) {
      return scopeProjectRef(primary.environmentId, primary.id);
    }
    for (const memberRef of group.memberProjectRefs) {
      const member = findLiveProject(memberRef.environmentId, memberRef.projectId);
      if (member) {
        return scopeProjectRef(member.environmentId, member.id);
      }
    }
  }

  return null;
}

export interface ContextualNewThreadActionContext extends ContextualNewThreadTargetInput {
  readonly preferredEnvironmentId?: EnvironmentId | null;
  readonly handleNewThread: NewThreadHandler;
  readonly resolveScratchEnvironmentId: (fallback: EnvironmentId | null) => EnvironmentId | null;
  readonly startScratchThread: (environmentId: EnvironmentId) => Promise<unknown>;
}

export async function startContextualNewThread(
  context: ContextualNewThreadActionContext,
): Promise<boolean> {
  const projectRef = resolveContextualNewThreadProjectRef(context);
  if (projectRef) {
    await context.handleNewThread(projectRef);
    return true;
  }

  const scratchEnvironmentId = context.resolveScratchEnvironmentId(
    context.activeThread?.environmentId ??
      context.activeDraftThread?.environmentId ??
      context.preferredEnvironmentId ??
      null,
  );
  if (scratchEnvironmentId !== null) {
    await context.startScratchThread(scratchEnvironmentId);
    return true;
  }

  return false;
}
