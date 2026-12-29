import { describe, expect, it } from "vite-plus/test";
import { MessageId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  isPartnerActiveForFreshContext,
  partitionPartnersByFreshContext,
  resolveFreshContextCutoff,
  resolveMergeBackTargetThreadId,
  selectLatestSubagentsByChildThread,
  threadRelationshipRowStatus,
} from "./threadRelationships.ts";

describe("thread relationships", () => {
  it.each([["running", "completed"]])(
    "keeps parent %s independent of child %s",
    (parentStatus, childStatus) => {
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("child");
      const graph = deriveThreadRelationshipGraph({
        threads: [
          {
            id: parent,
            activityRunStatus: parentStatus,
            status: "cancelled",
            lineage: { parentThreadId: null },
          },
          {
            id: child,
            activityRunStatus: childStatus,
            lineage: { parentThreadId: parent, relationshipToParent: "fork" },
          },
        ] as never,
        projection: null,
      });
      expect(
        threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, child)[0]!),
      ).toBe(parentStatus);
      expect(
        threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, parent)[0]!),
      ).toBe(childStatus);
    },
  );

  it.each(["fork", "subagent"] as const)(
    "keeps the parent edge of an opened %s omitted from the shell",
    (relationshipToParent) => {
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("omitted-child");
      const projection = {
        thread: {
          id: child,
          forkedFrom:
            relationshipToParent === "fork"
              ? { type: "run", threadId: parent, runId: "source-run" }
              : null,
          lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent },
        },
        subagents: [],
        contextTransfers: [],
      } as never;
      const graph = deriveThreadRelationshipGraph({ threads: [], projection });
      expect(immediateThreadRelationships(graph, child)).toEqual([
        expect.objectContaining({
          threadId: parent,
          edge: expect.objectContaining({
            sourceThreadId: parent,
            targetThreadId: child,
            kind: relationshipToParent,
          }),
        }),
      ]);
      expect(resolveMergeBackTargetThreadId(projection)).toBe(
        relationshipToParent === "fork" ? parent : null,
      );
    },
  );

  it("combines subagent and transfer edges with archived shell state", () => {
    const parent = ThreadId.make("thread-parent");
    const child = ThreadId.make("thread-child");
    const transferTarget = ThreadId.make("thread-transfer");
    const graph = deriveThreadRelationshipGraph({
      threads: [
        {
          id: parent,
          title: "Parent",
          status: "completed",
          archivedAt: null,
          forkedFrom: null,
          lineage: { rootThreadId: parent, parentThreadId: null, relationshipToParent: null },
        },
        {
          id: child,
          title: "Subagent",
          status: "completed",
          archivedAt: "2026-06-24T00:00:00.000Z",
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
      ] as never,
      projection: {
        thread: { id: parent },
        subagents: [{ childThreadId: child, status: "completed" }],
        contextTransfers: [
          {
            sourceThreadId: child,
            targetThreadId: transferTarget,
            status: "completed",
          },
        ],
      } as never,
    });

    expect(graph.nodes.get(child)?.thread?.archivedAt).not.toBeNull();
    expect(graph.nodes.get(transferTarget)?.missing).toBe(true);
    expect(graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceThreadId: parent,
          targetThreadId: child,
          kind: "subagent",
        }),
        expect.objectContaining({
          sourceThreadId: child,
          targetThreadId: transferTarget,
          kind: "transfer",
        }),
      ]),
    );
  });

  it("resolves merge-back only for forks and prefers the recorded fork source", () => {
    const source = ThreadId.make("thread-source");
    const fallbackParent = ThreadId.make("thread-parent");
    const fork = ThreadId.make("thread-fork");

    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: { type: "run", threadId: source, runId: "run-source" },
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "fork",
          },
        },
      } as never),
    ).toBe(source);
    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: null,
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "fork",
          },
        },
      } as never),
    ).toBe(fallbackParent);
    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: null,
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "subagent",
          },
        },
      } as never),
    ).toBeNull();
  });
});

const current = ThreadId.make("thread-current");

describe("web thread lineage ordering", () => {
  it("prefers a newer pending follow-up over a completed task, but keeps a running task over a queued follow-up stamped later", () => {
    const childA = ThreadId.make("thread-child-followup");
    const childB = ThreadId.make("thread-child-running");
    const earlier = DateTime.makeUnsafe("2026-06-01T10:00:00.000Z");
    const later = DateTime.makeUnsafe("2026-06-01T10:05:00.000Z");

    const selected = selectLatestSubagentsByChildThread([
      {
        id: "pending-after-completed",
        childThreadId: childA,
        status: "pending",
        startedAt: null,
        updatedAt: later,
      },
      {
        id: "completed-older",
        childThreadId: childA,
        status: "completed",
        startedAt: earlier,
        updatedAt: earlier,
      },
      {
        id: "queued-behind-running",
        childThreadId: childB,
        status: "pending",
        startedAt: later,
        updatedAt: later,
      },
      {
        id: "still-running",
        childThreadId: childB,
        status: "running",
        startedAt: earlier,
        updatedAt: earlier,
      },
    ]);

    expect(selected.get(childA)?.id).toBe("pending-after-completed");
    expect(selected.get(childB)?.id).toBe("still-running");

    const graph = deriveThreadRelationshipGraph({
      threads: [],
      projection: {
        thread: {
          id: current,
          forkedFrom: null,
          lineage: { rootThreadId: current, parentThreadId: null, relationshipToParent: null },
        },
        subagents: [
          {
            childThreadId: childA,
            status: "pending",
            startedAt: null,
            updatedAt: later,
          },
          {
            childThreadId: childA,
            status: "completed",
            startedAt: earlier,
            updatedAt: earlier,
          },
          {
            childThreadId: childB,
            status: "pending",
            startedAt: later,
            updatedAt: later,
          },
          {
            childThreadId: childB,
            status: "running",
            startedAt: earlier,
            updatedAt: earlier,
          },
        ],
        contextTransfers: [],
      } as never,
    });
    expect(graph.edges).toEqual([
      {
        sourceThreadId: current,
        targetThreadId: childA,
        kind: "subagent",
        status: "pending",
      },
      {
        sourceThreadId: current,
        targetThreadId: childB,
        kind: "subagent",
        status: "running",
      },
    ]);
  });
});

describe("freshContext partner filtering", () => {
  const at = (iso: string) => DateTime.makeUnsafe(iso);

  it("returns null when a thread has never established a freshContext boundary", () => {
    expect(resolveFreshContextCutoff(null)).toBeNull();
    expect(
      resolveFreshContextCutoff({
        runs: [
          {
            id: RunId.make("run-1"),
            ordinal: 1,
            status: "completed",
            startedAt: at("2026-10-01T09:00:00.000Z"),
          },
        ],
      }),
    ).toBeNull();
  });

  it("uses a paged-out boundary while giving newer local resets and rollbacks precedence", () => {
    const timestamp = "2026-10-01T10:00:00.000Z";
    const latestFreshContextBoundary = { ordinal: 8, timestamp };
    const expected = { boundaryOrdinal: 8, cutoffMs: Date.parse(timestamp) };
    expect(resolveFreshContextCutoff({ latestFreshContextBoundary, runs: [] })).toMatchObject(
      expected,
    );
    const reset = {
      id: RunId.make("run-9"),
      ordinal: 9,
      status: "running" as const,
      freshContext: true,
      startedAt: at("2026-10-01T11:00:00.000Z"),
    };
    const older = { ...reset, id: RunId.make("run-3"), ordinal: 3 };
    const cutoff = resolveFreshContextCutoff({ latestFreshContextBoundary, runs: [older] });
    expect(cutoff).toMatchObject(expected);
    expect(cutoff?.runOrdinalById.get(older.id)).toBe(3);
    expect(
      resolveFreshContextCutoff({ latestFreshContextBoundary, runs: [reset] })?.boundaryOrdinal,
    ).toBe(9);
    expect(
      resolveFreshContextCutoff({
        latestFreshContextBoundary,
        runs: [older, { ...reset, ordinal: 8, status: "rolled_back" }],
      })?.boundaryOrdinal,
    ).toBe(3);
  });

  it("ignores queued, rolled-back, unstarted-cancelled, and scheduled freshContext runs", () => {
    const cutoff = resolveFreshContextCutoff({
      runs: [
        {
          id: RunId.make("run-1"),
          ordinal: 1,
          status: "completed",
          startedAt: at("2026-10-01T09:00:00.000Z"),
        },
        {
          id: RunId.make("run-2"),
          ordinal: 2,
          status: "completed",
          freshContext: true,
          userMessageId: MessageId.make("msg-clear-1"),
          requestedAt: at("2026-10-01T10:00:00.000Z"),
          startedAt: at("2026-10-01T10:00:05.000Z"),
        },
        {
          id: RunId.make("run-3"),
          ordinal: 3,
          status: "completed",
          freshContext: true,
          userMessageId: MessageId.make("scheduled-task-message:task-1:1:scheduled"),
          startedAt: at("2026-10-01T11:00:00.000Z"),
        },
        {
          id: RunId.make("run-4"),
          ordinal: 4,
          status: "completed",
          freshContext: true,
          userMessageId: MessageId.make("msg-scheduled-item"),
          startedAt: at("2026-10-01T11:30:00.000Z"),
        },
        {
          id: RunId.make("run-5"),
          ordinal: 5,
          status: "rolled_back",
          freshContext: true,
          startedAt: at("2026-10-01T12:00:00.000Z"),
        },
        {
          id: RunId.make("run-6"),
          ordinal: 6,
          status: "cancelled",
          freshContext: true,
          startedAt: null,
        },
        {
          id: RunId.make("run-7"),
          ordinal: 7,
          status: "queued",
          freshContext: true,
          startedAt: null,
        },
      ],
      turnItems: [
        {
          type: "user_message",
          runId: RunId.make("run-4"),
          ordinal: 10,
          messageId: "msg-scheduled-item",
          scheduledTaskId: "task-2",
        },
      ],
    });

    expect(cutoff?.boundaryOrdinal).toBe(2);
    expect(cutoff?.cutoffMs).toBe(DateTime.toEpochMillis(at("2026-10-01T10:00:05.000Z")));
  });

  it("picks the latest freshContext run and falls back to requestedAt or prompt createdAt", () => {
    const cutoff = resolveFreshContextCutoff({
      runs: [
        {
          id: RunId.make("run-2"),
          ordinal: 2,
          status: "completed",
          freshContext: true,
          startedAt: at("2026-10-01T10:00:00.000Z"),
        },
        {
          id: RunId.make("run-5"),
          ordinal: 5,
          status: "preparing",
          freshContext: true,
          userMessageId: MessageId.make("msg-5"),
          startedAt: null,
        },
      ],
      turnItems: [
        {
          type: "user_message",
          runId: RunId.make("run-5"),
          ordinal: 20,
          messageId: "msg-5",
          createdAt: at("2026-10-01T14:00:00.000Z"),
        },
      ],
    });

    expect(cutoff?.boundaryOrdinal).toBe(5);
    expect(cutoff?.cutoffMs).toBe(DateTime.toEpochMillis(at("2026-10-01T14:00:00.000Z")));
  });

  it("partitions partners by run ordinal and timestamp while keeping active partners visible", () => {
    const cutoff = resolveFreshContextCutoff({
      runs: [
        {
          id: RunId.make("run-1"),
          ordinal: 1,
          status: "completed",
          startedAt: at("2026-10-01T09:00:00.000Z"),
        },
        {
          id: RunId.make("run-2"),
          ordinal: 2,
          status: "completed",
          freshContext: true,
          startedAt: at("2026-10-01T10:00:00.000Z"),
        },
      ],
    });
    expect(cutoff).not.toBeNull();

    const rows = [
      {
        id: "old-failed",
        runId: RunId.make("run-1"),
        status: "failed",
        startedAt: at("2026-10-01T09:05:00.000Z"),
      },
      {
        id: "old-done",
        runId: RunId.make("run-1"),
        status: "completed",
        startedAt: at("2026-10-01T09:10:00.000Z"),
      },
      {
        id: "old-running",
        runId: RunId.make("run-1"),
        status: "running",
        startedAt: at("2026-10-01T09:15:00.000Z"),
      },
      {
        id: "old-waiting",
        runId: RunId.make("run-1"),
        status: "waiting",
        startedAt: at("2026-10-01T09:16:00.000Z"),
      },
      {
        id: "old-pending-input",
        runId: RunId.make("run-1"),
        status: "idle",
        hasPendingRuntimeRequest: true,
        startedAt: at("2026-10-01T09:17:00.000Z"),
      },
      {
        id: "paged-old-ts",
        runId: RunId.make("run-0"),
        status: "failed",
        startedAt: at("2026-10-01T08:00:00.000Z"),
      },
      {
        id: "shell-old-ts",
        runId: null,
        status: "completed",
        createdAt: at("2026-10-01T09:30:00.000Z"),
      },
      {
        id: "shell-new-ts",
        runId: null,
        status: "completed",
        createdAt: at("2026-10-01T10:05:00.000Z"),
      },
      {
        id: "new-failed",
        runId: RunId.make("run-2"),
        status: "failed",
        startedAt: at("2026-10-01T10:02:00.000Z"),
      },
      { id: "unknown-meta", runId: null, status: "completed" },
    ];

    const partitioned = partitionPartnersByFreshContext(rows, cutoff, (row) => row);
    expect(partitioned.current.map((row) => row.id)).toEqual([
      "old-running",
      "old-waiting",
      "old-pending-input",
      "shell-new-ts",
      "new-failed",
      "unknown-meta",
    ]);
    expect(partitioned.previous.map((row) => row.id)).toEqual([
      "old-failed",
      "old-done",
      "paged-old-ts",
      "shell-old-ts",
    ]);

    // Without a cutoff, every partner stays in current.
    const unchanged = partitionPartnersByFreshContext(rows, null, (row) => row);
    expect(unchanged.current.map((row) => row.id)).toEqual(rows.map((row) => row.id));
    expect(unchanged.previous).toEqual([]);
  });

  it("recognizes active partner statuses and pending runtime requests", () => {
    expect(isPartnerActiveForFreshContext({ status: "running" })).toBe(true);
    expect(isPartnerActiveForFreshContext({ status: "waiting" })).toBe(true);
    expect(isPartnerActiveForFreshContext({ status: "pending" })).toBe(true);
    expect(isPartnerActiveForFreshContext({ status: "in_progress" })).toBe(true);
    expect(
      isPartnerActiveForFreshContext({ status: "completed", hasPendingRuntimeRequest: true }),
    ).toBe(true);
    expect(isPartnerActiveForFreshContext({ status: "completed" })).toBe(false);
    expect(isPartnerActiveForFreshContext({ status: "failed" })).toBe(false);
  });
});
