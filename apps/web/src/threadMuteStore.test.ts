import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  isThreadMuted,
  removeMutedThread,
  setThreadMuted,
  THREAD_MUTE_STORAGE_KEY,
  useThreadMuteStore,
} from "./threadMuteStore";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const THREAD_1 = ThreadId.make("thread-1");

describe("threadMuteStore", () => {
  beforeEach(() => {
    useThreadMuteStore.setState({ mutedThreadKeys: [] });
  });

  it("mutes, unmutes, and removes threads keyed by scopedThreadKey", () => {
    const refA1 = scopeThreadRef(ENV_A, THREAD_1);
    const refB1 = scopeThreadRef(ENV_B, THREAD_1);

    expect(isThreadMuted(refA1)).toBe(false);
    setThreadMuted(refA1, true);
    expect(isThreadMuted(refA1)).toBe(true);
    expect(isThreadMuted(refB1)).toBe(false);

    // Idempotent mute does not duplicate keys.
    setThreadMuted(refA1, true);
    expect(useThreadMuteStore.getState().mutedThreadKeys).toEqual([scopedThreadKey(refA1)]);

    setThreadMuted(refB1, true);
    removeMutedThread(refA1);
    expect(isThreadMuted(refA1)).toBe(false);
    expect(isThreadMuted(refB1)).toBe(true);

    setThreadMuted(refB1, false);
    expect(useThreadMuteStore.getState().mutedThreadKeys).toEqual([]);
  });

  it("sanitizes persisted mutedThreadKeys during merge", () => {
    const refA1 = scopeThreadRef(ENV_A, THREAD_1);
    const validKey = scopedThreadKey(refA1);
    const merge = useThreadMuteStore.persist.getOptions().merge;
    expect(merge).toBeDefined();
    expect(useThreadMuteStore.persist.getOptions().name).toBe(THREAD_MUTE_STORAGE_KEY);

    const merged = merge!(
      {
        mutedThreadKeys: [validKey, validKey, "", "not-a-scoped-key", 123],
      },
      useThreadMuteStore.getState(),
    );

    expect(merged.mutedThreadKeys).toEqual([validKey]);
  });
});
