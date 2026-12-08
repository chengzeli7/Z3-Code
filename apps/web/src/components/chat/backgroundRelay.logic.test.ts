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

  it("enables the rail strictly for Guagua or legacy manager titled threads inside Ze Dot", () => {
    expect(
      isBackgroundRelayEnabledForThread({
        embedded: false,
        isServerThread: true,
        isSubagentConversation: false,
        project: zeDotProject,
        thread: { title: "呱呱", pinnedAt: "2026-12-08T01:00:00.000Z" },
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
