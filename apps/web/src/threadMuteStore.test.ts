import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { __setClientSettingsForTests, getClientSettings } from "./hooks/useSettings";
import { isThreadMuted, removeMutedThread, setThreadMuted } from "./threadMuteStore";

vi.mock("./localApi", () => ({
  ensureLocalApi: () => ({ persistence: { setClientSettings: async () => undefined } }),
}));

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const THREAD_1 = ThreadId.make("thread-1");

describe("threadMuteStore", () => {
  it("mutes, unmutes, and removes threads keyed by scopedThreadKey", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const refA1 = scopeThreadRef(ENV_A, THREAD_1);
    const refB1 = scopeThreadRef(ENV_B, THREAD_1);

    expect(isThreadMuted(refA1)).toBe(false);
    await setThreadMuted(refA1, true);
    expect(isThreadMuted(refA1)).toBe(true);
    expect(isThreadMuted(refB1)).toBe(false);

    await setThreadMuted(refA1, true);
    expect(getClientSettings().mutedThreadKeys).toEqual([scopedThreadKey(refA1)]);

    await Promise.all([setThreadMuted(refB1, true), removeMutedThread(refA1)]);
    expect(isThreadMuted(refA1)).toBe(false);
    expect(isThreadMuted(refB1)).toBe(true);

    await setThreadMuted(refB1, false);
    expect(getClientSettings().mutedThreadKeys).toEqual([]);
  });

  it("keeps a scheduled task muted after its previous thread is deleted", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const taskId = ScheduledTaskId.make("scheduled-task:nightly");
    const original = scopeThreadRef(ENV_A, THREAD_1);
    const next = scopeThreadRef(ENV_A, ThreadId.make("thread-2"));

    await setThreadMuted(original, true, taskId);
    await removeMutedThread(original);

    expect(isThreadMuted(next, taskId)).toBe(true);
    expect(isThreadMuted(next)).toBe(false);
    expect(isThreadMuted(scopeThreadRef(ENV_B, next.threadId), taskId)).toBe(false);

    await setThreadMuted(next, false, taskId);
    expect(isThreadMuted(next, taskId)).toBe(false);
    expect(isThreadMuted(original, taskId)).toBe(false);
  });
});
