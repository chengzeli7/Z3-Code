import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  IssueRef,
  IssueState,
  IssueTrackerKind,
  ProjectId,
} from "@t3tools/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";
import { useContext, useRef, useState } from "react";

import { readableFailure } from "~/components/pullRequest/pullRequestDetail.logic";
import { toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { issueEnvironment, refreshIssueLists } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  beginOptimisticIssueState,
  linearTeamStatesKey,
  optimisticIssueStateKey,
  rollbackOptimisticIssueState,
  settleOptimisticIssueStateSuccess,
  type OptimisticIssueStateOverride,
  type OptimisticIssueStateTarget,
} from "./linearOptimisticState.logic";

export const optimisticIssueStateOverridesAtom = Atom.make<
  ReadonlyMap<string, OptimisticIssueStateOverride>
>(new Map()).pipe(Atom.keepAlive);

export const linearTeamWorkflowStatesAtom = Atom.make<
  ReadonlyMap<string, ReadonlyArray<IssueState>>
>(new Map()).pipe(Atom.keepAlive);

let nextWriteToken = 1;

function sameWorkflowStates(
  left: ReadonlyArray<IssueState> | undefined,
  right: ReadonlyArray<IssueState>,
): boolean {
  if (left === undefined || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.name !== b.name ||
      a.category !== b.category ||
      a.workflowType !== b.workflowType ||
      a.closeReason !== b.closeReason
    ) {
      return false;
    }
  }
  return true;
}

export function recordLinearTeamWorkflowStates(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  scope: { readonly host?: string | undefined; readonly scope: string },
  states: ReadonlyArray<IssueState>,
) {
  if (states.length === 0) return;
  const key = linearTeamStatesKey(environmentId, scope);
  const current = registry.get(linearTeamWorkflowStatesAtom);
  if (sameWorkflowStates(current.get(key), states)) return;
  const next = new Map(current);
  next.set(key, states);
  registry.set(linearTeamWorkflowStatesAtom, next);
}

export function useOptimisticIssueStateOverride(
  environmentId: EnvironmentId,
  target: OptimisticIssueStateTarget,
): OptimisticIssueStateOverride | null {
  const key = optimisticIssueStateKey(environmentId, target);
  return useAtomValue(optimisticIssueStateOverridesAtom, (overrides) => overrides.get(key) ?? null);
}

const EMPTY_LOADING_KEYS: ReadonlySet<string> = new Set();

export interface LinearWorkflowScopeRef {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly tracker: IssueTrackerKind;
  readonly host: string;
  readonly scope: string;
}

async function fetchTeamWorkflowStates(
  registry: AtomRegistry.AtomRegistry,
  scope: LinearWorkflowScopeRef,
  fallbackEntry?: EnvironmentIssueEntry,
): Promise<void> {
  const candidatesResult = await executeAtomQuery(
    registry,
    issueEnvironment.candidates({
      environmentId: scope.environmentId,
      input: {
        projectId: scope.projectId,
        tracker: scope.tracker,
        host: scope.host,
        scope: scope.scope,
      },
    }),
    { reportFailure: false },
  );
  if (
    candidatesResult._tag === "Success" &&
    candidatesResult.value.states &&
    candidatesResult.value.states.length > 0
  ) {
    recordLinearTeamWorkflowStates(
      registry,
      scope.environmentId,
      scope,
      candidatesResult.value.states,
    );
    return;
  }
  if (fallbackEntry === undefined) return;
  const detailResult = await executeAtomQuery(
    registry,
    issueEnvironment.detail({
      environmentId: fallbackEntry.environmentId,
      input: {
        projectId: fallbackEntry.projectId,
        tracker: fallbackEntry.tracker,
        host: fallbackEntry.host,
        scope: fallbackEntry.scope,
        key: fallbackEntry.key,
      },
    }),
    { reportFailure: false },
  );
  if (detailResult._tag === "Success" && detailResult.value.states.length > 0) {
    recordLinearTeamWorkflowStates(registry, scope.environmentId, scope, detailResult.value.states);
  }
}

export function useLinearTeamWorkflowStates() {
  const registry = useContext(RegistryContext);
  const teamWorkflowStates = useAtomValue(linearTeamWorkflowStatesAtom);
  const [loadingTeamKeys, setLoadingTeamKeys] = useState<ReadonlySet<string>>(EMPTY_LOADING_KEYS);
  const inFlightRef = useRef(new Set<string>());
  const prewarmedRef = useRef(new Set<string>());

  const loadTeamStates = useStableCallback(
    async (scope: LinearWorkflowScopeRef, fallbackEntry?: EnvironmentIssueEntry) => {
      const teamKey = linearTeamStatesKey(scope.environmentId, scope);
      if (
        registry.get(linearTeamWorkflowStatesAtom).has(teamKey) ||
        inFlightRef.current.has(teamKey)
      ) {
        return;
      }
      inFlightRef.current.add(teamKey);
      setLoadingTeamKeys((current) => {
        if (current.has(teamKey)) return current;
        const next = new Set(current);
        next.add(teamKey);
        return next;
      });
      await fetchTeamWorkflowStates(registry, scope, fallbackEntry).catch(() => undefined);
      inFlightRef.current.delete(teamKey);
      setLoadingTeamKeys((current) => {
        if (!current.has(teamKey)) return current;
        const next = new Set(current);
        next.delete(teamKey);
        return next;
      });
    },
  );

  const prewarmTeamScopes = useStableCallback((scopes: ReadonlyArray<LinearWorkflowScopeRef>) => {
    for (const scope of scopes) {
      const teamKey = linearTeamStatesKey(scope.environmentId, scope);
      if (
        prewarmedRef.current.has(teamKey) ||
        registry.get(linearTeamWorkflowStatesAtom).has(teamKey)
      ) {
        continue;
      }
      prewarmedRef.current.add(teamKey);
      void loadTeamStates(scope);
    }
  });

  return { teamWorkflowStates, loadingTeamKeys, loadTeamStates, prewarmTeamScopes };
}

export function useOptimisticIssueStateChange() {
  const registry = useContext(RegistryContext);
  const setState = useAtomCommand(issueEnvironment.setState, { reportFailure: false });

  return async (input: {
    readonly environmentId: EnvironmentId;
    readonly reference: IssueRef;
    readonly currentState: IssueState;
    readonly nextState: IssueState;
    readonly entrySnapshot?: EnvironmentIssueEntry | undefined;
  }): Promise<boolean> => {
    if (input.currentState.name === input.nextState.name) return true;
    const key = optimisticIssueStateKey(input.environmentId, input.reference);
    const token = nextWriteToken;
    nextWriteToken += 1;

    registry.set(
      optimisticIssueStateOverridesAtom,
      beginOptimisticIssueState(
        registry.get(optimisticIssueStateOverridesAtom),
        key,
        input.nextState,
        token,
        input.entrySnapshot,
      ),
    );

    const result = await setState({
      environmentId: input.environmentId,
      input: {
        ...input.reference,
        state: input.nextState.name,
      },
    });

    if (result._tag === "Failure") {
      registry.set(
        optimisticIssueStateOverridesAtom,
        rollbackOptimisticIssueState(registry.get(optimisticIssueStateOverridesAtom), key, token),
      );
      toastManager.add({
        type: "error",
        title: m(msg("The state could not be changed")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("The tracker refused it.")),
        ),
      });
      return false;
    }

    registry.set(
      optimisticIssueStateOverridesAtom,
      settleOptimisticIssueStateSuccess(
        registry.get(optimisticIssueStateOverridesAtom),
        key,
        token,
      ),
    );
    refreshIssueLists(input.environmentId);
    return true;
  };
}
