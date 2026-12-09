import { describe, expect, it } from "vite-plus/test";
import { isBackgroundRelayEnabledForThread } from "./backgroundRelay.logic";

describe("backgroundRelay.logic", () => {
  const z3DotProject = {
    title: "Z3 Dot",
    workspaceRoot: "/Users/chengze/.z3-code-dot",
  };
  const zeDotProject = {
    title: "Ze Dot",
    workspaceRoot: "/Users/chengze/.ze-code-dot",
  };
  const regularProject = {
    title: "z3-code",
    workspaceRoot: "/Users/chengze/StudioProjects/z3-code",
  };

  it("enables the rail strictly for pinned Guagua or manager threads inside Z3 Dot / Ze Dot", () => {
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: z3DotProject,
        thread: { title: "呱呱", pinnedAt: "2026-12-08T01:00:00.000Z" },
      }),
    ).toBe(true);

    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotProject,
        thread: { title: "呱呱", pinnedAt: "2026-12-08T01:00:00.000Z" },
      }),
    ).toBe(true);

    // Unpinned troubleshooting or scheduled handoff threads inside Z3 Dot MUST NOT activate the rail.
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: z3DotProject,
        thread: { title: "Ze Dot 每日总管换班与收尾", pinnedAt: null },
      }),
    ).toBe(false);

    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: z3DotProject,
        thread: { title: "呱呱窗口无响应排查", pinnedAt: null },
      }),
    ).toBe(false);

    // Ordinary pinned threads inside Ze Dot MUST NOT activate the Guagua rail.
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotProject,
        thread: { title: "Daily notes", pinnedAt: "2026-12-08T01:00:00.000Z" },
      }),
    ).toBe(false);

    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: regularProject,
        thread: { title: "呱呱", pinnedAt: "2026-12-08T01:00:00.000Z" },
      }),
    ).toBe(false);

    expect(
      isBackgroundRelayEnabledForThread({
        embedded: true,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotProject,
        thread: { title: "呱呱", pinnedAt: "2026-12-08T01:00:00.000Z" },
      }),
    ).toBe(false);

    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: true,
        project: zeDotProject,
        thread: { title: "呱呱", pinnedAt: "2026-12-08T01:00:00.000Z" },
      }),
    ).toBe(false);
  });
});
