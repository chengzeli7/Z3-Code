import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { __setClientSettingsForTests, getClientSettings } from "./hooks/useSettings";
import {
  isThreadMuted,
  removeMutedThread,
  resolveThreadMuteOptions,
  scheduledTaskIsMuted,
  setScheduledTaskMuted,
  setThreadMuted,
  shouldDefaultMuteThread,
} from "./threadMuteStore";

vi.mock("./localApi", () => ({
  ensureLocalApi: () => ({ persistence: { setClientSettings: async () => undefined } }),
}));

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const PROJECT_APP = ProjectId.make("project-app");
const PROJECT_Z3_DOT = ProjectId.make("project-z3-dot");
const THREAD_1 = ThreadId.make("thread-1");

describe("threadMuteStore", () => {
  it("mutes, unmutes, and removes user-created threads keyed by scopedThreadKey", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const refA1 = scopeThreadRef(ENV_A, THREAD_1);
    const refB1 = scopeThreadRef(ENV_B, THREAD_1);
    const userOptions = resolveThreadMuteOptions({
      thread: {
        id: THREAD_1,
        projectId: PROJECT_APP,
        createdBy: "user",
        creationSource: "web",
      },
    });

    expect(userOptions.defaultMuted).toBe(false);
    expect(isThreadMuted(refA1, userOptions)).toBe(false);
    await setThreadMuted(refA1, true, userOptions);
    expect(isThreadMuted(refA1, userOptions)).toBe(true);
    expect(isThreadMuted(refB1, userOptions)).toBe(false);

    await setThreadMuted(refA1, true, userOptions);
    expect(getClientSettings().mutedThreadKeys).toEqual([scopedThreadKey(refA1)]);

    await Promise.all([setThreadMuted(refB1, true), removeMutedThread(refA1)]);
    expect(isThreadMuted(refA1, userOptions)).toBe(false);
    expect(isThreadMuted(refB1)).toBe(true);

    await setThreadMuted(refB1, false);
    expect(getClientSettings().mutedThreadKeys).toEqual([]);
  });

  it("defaults agent-dispatched, delegated, and workflow threads to muted while exempting user chats and Marsk main console", () => {
    const z3DotProject = {
      id: PROJECT_Z3_DOT,
      title: "Z3 Dot",
      workspaceRoot: "/Users/chengze/.z3-code-dot",
    };
    const appProject = {
      id: PROJECT_APP,
      title: "z3-code",
      workspaceRoot: "/repo/z3-code",
    };
    const marskThreadId = ThreadId.make("mcp:launch:5d855b03da48cb453fcfb6c274284b03");
    const managerIdentity = {
      projectId: PROJECT_Z3_DOT,
      threadId: marskThreadId,
    };

    // User-created web & mobile threads keep notifications.
    expect(
      shouldDefaultMuteThread({
        thread: { id: THREAD_1, projectId: PROJECT_APP, createdBy: "user", creationSource: "web" },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(false);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: THREAD_1,
          projectId: PROJECT_APP,
          createdBy: "user",
          creationSource: "mobile",
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(false);

    // Marsk main console thread launched via mcp:launch:... MUST NOT be default-muted
    // (both pinned and transiently unpinned).
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: marskThreadId,
          projectId: PROJECT_Z3_DOT,
          title: "Marsk",
          pinnedAt: "2026-12-16T08:00:00.000Z",
          createdBy: "agent",
          creationSource: "mcp",
        },
        project: z3DotProject,
        managerIdentity,
      }),
    ).toBe(false);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: marskThreadId,
          projectId: PROJECT_Z3_DOT,
          title: "Marsk",
          pinnedAt: null,
          createdBy: "agent",
          creationSource: "mcp",
        },
        project: z3DotProject,
        managerIdentity,
      }),
    ).toBe(false);

    // Legacy pinned Guagua manager fallback without managerIdentity.threadId is also exempt.
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("mcp:launch:legacy-guagua"),
          projectId: PROJECT_Z3_DOT,
          title: "呱呱主控台",
          pinnedAt: "2026-12-16T08:00:00.000Z",
          createdBy: "agent",
          creationSource: "mcp",
        },
        project: z3DotProject,
        managerIdentity: null,
      }),
    ).toBe(false);

    // Non-manager agent-dispatched threads (t3_thread_launch, old migrated console, delegate_task,
    // remote delegation, provider-native subagent, workflow run) all default to muted.
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("mcp:launch:task-1"),
          projectId: PROJECT_APP,
          createdBy: "agent",
          creationSource: "mcp",
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("mcp:launch:old-marsk"),
          projectId: PROJECT_Z3_DOT,
          title: "呱呱 · 已迁出旧线程",
          pinnedAt: "2026-12-15T08:00:00.000Z",
          createdBy: "agent",
          creationSource: "mcp",
        },
        project: z3DotProject,
        managerIdentity,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("subagent-1"),
          projectId: PROJECT_APP,
          createdBy: "agent",
          creationSource: "mcp",
          lineage: { relationshipToParent: "subagent" },
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("remote-delegated-1"),
          projectId: PROJECT_APP,
          createdBy: "user",
          creationSource: "web",
          delegatedFrom: { environmentId: ENV_B, threadId: THREAD_1 },
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("workflow-step-1"),
          projectId: PROJECT_APP,
          createdBy: "system",
          creationSource: "server",
          workflowRun: { workflowId: "wf-1" },
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("scheduled-1"),
          projectId: PROJECT_APP,
          createdBy: "user",
          creationSource: "web",
          originScheduledTaskId: ScheduledTaskId.make("scheduled-task:patrol"),
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(true);
  });

  it("supports persisting explicit unmute overrides and re-muting for agent-dispatched threads", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const ref = scopeThreadRef(ENV_A, ThreadId.make("mcp:launch:worker-1"));
    const agentOptions = resolveThreadMuteOptions({
      thread: {
        id: ref.threadId,
        projectId: PROJECT_APP,
        createdBy: "agent",
        creationSource: "mcp",
      },
    });

    expect(agentOptions.defaultMuted).toBe(true);
    expect(isThreadMuted(ref, agentOptions)).toBe(true);

    // User explicitly unmutes the agent thread -> persists unmute override.
    await setThreadMuted(ref, false, agentOptions);
    expect(isThreadMuted(ref, agentOptions)).toBe(false);
    expect(getClientSettings().mutedThreadKeys).toEqual([`!unmuted:${scopedThreadKey(ref)}`]);

    // User re-mutes the agent thread -> returns to default muted without leaving stale keys.
    await setThreadMuted(ref, true, agentOptions);
    expect(isThreadMuted(ref, agentOptions)).toBe(true);
    expect(getClientSettings().mutedThreadKeys).toEqual([]);

    // Removing a deleted thread cleans up any explicit unmute override.
    await setThreadMuted(ref, false, agentOptions);
    expect(isThreadMuted(ref, agentOptions)).toBe(false);
    await removeMutedThread(ref);
    expect(getClientSettings().mutedThreadKeys).toEqual([]);
    expect(isThreadMuted(ref, agentOptions)).toBe(true);

    // Pre-existing legacy explicit mute entry on an agent thread is cleanly cleared when unmuted.
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      mutedThreadKeys: [scopedThreadKey(ref)],
    });
    expect(isThreadMuted(ref, agentOptions)).toBe(true);
    await setThreadMuted(ref, false, agentOptions);
    expect(isThreadMuted(ref, agentOptions)).toBe(false);
    expect(getClientSettings().mutedThreadKeys).toEqual([`!unmuted:${scopedThreadKey(ref)}`]);
  });

  it("defaults scheduled tasks to muted and preserves explicit unmute across thread deletions", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const taskId = ScheduledTaskId.make("scheduled-task:nightly");
    const original = scopeThreadRef(ENV_A, THREAD_1);
    const next = scopeThreadRef(ENV_A, ThreadId.make("thread-2"));
    const otherEnv = scopeThreadRef(ENV_B, next.threadId);

    // Scheduled tasks default to muted everywhere.
    expect(scheduledTaskIsMuted(getClientSettings(), ENV_A, taskId)).toBe(true);
    expect(isThreadMuted(original, taskId)).toBe(true);
    expect(isThreadMuted(otherEnv, taskId)).toBe(true);
    expect(isThreadMuted(next)).toBe(false);

    // Explicitly unmuting a scheduled task persists across future threads and deletions in ENV_A only.
    await setThreadMuted(original, false, taskId);
    await removeMutedThread(original);

    expect(scheduledTaskIsMuted(getClientSettings(), ENV_A, taskId)).toBe(false);
    expect(isThreadMuted(next, taskId)).toBe(false);
    expect(isThreadMuted(original, taskId)).toBe(false);
    expect(isThreadMuted(otherEnv, taskId)).toBe(true);

    // Re-muting via either thread or task settings restores default mute cleanly.
    await setThreadMuted(next, true, taskId);
    expect(scheduledTaskIsMuted(getClientSettings(), ENV_A, taskId)).toBe(true);
    expect(isThreadMuted(next, taskId)).toBe(true);
    expect(getClientSettings().mutedScheduledTaskKeys).toEqual([]);

    await setScheduledTaskMuted(ENV_A, taskId, false);
    expect(isThreadMuted(next, taskId)).toBe(false);
    await setScheduledTaskMuted(ENV_A, taskId, true);
    expect(isThreadMuted(next, taskId)).toBe(true);
  });
});
