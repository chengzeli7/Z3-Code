import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  orchestrationV2SubagentDisplayStatus,
  type OrchestrationV2ThreadShell,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  cancelledBeforeStart,
  isScheduledFreshRun,
} from "@t3tools/shared/orchestrationV2ContextBoundary";
import * as DateTime from "effect/DateTime";

import type { ThreadStructure, ThreadStructureTurnItem } from "./models.ts";

export type ThreadRelationshipKind = "parent" | "fork" | "subagent" | "transfer";

export interface ThreadRelationshipNode {
  readonly threadId: ThreadId;
  readonly thread: OrchestrationV2ThreadShell | null;
  readonly missing: boolean;
}

export interface ThreadRelationshipEdge {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly kind: ThreadRelationshipKind;
  readonly status: string | null;
}

export interface ThreadRelationshipGraph {
  readonly nodes: ReadonlyMap<ThreadId, ThreadRelationshipNode>;
  readonly edges: ReadonlyArray<ThreadRelationshipEdge>;
}

export interface ThreadRelationshipWalkRow {
  readonly threadId: ThreadId;
  readonly fromThreadId: ThreadId;
  readonly depth: number;
  readonly edge: ThreadRelationshipEdge;
}

export function resolveMergeBackTargetThreadId(
  projection: Pick<ThreadStructure, "thread"> | null,
): ThreadId | null {
  if (projection?.thread.lineage.relationshipToParent !== "fork") return null;
  return projection.thread.forkedFrom?.type === "run"
    ? projection.thread.forkedFrom.threadId
    : projection.thread.lineage.parentThreadId;
}

function edgeKey(edge: ThreadRelationshipEdge): string {
  return `${edge.sourceThreadId}\u001f${edge.targetThreadId}\u001f${edge.kind}`;
}

export function selectLatestSubagentsByChildThread<
  Subagent extends {
    readonly childThreadId: ThreadId | null;
    readonly status: Parameters<typeof isOrchestrationV2WorkActive>[0];
    readonly startedAt: DateTime.Utc | null;
    readonly updatedAt: DateTime.Utc;
  },
>(subagents: ReadonlyArray<Subagent>): Map<ThreadId, Subagent> {
  // A queued follow-up is stamped startedAt while still pending; only its status says it waits.
  const isRunning = (subagent: Subagent) =>
    subagent.status !== "pending" && isOrchestrationV2WorkActive(subagent.status);
  const orderMs = (subagent: Subagent) =>
    DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);
  const latestByChildId = new Map<ThreadId, Subagent>();
  for (const subagent of subagents) {
    if (subagent.childThreadId === null) continue;
    const previous = latestByChildId.get(subagent.childThreadId);
    if (previous === undefined) {
      latestByChildId.set(subagent.childThreadId, subagent);
      continue;
    }
    const previousRunning = isRunning(previous);
    const nextRunning = isRunning(subagent);
    if (previousRunning && !nextRunning) continue;
    if ((!previousRunning && nextRunning) || orderMs(subagent) >= orderMs(previous)) {
      latestByChildId.set(subagent.childThreadId, subagent);
    }
  }
  return latestByChildId;
}

export function deriveThreadRelationshipGraph(input: {
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly projection: ThreadStructure | null;
}): ThreadRelationshipGraph {
  const threadsById = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const thread of input.threads) {
    // Callers order shells from most to least authoritative. In particular,
    // live shells precede archived snapshots, which may still contain a stale
    // copy during archive refresh.
    if (!threadsById.has(thread.id)) {
      threadsById.set(thread.id, thread);
    }
  }
  const threads = [...threadsById.values()];
  const nodes = new Map<ThreadId, ThreadRelationshipNode>(
    threads.map((thread) => [thread.id, { threadId: thread.id, thread, missing: false }]),
  );
  const edgesByKey = new Map<string, ThreadRelationshipEdge>();
  const ensureNode = (threadId: ThreadId) => {
    if (!nodes.has(threadId)) {
      nodes.set(threadId, { threadId, thread: null, missing: true });
    }
  };
  const addEdge = (edge: ThreadRelationshipEdge) => {
    ensureNode(edge.sourceThreadId);
    ensureNode(edge.targetThreadId);
    edgesByKey.set(
      edgeKey(edge),
      edge.kind === "subagent" && edge.status === "rolled_back"
        ? { ...edge, status: "interrupted" }
        : edge,
    );
  };

  const selectedThread = input.projection?.thread;
  const lineageThreads =
    selectedThread !== undefined && !threadsById.has(selectedThread.id)
      ? [...threads, { ...selectedThread, activityRunStatus: null, status: null }]
      : threads;
  for (const thread of lineageThreads) {
    const parentThreadId =
      thread.forkedFrom?.type === "run"
        ? thread.forkedFrom.threadId
        : thread.lineage.parentThreadId;
    if (parentThreadId === null) continue;
    addEdge({
      sourceThreadId: parentThreadId,
      targetThreadId: thread.id,
      kind: thread.lineage.relationshipToParent === "subagent" ? "subagent" : "fork",
      status: thread.activityRunStatus ?? thread.status,
    });
  }

  if (input.projection !== null) {
    const ownerThreadId = input.projection.thread.id;
    const latestByChildId = selectLatestSubagentsByChildThread(input.projection.subagents);
    for (const [childThreadId, subagent] of latestByChildId) {
      const child = threadsById.get(childThreadId);
      addEdge({
        sourceThreadId: ownerThreadId,
        targetThreadId: childThreadId,
        kind: "subagent",
        status:
          child?.activityRunStatus ??
          (child?.latestRunId != null && !isOrchestrationV2WorkActive(subagent.status)
            ? child.status
            : orchestrationV2SubagentDisplayStatus(subagent)),
      });
    }
    for (const transfer of input.projection.contextTransfers) {
      if (transfer.sourceThreadId === transfer.targetThreadId) continue;
      addEdge({
        sourceThreadId: transfer.sourceThreadId,
        targetThreadId: transfer.targetThreadId,
        kind: "transfer",
        // A fork's transfer stays pending until the fork's first turn starts, so the fork is idle, not queued.
        status:
          transfer.type === "fork" && transfer.status === "pending" ? "idle" : transfer.status,
      });
    }
  }

  return { nodes, edges: [...edgesByKey.values()] };
}

export function immediateThreadRelationships(
  graph: ThreadRelationshipGraph,
  threadId: ThreadId,
): ReadonlyArray<ThreadRelationshipWalkRow> {
  const visited = new Set<ThreadId>();
  const rows: ThreadRelationshipWalkRow[] = [];

  for (const edge of graph.edges) {
    const relatedId =
      edge.sourceThreadId === threadId
        ? edge.targetThreadId
        : edge.targetThreadId === threadId
          ? edge.sourceThreadId
          : null;
    if (relatedId === null || visited.has(relatedId)) continue;
    visited.add(relatedId);
    rows.push({ threadId: relatedId, fromThreadId: threadId, depth: 1, edge });
  }

  return rows;
}

export function isParentThreadRelationship(
  edge: ThreadRelationshipEdge,
  currentThreadId: ThreadId,
): boolean {
  return edge.kind !== "transfer" && edge.targetThreadId === currentThreadId;
}

export function threadRelationshipRowStatus(
  graph: ThreadRelationshipGraph,
  row: Pick<ThreadRelationshipWalkRow, "threadId" | "edge">,
): string | null {
  if (row.edge.kind === "transfer" || row.threadId === row.edge.targetThreadId) {
    return row.edge.status;
  }
  const thread = graph.nodes.get(row.threadId)?.thread;
  return thread?.activityRunStatus ?? thread?.status ?? null;
}

function threadCreatedAtMillis(node: ThreadRelationshipNode | undefined): number | null {
  const createdAt: unknown = node?.thread?.createdAt;
  if (!DateTime.isDateTime(createdAt)) return null;
  const millis = DateTime.toEpochMillis(createdAt);
  return Number.isFinite(millis) ? millis : null;
}

/**
 * Web pins the parent and distinct merge-back target before newest-created-first ordering.
 * Mobile does not share this exception; do not reuse it as the canonical relationship order.
 */
export function orderWebThreadLineageRows(input: {
  readonly graph: ThreadRelationshipGraph;
  readonly rows: ReadonlyArray<ThreadRelationshipWalkRow>;
  readonly currentThreadId: ThreadId;
  readonly mergeTargetThreadId: ThreadId | null;
}): ReadonlyArray<ThreadRelationshipWalkRow> {
  const pinRank = (row: ThreadRelationshipWalkRow): number => {
    if (isParentThreadRelationship(row.edge, input.currentThreadId)) return 0;
    if (row.threadId === input.mergeTargetThreadId) return 1;
    return 2;
  };

  return [...input.rows].sort((left, right) => {
    const rankDelta = pinRank(left) - pinRank(right);
    if (rankDelta !== 0) return rankDelta;
    const leftCreatedAt = threadCreatedAtMillis(input.graph.nodes.get(left.threadId));
    const rightCreatedAt = threadCreatedAtMillis(input.graph.nodes.get(right.threadId));
    if (leftCreatedAt !== rightCreatedAt) {
      if (leftCreatedAt === null) return 1;
      if (rightCreatedAt === null) return -1;
      return rightCreatedAt - leftCreatedAt;
    }
    return left.threadId < right.threadId ? -1 : left.threadId > right.threadId ? 1 : 0;
  });
}

const SCHEDULED_TASK_MESSAGE_PREFIX = "scheduled-task-message:";

const ACTIVE_PARTNER_STATUSES = new Set<string>([
  "pending",
  "preparing",
  "starting",
  "queued",
  "running",
  "in_progress",
  "waiting",
  "blocked",
]);

function timestampMillis(value: DateTime.Utc | string | null | undefined): number | null {
  if (value == null) return null;
  if (DateTime.isDateTime(value)) {
    const millis = DateTime.toEpochMillis(value);
    return Number.isFinite(millis) ? millis : null;
  }
  if (typeof value === "string") {
    const millis = Date.parse(value);
    return Number.isFinite(millis) ? millis : null;
  }
  return null;
}

type FreshContextBoundaryRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "status" | "freshContext"
> & {
  readonly userMessageId?: OrchestrationV2Run["userMessageId"] | undefined;
  readonly startedAt?: DateTime.Utc | null | undefined;
  readonly requestedAt?: DateTime.Utc | null | undefined;
  readonly restartContinuationOfRunId?: RunId | undefined;
};

type FreshContextBoundaryTurnItem = Pick<ThreadStructureTurnItem, "type" | "runId" | "ordinal"> & {
  readonly messageId?: string | null | undefined;
  readonly scheduledTaskId?: string | null | undefined;
  readonly createdAt?: DateTime.Utc | null | undefined;
};

type FreshContextBoundaryMessage = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "scheduledTaskId"
>;

export interface FreshContextCutoff {
  /** Highest run ordinal of a started non-scheduled `freshContext` run. */
  readonly boundaryOrdinal: number;
  /** Known run id -> ordinal mapping on the projection. */
  readonly runOrdinalById: ReadonlyMap<RunId, number>;
  /** Epoch millis when the latest fresh-context run began (or was requested), if available. */
  readonly cutoffMs: number | null;
}

function findRunPromptCreatedAtMs(
  run: FreshContextBoundaryRun,
  turnItems: ReadonlyArray<FreshContextBoundaryTurnItem>,
): number | null {
  let matched: FreshContextBoundaryTurnItem | undefined;
  for (const item of turnItems) {
    if (item.type !== "user_message") continue;
    if (item.runId === run.id) {
      if (matched?.runId !== run.id || item.ordinal < matched.ordinal) matched = item;
    } else if (
      matched === undefined &&
      run.userMessageId !== undefined &&
      item.messageId === run.userMessageId
    ) {
      matched = item;
    }
  }
  return timestampMillis(matched?.createdAt);
}

/**
 * Resolves the latest non-scheduled `freshContext` (`/clear`) boundary for a thread projection.
 * Returns `null` when the thread has never established a fresh-context boundary.
 */
export function resolveFreshContextCutoff(
  projection:
    | {
        readonly runs?: ReadonlyArray<FreshContextBoundaryRun> | undefined;
        readonly turnItems?: ReadonlyArray<FreshContextBoundaryTurnItem> | undefined;
        readonly messages?: ReadonlyArray<FreshContextBoundaryMessage> | undefined;
        readonly latestFreshContextBoundary?: ThreadStructure["latestFreshContextBoundary"];
      }
    | null
    | undefined,
): FreshContextCutoff | null {
  const runs = projection?.runs ?? [];
  const snapshotBoundary = projection?.latestFreshContextBoundary;

  const turnItems = projection?.turnItems ?? [];
  const messages = projection?.messages;
  const runOrdinalById = new Map<RunId, number>();
  let boundaryRun: FreshContextBoundaryRun | undefined;
  let snapshotRunLoaded = false;

  for (const run of runs) {
    runOrdinalById.set(run.id, run.ordinal);
    if (run.ordinal === snapshotBoundary?.ordinal) snapshotRunLoaded = true;
    if (
      run.freshContext !== true ||
      run.status === "queued" ||
      run.status === "rolled_back" ||
      cancelledBeforeStart({
        status: run.status,
        startedAt: run.startedAt ?? null,
        restartContinuationOfRunId: run.restartContinuationOfRunId,
      })
    ) {
      continue;
    }
    if (
      typeof run.userMessageId === "string" &&
      run.userMessageId.startsWith(SCHEDULED_TASK_MESSAGE_PREFIX)
    ) {
      continue;
    }
    if (
      run.userMessageId !== undefined &&
      isScheduledFreshRun(
        { id: run.id, freshContext: run.freshContext, userMessageId: run.userMessageId },
        turnItems,
        messages,
      )
    ) {
      continue;
    }
    if (boundaryRun === undefined || run.ordinal > boundaryRun.ordinal) {
      boundaryRun = run;
    }
  }

  // Prefer live run state, including a rollback, whenever the snapshot's reset is loaded.
  if (
    snapshotBoundary !== undefined &&
    !snapshotRunLoaded &&
    (boundaryRun === undefined || boundaryRun.ordinal < snapshotBoundary.ordinal)
  ) {
    return {
      boundaryOrdinal: snapshotBoundary.ordinal,
      runOrdinalById,
      cutoffMs: timestampMillis(snapshotBoundary.timestamp),
    };
  }
  if (boundaryRun === undefined) return null;

  const cutoffMs =
    timestampMillis(boundaryRun.startedAt) ??
    timestampMillis(boundaryRun.requestedAt) ??
    findRunPromptCreatedAtMs(boundaryRun, turnItems);

  return {
    boundaryOrdinal: boundaryRun.ordinal,
    runOrdinalById,
    cutoffMs,
  };
}

export interface PartnerFreshContextMeta {
  readonly runId?: RunId | null | undefined;
  readonly status: string | null | undefined;
  readonly hasPendingRuntimeRequest?: boolean | undefined;
  readonly startedAt?: DateTime.Utc | string | null | undefined;
  readonly completedAt?: DateTime.Utc | string | null | undefined;
  readonly updatedAt?: DateTime.Utc | string | null | undefined;
  readonly createdAt?: DateTime.Utc | string | null | undefined;
  readonly latestRunRequestedAt?: DateTime.Utc | string | null | undefined;
  readonly latestRunStartedAt?: DateTime.Utc | string | null | undefined;
}

/** Whether a partner is still running or awaiting input and must remain visible across `/clear`. */
export function isPartnerActiveForFreshContext(
  meta: Pick<PartnerFreshContextMeta, "status" | "hasPendingRuntimeRequest">,
): boolean {
  if (meta.hasPendingRuntimeRequest === true) return true;
  return meta.status != null && ACTIVE_PARTNER_STATUSES.has(meta.status);
}

/**
 * Splits partner rows into current-context (including any still-active partner) and pre-`/clear`
 * historical rows. Preserves input order and keeps everything in `current` when `cutoff` is null.
 */
export function partitionPartnersByFreshContext<Row>(
  rows: ReadonlyArray<Row>,
  cutoff: FreshContextCutoff | null,
  getMeta: (row: Row) => PartnerFreshContextMeta,
): { readonly current: ReadonlyArray<Row>; readonly previous: ReadonlyArray<Row> } {
  if (cutoff === null || rows.length === 0) {
    return { current: rows, previous: [] };
  }
  const current: Row[] = [];
  const previous: Row[] = [];
  for (const row of rows) {
    const meta = getMeta(row);
    if (isPartnerActiveForFreshContext(meta)) {
      current.push(row);
      continue;
    }
    const runOrdinal = meta.runId == null ? undefined : cutoff.runOrdinalById.get(meta.runId);
    if (runOrdinal !== undefined) {
      if (runOrdinal >= cutoff.boundaryOrdinal) current.push(row);
      else previous.push(row);
      continue;
    }
    if (cutoff.cutoffMs !== null) {
      const partnerMs =
        timestampMillis(meta.startedAt) ??
        timestampMillis(meta.createdAt) ??
        timestampMillis(meta.latestRunRequestedAt) ??
        timestampMillis(meta.latestRunStartedAt) ??
        timestampMillis(meta.completedAt) ??
        timestampMillis(meta.updatedAt);
      if (partnerMs !== null) {
        if (partnerMs >= cutoff.cutoffMs) current.push(row);
        else previous.push(row);
        continue;
      }
    }
    current.push(row);
  }
  return { current, previous };
}
