import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  SourceControlProviderKind,
  type ThreadPullRequestLink,
  type VcsRef,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isPullRequestSameRepository,
  resolvePullRequestCheckoutMismatch,
  resolvePullRequestWorktreeTarget,
  resolveThreadPullRequestCheckoutMismatch,
} from "./threadDetailsPrMismatch";

const project = {
  repositoryIdentity: {
    canonicalKey: "github.com/owner/repo",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/owner/repo.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "owner/repo",
  },
} satisfies Pick<EnvironmentProject, "repositoryIdentity">;

const link: ThreadPullRequestLink = {
  host: "github.com",
  repository: "owner/repo",
  number: 12,
  url: "https://github.com/owner/repo/pull/12",
  source: "manual",
  linkedAt: "2026-12-04T00:00:00.000Z",
  snapshot: {
    state: "open",
    title: "Feature",
    headBranch: "feature/foo",
    baseBranch: "main",
    isDraft: false,
    updatedAt: null,
    syncedAt: "2026-12-04T00:00:00.000Z",
  },
  stack: null,
};

describe("pull request checkout mismatch", () => {
  it("keys repository matching on the PR URL and the thread's project", () => {
    expect(isPullRequestSameRepository(project, link.url)).toBe(true);
    expect(isPullRequestSameRepository(project, "https://github.com/owner/other/pull/12")).toBe(
      false,
    );
    expect(isPullRequestSameRepository(project, "https://example.com/owner/repo/pull/12")).toBe(
      false,
    );
    expect(isPullRequestSameRepository(null, link.url)).toBe(false);
    expect(isPullRequestSameRepository(project, "not a URL")).toBe(false);
    expect(isPullRequestSameRepository(null, undefined)).toBe(true);
  });

  const openMismatch = {
    checkoutBranch: "feature/bar",
    prHeadBranch: "feature/foo",
    prState: "open",
    sameRepository: true,
  } as const;

  it("reports the two branches of an open pull request in the same repository", () => {
    expect(resolvePullRequestCheckoutMismatch(openMismatch)).toEqual({
      checkoutBranch: "feature/bar",
      prHeadBranch: "feature/foo",
    });
  });

  it.each([
    { checkoutBranch: "feature/foo" },
    { prState: "closed" },
    { prState: "merged" },
    { prState: null },
    { sameRepository: false },
    { checkoutBranch: null },
    { checkoutBranch: "" },
    { prHeadBranch: undefined },
    { prHeadBranch: "" },
  ] satisfies Array<Partial<Parameters<typeof resolvePullRequestCheckoutMismatch>[0]>>)(
    "disregards a mismatch with %o",
    (override) => {
      expect(resolvePullRequestCheckoutMismatch({ ...openMismatch, ...override })).toBeNull();
    },
  );

  it("uses the current link's snapshot and repository when labeling checkout changes", () => {
    const checkoutBranch = "feature/bar";
    expect(
      resolveThreadPullRequestCheckoutMismatch({ checkoutBranch, project, links: [link] }),
    ).toEqual({ checkoutBranch, prHeadBranch: "feature/foo" });
    expect(
      resolveThreadPullRequestCheckoutMismatch({
        checkoutBranch,
        project,
        links: [{ ...link, snapshot: null }],
      }),
    ).toBeNull();
    expect(
      resolveThreadPullRequestCheckoutMismatch({
        checkoutBranch,
        project,
        links: [{ ...link, url: "https://github.com/owner/other/pull/12" }],
      }),
    ).toBeNull();
  });
});

describe("pull request worktree targets", () => {
  const branch = "feature/foo";
  const projectCwd = "/projects/repo";
  const worktreePath = "/worktrees/foo";
  const matchingRef: VcsRef = {
    name: branch,
    current: false,
    isDefault: false,
    worktreePath,
  };

  const resolveTarget = (refs: ReadonlyArray<VcsRef>, activeWorktreePath: string | null = null) =>
    resolvePullRequestWorktreeTarget({
      refs,
      prHeadBranch: branch,
      activeProjectCwd: projectCwd + "/subdirectory",
      activeProjectCheckoutRoot: projectCwd,
      activeWorktreePath,
    });

  it("moves a thread from its project checkout to an exact local branch", () => {
    expect(resolveTarget([{ ...matchingRef, name: "feature/foo-2" }, matchingRef])).toEqual({
      branch,
      worktreePath,
      nextWorktreePath: worktreePath,
    });
  });

  it("clears the worktree path to move back to the project checkout", () => {
    expect(resolveTarget([{ ...matchingRef, worktreePath: projectCwd }], worktreePath)).toEqual({
      branch,
      worktreePath: projectCwd,
      nextWorktreePath: null,
    });
  });

  it("ignores remote, unassigned, and partial refs", () => {
    expect(
      resolveTarget([
        { ...matchingRef, isRemote: true },
        { ...matchingRef, worktreePath: null },
        { ...matchingRef, name: "feature/foo-2" },
      ]),
    ).toBeNull();
  });

  it("ignores a worktree the thread already uses", () => {
    expect(resolveTarget([matchingRef], worktreePath)).toBeNull();
    expect(resolveTarget([{ ...matchingRef, worktreePath: projectCwd }])).toBeNull();
  });
});
