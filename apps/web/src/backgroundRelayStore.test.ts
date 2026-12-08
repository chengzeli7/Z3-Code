import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  GUAGUA_RAIL_STORAGE_KEY,
  guaguaDraftKey,
  guaguaDraftQuestionPrefix,
  guaguaOrphanKey,
  removeBackgroundRelayThreadState,
  useGuaguaRailStore,
} from "./backgroundRelayStore";

describe("backgroundRelayStore (Guagua rail drafts & dismissed orphans)", () => {
  beforeEach(() => {
    useGuaguaRailStore.setState({
      draftsByKey: {},
      dismissedOrphansByKey: {},
      pendingByEnv: {},
      recentReceiptsByEnv: {},
      activeBannerByEnv: {},
    });
  });

  it("persists per-tone Feishu drafts and clears all tones for a submitted question", () => {
    const steadyKey = guaguaDraftKey({
      environmentId: "env-1",
      runId: "run-1",
      questionName: "decide-0",
      tone: "steady",
    });
    const shortKey = guaguaDraftKey({
      environmentId: "env-1",
      runId: "run-1",
      questionName: "decide-0",
      tone: "short",
    });
    const otherKey = guaguaDraftKey({
      environmentId: "env-1",
      runId: "run-2",
      questionName: "decide-0",
      tone: "steady",
    });

    const store = useGuaguaRailStore.getState();
    store.setDraft(steadyKey, "稳妥版微调文案");
    store.setDraft(shortKey, "简短版微调文案");
    store.setDraft(otherKey, "另一张卡片文案");

    expect(useGuaguaRailStore.getState().draftsByKey[steadyKey]).toBe("稳妥版微调文案");
    expect(useGuaguaRailStore.getState().draftsByKey[shortKey]).toBe("简短版微调文案");

    store.clearDraftsForQuestion(
      guaguaDraftQuestionPrefix({
        environmentId: "env-1",
        runId: "run-1",
        questionName: "decide-0",
      }),
    );

    expect(useGuaguaRailStore.getState().draftsByKey[steadyKey]).toBeUndefined();
    expect(useGuaguaRailStore.getState().draftsByKey[shortKey]).toBeUndefined();
    expect(useGuaguaRailStore.getState().draftsByKey[otherKey]).toBe("另一张卡片文案");
  });

  it("tracks dismissed orphan child threads by updatedAt and cleans up on thread delete", () => {
    const key = guaguaOrphanKey("env-1", "thread-child-1");
    useGuaguaRailStore.getState().dismissOrphan(key, "2026-12-08T01:00:00.000Z");
    expect(useGuaguaRailStore.getState().dismissedOrphansByKey[key]).toBe(
      "2026-12-08T01:00:00.000Z",
    );

    removeBackgroundRelayThreadState(key);
    expect(useGuaguaRailStore.getState().dismissedOrphansByKey[key]).toBeUndefined();
  });

  it("sanitizes persisted payloads on merge", () => {
    const merge = useGuaguaRailStore.persist.getOptions().merge;
    expect(merge).toBeDefined();
    expect(useGuaguaRailStore.persist.getOptions().name).toBe(GUAGUA_RAIL_STORAGE_KEY);

    const merged = merge!(
      {
        draftsByKey: {
          "env:r1:q1:steady": "hello",
          "": "ignored",
          "env:bad": 123 as unknown as string,
        },
        dismissedOrphansByKey: {
          "env:t1": "2026-12-08T00:00:00.000Z",
        },
      },
      useGuaguaRailStore.getState(),
    );

    expect(merged.draftsByKey).toEqual({ "env:r1:q1:steady": "hello" });
    expect(merged.dismissedOrphansByKey).toEqual({ "env:t1": "2026-12-08T00:00:00.000Z" });
  });

  it("supports batch orphan dismissal and caps in-memory recent execution receipts at 5 per environment", () => {
    const store = useGuaguaRailStore.getState();
    store.dismissOrphans([
      { key: guaguaOrphanKey("env-1", "t1"), updatedAt: "2026-12-08T01:00:00.000Z" },
      { key: guaguaOrphanKey("env-1", "t2"), updatedAt: "2026-12-08T01:05:00.000Z" },
    ]);
    expect(useGuaguaRailStore.getState().dismissedOrphansByKey).toEqual({
      "env-1:t1": "2026-12-08T01:00:00.000Z",
      "env-1:t2": "2026-12-08T01:05:00.000Z",
    });

    for (let i = 1; i <= 6; i += 1) {
      store.trackSubmission("env-1", {
        key: `run-${i}:q`,
        runId: `run-${i}`,
        questionName: "q",
        code: `F${i}`,
        cardKind: "feishu",
        title: `Task ${i}`,
        choice: "发稳妥版",
        shadowMode: false,
        instantDismiss: false,
        submittedAt: `2026-12-08T01:0${i}:00.000Z`,
      });
      store.completeSubmissions("env-1", [
        {
          key: `run-${i}:q`,
          receipt: {
            id: `r-${i}`,
            runId: `run-${i}`,
            code: `F${i}`,
            title: `Task ${i}`,
            outcome: "done",
            summary: `Done ${i}`,
            completedAt: `2026-12-08T01:0${i}:05.000Z`,
          },
        },
      ]);
    }

    expect(useGuaguaRailStore.getState().pendingByEnv["env-1"]).toEqual([]);
    expect(useGuaguaRailStore.getState().recentReceiptsByEnv["env-1"]?.map((r) => r.id)).toEqual([
      "r-6",
      "r-5",
      "r-4",
      "r-3",
      "r-2",
    ]);
  });
});
