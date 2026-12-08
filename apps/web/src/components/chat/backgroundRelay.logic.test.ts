import { describe, expect, it } from "vite-plus/test";
import { isBackgroundRelayEnabledForThread } from "./backgroundRelay.logic";

describe("backgroundRelay.logic", () => {
  const zeDotProject = {
    title: "Ze Dot",
    workspaceRoot: "/Users/chengze/.ze-code-dot",
  };
  const regularProject = {
    title: "ze-code",
    workspaceRoot: "/Users/chengze/StudioProjects/ze-code",
  };

  it("enables the rail for Guagua, legacy manager, and pinned threads inside Ze Dot only", () => {
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotProject,
        thread: { title: "呱呱", pinnedAt: null },
      }),
    ).toBe(true);

    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotProject,
        thread: { title: "总管主线", pinnedAt: null },
      }),
    ).toBe(true);

    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotProject,
        thread: { title: "Daily desk", pinnedAt: "2026-12-08T01:00:00.000Z" },
      }),
    ).toBe(true);

    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotProject,
        thread: { title: "Unpinned scratch", pinnedAt: null },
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
