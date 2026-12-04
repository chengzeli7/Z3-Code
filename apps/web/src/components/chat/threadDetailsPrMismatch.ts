import { findProjectForChangeRequest } from "@t3tools/client-runtime/change-request-links";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";
import type { PullRequestState, ThreadPullRequestLink, VcsRef } from "@t3tools/contracts";

import { resolveBranchSelectionTarget } from "../BranchToolbar.logic";

interface PullRequestCheckoutMismatch {
  readonly checkoutBranch: string;
  readonly prHeadBranch: string;
}

export interface PullRequestWorktreeTarget {
  readonly branch: string;
  readonly worktreePath: string;
  readonly nextWorktreePath: string | null;
}

export interface ThreadPrCheckoutContext {
  readonly checkoutBranch: string | null;
  readonly checkoutCwd: string;
  readonly projectCwd: string;
  readonly projectCheckoutRoot?: string | undefined;
  readonly activeWorktreePath: string | null;
  readonly canOperateThread: boolean;
  readonly isWorktreeChangeBlocked: boolean;
  readonly onSwitchToWorktree: (target: PullRequestWorktreeTarget) => Promise<boolean>;
}

export function isPullRequestSameRepository(
  project: Pick<EnvironmentProject, "repositoryIdentity"> | null,
  prUrl: string | null | undefined,
): boolean {
  if (!prUrl) return true;
  const parsed = sourceControlClients.parseChangeRequestUrl(prUrl)?.link;
  return (
    parsed !== undefined &&
    project !== null &&
    findProjectForChangeRequest([project], parsed) !== undefined
  );
}

export function resolvePullRequestCheckoutMismatch(input: {
  checkoutBranch: string | null | undefined;
  prHeadBranch: string | null | undefined;
  prState: PullRequestState | null | undefined;
  sameRepository: boolean;
}): PullRequestCheckoutMismatch | null {
  const { checkoutBranch, prHeadBranch, prState, sameRepository } = input;
  if (!sameRepository || prState !== "open" || !checkoutBranch || !prHeadBranch) return null;
  return checkoutBranch === prHeadBranch ? null : { checkoutBranch, prHeadBranch };
}

export function resolveThreadPullRequestCheckoutMismatch(input: {
  checkoutBranch: string | null | undefined;
  links: ReadonlyArray<ThreadPullRequestLink>;
  project: Pick<EnvironmentProject, "repositoryIdentity"> | null;
}): PullRequestCheckoutMismatch | null {
  const currentLink = resolveThreadCurrentPullRequestLink(input.links);
  if (!currentLink?.snapshot) return null;
  return resolvePullRequestCheckoutMismatch({
    checkoutBranch: input.checkoutBranch,
    prHeadBranch: currentLink.snapshot.headBranch,
    prState: currentLink.snapshot.state,
    sameRepository: isPullRequestSameRepository(input.project, currentLink.url),
  });
}

export function resolvePullRequestWorktreeTarget(input: {
  refs: ReadonlyArray<VcsRef>;
  prHeadBranch: string;
  activeProjectCwd: string;
  activeProjectCheckoutRoot?: string | undefined;
  activeWorktreePath: string | null;
}): PullRequestWorktreeTarget | null {
  const matchingRef = input.refs.find(
    (ref) => !ref.isRemote && ref.name === input.prHeadBranch && ref.worktreePath !== null,
  );
  if (!matchingRef || matchingRef.worktreePath === null) return null;
  const target = resolveBranchSelectionTarget({
    activeProjectCwd: input.activeProjectCwd,
    activeProjectCheckoutRoot: input.activeProjectCheckoutRoot,
    activeWorktreePath: input.activeWorktreePath,
    refName: matchingRef,
  });
  return target.staysInActiveCheckout
    ? null
    : {
        branch: matchingRef.name,
        worktreePath: matchingRef.worktreePath,
        nextWorktreePath: target.nextWorktreePath,
      };
}
