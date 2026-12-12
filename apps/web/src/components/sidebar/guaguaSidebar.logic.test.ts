import { describe, expect, it } from "vite-plus/test";

import {
  guaguaShortcutLabel,
  isGuaguaShortcutEvent,
  resolveGuaguaSidebarPartition,
  type GuaguaSidebarThreadLike,
} from "./guaguaSidebar.logic";

function makeThread(
  overrides: Partial<GuaguaSidebarThreadLike> & { id: string; projectId: string; title: string },
): GuaguaSidebarThreadLike {
  return {
    environmentId: "local",
    updatedAt: "2026-12-10T05:00:00.000Z",
    pinnedAt: null,
    archivedAt: null,
    lineage: { relationshipToParent: null },
    ...overrides,
  };
}

describe("guaguaSidebar.logic", () => {
  const projectByKey = new Map([
    ["local:proj-z3-dot", { title: "Z3 Dot", workspaceRoot: "/Users/test/.z3-code-dot" }],
    ["air:proj-z3-dot-air", { title: "Z3 Dot", workspaceRoot: "/Users/air/.z3-code-dot" }],
    ["local:proj-repo", { title: "z3-code", workspaceRoot: "/Users/test/z3-code" }],
  ]);

  it("extracts primary Guagua thread and hides Z3 Dot ops threads from the main list", () => {
    const guaguaMain = makeThread({
      id: "mcp:launch:guagua",
      projectId: "proj-z3-dot",
      title: "呱呱",
      pinnedAt: "2026-12-07T08:09:23.953Z",
      updatedAt: "2026-12-10T06:00:00.000Z",
    });
    const noonReset = makeThread({
      id: "ops-noon",
      projectId: "proj-z3-dot",
      title: "呱呱工作日午间换脑（13:00）",
      updatedAt: "2026-12-10T05:00:00.000Z",
    });
    const dailyShift = makeThread({
      id: "ops-shift",
      projectId: "proj-z3-dot",
      title: "Ze Dot 每日总管换班与收尾",
      updatedAt: "2026-12-10T05:30:00.000Z",
    });
    const remoteAirPatrol = makeThread({
      id: "ops-air",
      environmentId: "air",
      projectId: "proj-z3-dot-air",
      title: "远程 Air 巡检",
      updatedAt: "2026-12-10T05:45:00.000Z",
    });
    const userChatInDot = makeThread({
      id: "user-image-chat",
      projectId: "proj-z3-dot",
      title: "镜像图片",
      updatedAt: "2026-12-10T05:50:00.000Z",
      source: { createdBy: "user", creationSource: "web" },
    });
    const repoThread = makeThread({
      id: "repo-1",
      projectId: "proj-repo",
      title: "Fix sidebar layout",
      updatedAt: "2026-12-10T04:00:00.000Z",
    });

    const partition = resolveGuaguaSidebarPartition({
      threads: [guaguaMain, noonReset, dailyShift, remoteAirPatrol, userChatInDot, repoThread],
      projectByKey,
      preferredEnvironmentId: "local",
    });

    expect(partition.primaryGuaguaThread?.id).toBe("mcp:launch:guagua");
    expect(partition.opsThreads.map((t) => t.id)).toEqual(["ops-air", "ops-shift", "ops-noon"]);
    expect(partition.mainListThreads.map((t) => t.id)).toEqual(["user-image-chat", "repo-1"]);
  });

  it("leaves threads untouched when no primary Guagua manager thread exists", () => {
    const repoThread = makeThread({
      id: "repo-1",
      projectId: "proj-repo",
      title: "Fix sidebar layout",
    });
    const unpinnedDot = makeThread({
      id: "ops-noon",
      projectId: "proj-z3-dot",
      title: "呱呱工作日午间换脑（13:00）",
    });

    const partition = resolveGuaguaSidebarPartition({
      threads: [repoThread, unpinnedDot],
      projectByKey,
      preferredEnvironmentId: "local",
    });

    expect(partition.primaryGuaguaThread).toBeNull();
    expect(partition.opsThreads).toEqual([]);
    expect(partition.mainListThreads.map((t) => t.id)).toEqual(["repo-1", "ops-noon"]);
  });

  it("prefers stable managerIdentity over title fallback so renamed manager wins and Guagua-titled thread stays ordinary", () => {
    const renamedManager = makeThread({
      id: "mcp:launch:real-main",
      projectId: "proj-z3-dot",
      title: "主控台",
      pinnedAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-10T01:00:00.000Z",
    });
    const ordinaryGuaguaUi = makeThread({
      id: "thread-ui-fix",
      projectId: "proj-z3-dot",
      title: "修呱呱 UI",
      pinnedAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-10T08:00:00.000Z",
      source: { createdBy: "user", creationSource: "web" },
    });

    const partition = resolveGuaguaSidebarPartition({
      threads: [renamedManager, ordinaryGuaguaUi],
      projectByKey,
      preferredEnvironmentId: "local",
      managerIdentity: { projectId: "proj-z3-dot", threadId: "mcp:launch:real-main" },
    });

    expect(partition.primaryGuaguaThread?.id).toBe("mcp:launch:real-main");
    expect(partition.mainListThreads.map((t) => t.id)).toEqual(["thread-ui-fix"]);
  });

  it("matches Cmd+0 on macOS and Ctrl+0 on non-macOS", () => {
    expect(guaguaShortcutLabel("MacIntel")).toBe("⌘0");
    expect(guaguaShortcutLabel("Linux x86_64")).toBe("Ctrl+0");

    expect(
      isGuaguaShortcutEvent(
        { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, code: "Digit0", key: "0" },
        "MacIntel",
      ),
    ).toBe(true);
    expect(
      isGuaguaShortcutEvent(
        { metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, code: "Digit0", key: "0" },
        "MacIntel",
      ),
    ).toBe(false);
    expect(
      isGuaguaShortcutEvent(
        { metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, code: "Digit0", key: "0" },
        "Win32",
      ),
    ).toBe(true);
    expect(
      isGuaguaShortcutEvent(
        { metaKey: true, ctrlKey: false, altKey: true, shiftKey: false, code: "Digit0", key: "0" },
        "MacIntel",
      ),
    ).toBe(false);
  });
});
