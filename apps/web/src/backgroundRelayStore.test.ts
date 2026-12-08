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
    useGuaguaRailStore.setState({ draftsByKey: {}, dismissedOrphansByKey: {} });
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
});
