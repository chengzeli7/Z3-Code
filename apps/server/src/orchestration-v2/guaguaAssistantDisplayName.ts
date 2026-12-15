import {
  CommandId,
  normalizeGuaguaCustomName,
  type OrchestrationV2AppThread,
  type ThreadId,
} from "@t3tools/contracts";
import type { AssistantDisplayNameContext } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  isGuaguaControlProject,
  isGuaguaManagerThread,
  type GuaguaManagerIdentity,
  type GuaguaProjectLike,
} from "@t3tools/shared/guaguaManagerThread";
import * as Effect from "effect/Effect";

import type { GuaguaManagerRoleResolver } from "./guaguaManagerRole.ts";

export const DEFAULT_GUAGUA_MANAGER_TITLE = "呱呱";

export function resolveGuaguaManagerThreadTitle(
  customName: string | null | undefined,
  fallbackTitle: string = DEFAULT_GUAGUA_MANAGER_TITLE,
): string {
  return normalizeGuaguaCustomName(customName) ?? fallbackTitle;
}

export const syncGuaguaManagerThreadTitle = Effect.fn(
  "guaguaAssistantDisplayName.syncGuaguaManagerThreadTitle",
)(function* <E1, E2, E3>(input: {
  readonly customName: string | null;
  readonly fallbackTitle?: string;
  readonly commandId: CommandId;
  readonly resolveManagerIdentity: () => Effect.Effect<
    { readonly threadId: ThreadId } | undefined,
    E1
  >;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<{ readonly title: string; readonly archivedAt: unknown } | null, E2>;
  readonly dispatchTitleUpdate: (update: {
    readonly type: "thread.metadata.update";
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly title: string;
  }) => Effect.Effect<unknown, E3>;
}) {
  const identity = yield* input
    .resolveManagerIdentity()
    .pipe(Effect.orElseSucceed(() => undefined));
  if (identity === undefined) return false;
  const thread = yield* input
    .getThreadShell(identity.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  if (thread === null || thread.archivedAt != null) return false;
  const nextTitle = resolveGuaguaManagerThreadTitle(input.customName, input.fallbackTitle);
  if (thread.title === nextTitle) return false;
  yield* input
    .dispatchTitleUpdate({
      type: "thread.metadata.update",
      commandId: input.commandId,
      threadId: identity.threadId,
      title: nextTitle,
    })
    .pipe(Effect.ignoreCause({ log: true }));
  return true;
});

export function resolveTurnAssistantDisplayName(input: {
  readonly customName: string | null | undefined;
  readonly previouslyInjectedName?: string | null | undefined;
  readonly appThread: Pick<
    OrchestrationV2AppThread,
    | "id"
    | "projectId"
    | "title"
    | "pinnedAt"
    | "archivedAt"
    | "lineage"
    | "delegatedFrom"
    | "createdBy"
    | "creationSource"
    | "originScheduledTaskId"
    | "workflowRun"
  >;
  readonly threadProject: GuaguaProjectLike | null | undefined;
  readonly managerIdentity: GuaguaManagerIdentity | null | undefined;
  readonly managerThreadTitle?: string | null | undefined;
  readonly senderThreadId?: ThreadId | undefined;
}): {
  readonly context: AssistantDisplayNameContext | undefined;
  readonly nextInjectedName: string | null;
} {
  const normalized = normalizeGuaguaCustomName(input.customName);
  const hadPrevious =
    typeof input.previouslyInjectedName === "string" &&
    input.previouslyInjectedName.trim().length > 0;
  if (normalized === null && !hadPrevious) {
    return { context: undefined, nextInjectedName: null };
  }

  const isManager = isGuaguaManagerThread({
    project: input.threadProject,
    thread: input.appThread,
    managerIdentity: input.managerIdentity,
  });
  if (isManager) {
    if (normalized !== null) {
      return {
        context: { name: normalized, role: "manager" },
        nextInjectedName: normalized,
      };
    }
    const resetTitle = input.appThread.title === "Guagua" ? "Guagua" : DEFAULT_GUAGUA_MANAGER_TITLE;
    return {
      context: { name: resetTitle, role: "manager" },
      nextInjectedName: null,
    };
  }

  const managerThreadId = input.managerIdentity?.threadId?.trim() || null;
  const isDispatchedByManager =
    managerThreadId !== null &&
    (input.appThread.lineage.parentThreadId === managerThreadId ||
      input.appThread.delegatedFrom?.threadId === managerThreadId ||
      input.senderThreadId === managerThreadId);

  if (!isDispatchedByManager) {
    return { context: undefined, nextInjectedName: null };
  }

  if (normalized !== null) {
    return {
      context: { name: normalized, role: "delegated" },
      nextInjectedName: normalized,
    };
  }
  const resetTitle =
    input.managerThreadTitle === "Guagua" ? "Guagua" : DEFAULT_GUAGUA_MANAGER_TITLE;
  return {
    context: { name: resetTitle, role: "delegated" },
    nextInjectedName: null,
  };
}

export const resolveControlProjectManagerIdentity = Effect.fn(
  "guaguaAssistantDisplayName.resolveControlProjectManagerIdentity",
)(function* (input: {
  readonly projects: ReadonlyArray<GuaguaProjectLike>;
  readonly guaguaRole: GuaguaManagerRoleResolver;
}) {
  for (const project of input.projects) {
    if (!isGuaguaControlProject(project)) continue;
    const identity = yield* input.guaguaRole
      .resolveManagerIdentity({ project })
      .pipe(Effect.orElseSucceed(() => null));
    if (identity?.projectId && identity.threadId) {
      return identity;
    }
  }
  return null;
});
