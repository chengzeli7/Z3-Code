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

  it("defaults agent-dispatched, delegated, and workflow threads to muted while exempting user chats and Manager main console", () => {
    const z3DotProject = {
      id: PROJECT_Z3_DOT,
      title: "Z3 Dot",
      workspaceRoot: "/Users/test/.z3-code-dot",
    };
    const appProject = {
      id: PROJECT_APP,
      title: "z3-code",
      workspaceRoot: "/repo/z3-code",
    };
    const managerThreadId = ThreadId.make("mcp:launch:demo-manager-thread-0001");
    const managerIdentity = {
      projectId: PROJECT_Z3_DOT,
      threadId: managerThreadId,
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

    // Manager main console thread launched via mcp:launch:... MUST NOT be default-muted
    // (both pinned and transiently unpinned).
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: managerThreadId,
          projectId: PROJECT_Z3_DOT,
          title: "Manager",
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
          id: managerThreadId,
          projectId: PROJECT_Z3_DOT,
          title: "Manager",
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
          id: ThreadId.make("mcp:launch:old-manager"),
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
    // System/server threads without workflowRun (e.g. background server jobs or imported threads)
    // and workflow:* / mcp:* prefixed non-manager threads all default to muted.
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("import:codex:01a1c360-a01a-7320-8cdf-c9fbecce9b9f"),
          projectId: PROJECT_APP,
          createdBy: "system",
          creationSource: "server",
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("workflow:4579aa6ecd21d232dc8348b0d432db72"),
          projectId: PROJECT_APP,
          title: "呱呱起草飞书回复 · 私聊 · 林舟",
          createdBy: "user",
          creationSource: "web",
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("workflow:pinned-draft"),
          projectId: PROJECT_Z3_DOT,
          title: "呱呱起草飞书回复",
          pinnedAt: "2026-12-16T08:00:00.000Z",
          createdBy: "system",
          creationSource: "server",
        },
        project: z3DotProject,
        managerIdentity: null,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("thread-workflow-step"),
          projectId: PROJECT_APP,
          createdBy: "user",
          creationSource: "web",
          lineage: { workflowStep: true },
        },
        project: appProject,
        managerIdentity,
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("mcp:7a5df53b-5e78-4484-8a1b-e17300143d42"),
          projectId: PROJECT_APP,
          createdBy: "user",
          creationSource: "web",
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
    // Historically manual user/web thread bound to a scheduled task (without originScheduledTaskId)
    // defaults to muted, while Manager main console remains exempt.
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: ThreadId.make("thread:project:daily-brief"),
          projectId: PROJECT_APP,
          createdBy: "user",
          creationSource: "web",
        },
        project: appProject,
        managerIdentity,
        boundScheduledTaskIds: [ScheduledTaskId.make("scheduled-task:daily-brief")],
      }),
    ).toBe(true);
    expect(
      shouldDefaultMuteThread({
        thread: {
          id: managerThreadId,
          projectId: PROJECT_Z3_DOT,
          title: "Manager",
          pinnedAt: "2026-12-16T08:00:00.000Z",
          createdBy: "agent",
          creationSource: "mcp",
        },
        project: z3DotProject,
        managerIdentity,
        boundScheduledTaskIds: [ScheduledTaskId.make("scheduled-task:manager-check")],
      }),
    ).toBe(false);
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

  it("default-mutes historically manual threads bound to one or more scheduled tasks and syncs unmute/re-mute", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const taskA = ScheduledTaskId.make("scheduled-task:codex-midnight");
    const taskB = ScheduledTaskId.make("scheduled-task:codex-11am");
    const manualRef = scopeThreadRef(ENV_A, ThreadId.make("thread:project:manual-brief"));
    const options = resolveThreadMuteOptions({
      thread: {
        id: manualRef.threadId,
        projectId: PROJECT_APP,
        createdBy: "user",
        creationSource: "web",
      },
      boundScheduledTaskIds: [taskA, taskB],
    });

    expect(options.defaultMuted).toBe(true);
    expect(options.originScheduledTaskId).toBe(taskA);
    expect(options.boundScheduledTaskIds).toEqual([taskA, taskB]);
    expect(isThreadMuted(manualRef, options)).toBe(true);

    // Unmuting only one of the two bound tasks keeps the thread muted until all bound tasks unmute.
    await setScheduledTaskMuted(ENV_A, taskA, false);
    expect(isThreadMuted(manualRef, options)).toBe(true);

    // Unmuting the thread unmutes all bound scheduled tasks and clears any legacy thread mute key.
    await setThreadMuted(manualRef, false, options);
    expect(isThreadMuted(manualRef, options)).toBe(false);
    expect(scheduledTaskIsMuted(getClientSettings(), ENV_A, taskA)).toBe(false);
    expect(scheduledTaskIsMuted(getClientSettings(), ENV_A, taskB)).toBe(false);

    // Re-muting restores clean default mute across all bound tasks.
    await setThreadMuted(manualRef, true, options);
    expect(isThreadMuted(manualRef, options)).toBe(true);
    expect(getClientSettings().mutedThreadKeys).toEqual([]);
    expect(getClientSettings().mutedScheduledTaskKeys).toEqual([]);
  });
});
