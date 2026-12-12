import { describe, expect, it } from "vite-plus/test";
import {
  evaluateThreadPullRequestLinkEligibility,
  evaluateThreadPullRequestWatchEligibility,
  isDelegatedThread,
  isGuaguaControlProject,
  isGuaguaManagerThread,
  isGuaguaOpsThread,
} from "./guaguaManagerThread.ts";

describe("guaguaManagerThread", () => {
  it("recognizes Z3 Dot / Ze Dot projects by directory name or title", () => {
    expect(isGuaguaControlProject({ workspaceRoot: "/Users/me/.z3-code-dot" })).toBe(true);
    expect(isGuaguaControlProject({ workspaceRoot: "/Users/me/.ze-code-dot/" })).toBe(true);
    expect(isGuaguaControlProject({ title: "Z3 Dot", workspaceRoot: "/tmp/other" })).toBe(true);
    expect(isGuaguaControlProject({ title: "Ze Dot", workspaceRoot: "/tmp/other" })).toBe(true);
    expect(isGuaguaControlProject({ title: "z3-code", workspaceRoot: "/Users/me/z3-code" })).toBe(
      false,
    );
    expect(isGuaguaControlProject(null)).toBe(false);
  });

  it("matches only pinned non-subagent Guagua / manager threads inside Z3 Dot", () => {
    const project = { title: "Z3 Dot", workspaceRoot: "/Users/me/.z3-code-dot" };
    expect(
      isGuaguaManagerThread({
        project,
        thread: { title: "呱呱", pinnedAt: "2026-12-07T08:09:23.953Z" },
      }),
    ).toBe(true);
    expect(
      isGuaguaManagerThread({
        project,
        thread: {
          title: "呱呱",
          pinnedAt: { epochMilliseconds: Date.parse("2026-12-07T08:09:23.953Z") },
        },
      }),
    ).toBe(true);
    expect(
      isGuaguaManagerThread({
        project,
        thread: { title: "总管 · 控制台", pinnedAt: "2026-12-07T08:09:23.953Z" },
      }),
    ).toBe(true);
    expect(
      isGuaguaManagerThread({
        project,
        thread: { title: "呱呱工作日午间换脑（13:00）", pinnedAt: null },
      }),
    ).toBe(false);
    expect(
      isGuaguaManagerThread({
        project,
        thread: {
          title: "呱呱",
          pinnedAt: "2026-12-07T08:09:23.953Z",
          lineage: { relationshipToParent: "subagent" },
        },
      }),
    ).toBe(false);
    expect(
      isGuaguaManagerThread({
        project: { title: "emochi-android", workspaceRoot: "/Users/me/emochi-android" },
        thread: { title: "呱呱", pinnedAt: "2026-12-07T08:09:23.953Z" },
      }),
    ).toBe(false);
  });

  it("classifies non-primary non-subagent Z3 Dot threads as ops threads", () => {
    const project = { title: "Z3 Dot", workspaceRoot: "/Users/me/.z3-code-dot" };
    expect(
      isGuaguaOpsThread({
        project,
        thread: { id: "t-ops", title: "呱呱工作日午间换脑（13:00）", pinnedAt: null },
        primaryManagerThreadKey: "local:t-main",
        threadKey: "local:t-ops",
      }),
    ).toBe(true);
    expect(
      isGuaguaOpsThread({
        project,
        thread: { id: "t-main", title: "呱呱", pinnedAt: "2026-12-07T08:09:23.953Z" },
        primaryManagerThreadKey: "local:t-main",
        threadKey: "local:t-main",
      }),
    ).toBe(false);
    expect(
      isGuaguaOpsThread({
        project,
        thread: {
          id: "t-sub",
          title: "Subagent",
          pinnedAt: null,
          lineage: { relationshipToParent: "subagent" },
        },
        primaryManagerThreadKey: "local:t-main",
        threadKey: "local:t-sub",
      }),
    ).toBe(false);
    expect(
      isGuaguaOpsThread({
        project,
        thread: {
          id: "t-arch",
          title: "Archived ops",
          pinnedAt: null,
          archivedAt: "2026-12-08T00:00:00.000Z",
        },
        primaryManagerThreadKey: "local:t-main",
        threadKey: "local:t-arch",
      }),
    ).toBe(false);
    expect(
      isGuaguaOpsThread({
        project: { title: "z3-code", workspaceRoot: "/Users/me/z3-code" },
        thread: { id: "t-repo", title: "Normal thread", pinnedAt: null },
        primaryManagerThreadKey: "local:t-main",
        threadKey: "local:t-repo",
      }),
    ).toBe(false);
    expect(
      isGuaguaOpsThread({
        project,
        thread: {
          id: "t-user-web",
          title: "镜像图片",
          pinnedAt: null,
          source: { createdBy: "user", creationSource: "web" },
        },
        primaryManagerThreadKey: "local:t-main",
        threadKey: "local:t-user-web",
      }),
    ).toBe(false);
    expect(
      isGuaguaOpsThread({
        project,
        thread: {
          id: "t-user-scheduled",
          title: "定时巡检",
          pinnedAt: null,
          source: {
            createdBy: "user",
            creationSource: "web",
            originScheduledTaskId: "sched-1",
          },
        },
        primaryManagerThreadKey: "local:t-main",
        threadKey: "local:t-user-scheduled",
      }),
    ).toBe(true);
    expect(
      isGuaguaOpsThread({
        project,
        thread: {
          id: "t-agent-mcp",
          title: "呱呱工作日下班前换脑（17:00）",
          pinnedAt: null,
          source: { createdBy: "agent", creationSource: "mcp" },
        },
        primaryManagerThreadKey: "local:t-main",
        threadKey: "local:t-agent-mcp",
      }),
    ).toBe(true);
  });

  it("prefers stable project and thread IDs over title keywords and supports role switches", () => {
    const project = { id: "proj-dot", title: "Z3 Dot", workspaceRoot: "/Users/me/.z3-code-dot" };
    const renamedMain = {
      id: "thread-main",
      projectId: "proj-dot",
      title: "Control Room",
      pinnedAt: "2026-12-07T08:09:23.953Z",
    };
    const oldNamedThread = {
      id: "thread-old",
      projectId: "proj-dot",
      title: "呱呱 · 旧线程",
      pinnedAt: "2026-12-07T08:09:23.953Z",
    };
    const identity = { projectId: "proj-dot", threadId: "thread-main" };

    expect(isGuaguaManagerThread({ project, thread: renamedMain, managerIdentity: identity })).toBe(
      true,
    );
    expect(
      isGuaguaManagerThread({ project, thread: oldNamedThread, managerIdentity: identity }),
    ).toBe(false);
    // Without stable ID, title keywords act as initial/legacy compatibility fallback.
    expect(isGuaguaManagerThread({ project, thread: renamedMain })).toBe(false);
    expect(isGuaguaManagerThread({ project, thread: oldNamedThread })).toBe(true);
  });

  it("unifies local subagents and cross-machine delegated threads while allowing normal forks", () => {
    const project = { id: "proj-app", title: "App", workspaceRoot: "/Users/me/app" };
    const localSubagent = {
      id: "t-local-sub",
      lineage: { relationshipToParent: "subagent" },
    };
    const remoteDelegated = {
      id: "t-remote-sub",
      lineage: { relationshipToParent: null },
      delegatedFrom: { environmentId: "env-laptop", threadId: "t-parent", title: "Parent" },
    };
    const normalFork = {
      id: "t-fork",
      lineage: { relationshipToParent: "fork" },
      delegatedFrom: null,
    };

    expect(isDelegatedThread(localSubagent)).toBe(true);
    expect(isDelegatedThread(remoteDelegated)).toBe(true);
    expect(isDelegatedThread(normalFork)).toBe(false);

    expect(evaluateThreadPullRequestWatchEligibility({ project, thread: localSubagent })).toEqual({
      eligible: false,
      reason: "subagent",
      endsWatch: true,
    });
    expect(evaluateThreadPullRequestWatchEligibility({ project, thread: remoteDelegated })).toEqual(
      { eligible: false, reason: "subagent", endsWatch: true },
    );
    expect(evaluateThreadPullRequestWatchEligibility({ project, thread: normalFork })).toEqual({
      eligible: true,
    });
    expect(
      evaluateThreadPullRequestWatchEligibility({
        project,
        thread: { ...localSubagent, creationSource: "provider" },
      }),
    ).toEqual({ eligible: false, reason: "provider-native-subagent", endsWatch: true });
    expect(
      evaluateThreadPullRequestWatchEligibility({
        project,
        thread: { id: "t-departing", handoff: { state: "departing" } },
      }),
    ).toEqual({ eligible: false, reason: "departing", endsWatch: false });
    expect(
      evaluateThreadPullRequestLinkEligibility({
        project: { id: "proj-dot", title: "Z3 Dot", workspaceRoot: "/Users/me/.z3-code-dot" },
        thread: { id: "t-main", title: "Neutral", pinnedAt: "2026-12-07T08:09:23.953Z" },
        managerIdentity: { projectId: "proj-dot", threadId: "t-main" },
      }),
    ).toEqual({ eligible: false, reason: "guagua-manager" });
  });
});
