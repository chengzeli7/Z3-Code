import { makeAssistantStreamingFilter } from "./assistantStreaming.ts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  isDelegatedAppThread,
  isOrchestrationV2WorkActive,
  CommandId,
  type EventId,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderRetry,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type ProviderSessionId,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunAttemptId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ServerSettings from "../serverSettings.ts";
import { fallbackReason } from "./ModelCooldowns.ts";
import type { FallbackRequest, FallbackOutcome } from "./ModelFallback.ts";
import * as CheckpointService from "./CheckpointService.ts";
import { ThreadViewers } from "./ThreadViewers.ts";
import { makeTurnUsageCheckpoints } from "./turnUsageCheckpoints.ts";
import { shouldPrepareBackgroundCompaction } from "./BackgroundCompaction.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { PROVIDER_STOP_REASON_SIGNAL } from "@t3tools/provider-core/server/subagentProjection";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import { readMessageMediaSizes } from "../assets/MessageMediaSizes.ts";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProviderUsageAnalytics from "../telemetry/ProviderUsageAnalytics.ts";
import type { ProjectionStoreV2Error } from "./ProjectionStore.ts";
import {
  isPureProviderErrorNotice,
  isStaleSessionNotFoundCode,
  knownProviderFailureMessage,
  makeProviderFailure,
  makeProviderFailureTurnItem,
  makeProviderRetryTurnItem,
} from "@t3tools/provider-core/server/failure";
import {
  ExternalWriteLedger,
  buildInternalContinuationPrompt,
  sanitizeTextForRecovery,
  summarizeShellCommandSafely,
} from "./ExternalWriteLedger.ts";
import {
  extractFailureFromCause,
  type RuntimeRecoveryCategory,
  type RuntimeRecoveryClassification,
  type RuntimeRecoveryStrategy,
  classifyProviderFailure,
} from "./RuntimeRecoveryClassifier.ts";
import {
  type RecoveryPlanDecision,
  RuntimeRecoveryStore,
  makeTaskRecoveryKey,
} from "./RuntimeRecoveryStore.ts";
import { makeInterruptResultTurnItem } from "./runInterruptResult.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import { userFacingDatabaseErrorMessage } from "./UserFacingErrors.ts";

export interface ProviderEventRoutingState {
  readonly ownedThreadIds: ReadonlySet<ThreadId>;
  // After root settlement, new children belong to the live run unless their coordinator still holds this run open.
  readonly rootTurnEnded: boolean;
  readonly workflowMemberParents: ReadonlyMap<ThreadId, ThreadId>;
  readonly ownedProviderThreadIds: ReadonlySet<ProviderThreadId>;
  readonly ownedProviderTurns: ReadonlyMap<ProviderTurnId, ProviderThreadId>;
  readonly inheritedBackgroundTurnItems: ReadonlyMap<TurnItemId, OrchestrationV2Run["id"]>;
  readonly rootProviderTurnId: ProviderTurnId | null;
}

export interface ProviderEventRouteIdentity {
  readonly threadId: ThreadId;
  readonly runId: OrchestrationV2Run["id"];
  readonly attemptId: RunAttemptId;
  readonly providerThreadId: ProviderThreadId;
}

export interface InheritedBackgroundTurnItemRoute {
  readonly id: TurnItemId;
  readonly runId: OrchestrationV2Run["id"];
}

type ProviderTerminalEvent = Extract<
  ProviderAdapter.ProviderAdapterEvent,
  { readonly type: "turn.terminal" }
>;

function isTerminalProviderTurnStatus(status: OrchestrationV2ProviderTurn["status"]): boolean {
  return (
    status === "completed" ||
    status === "interrupted" ||
    status === "failed" ||
    status === "cancelled"
  );
}

function isSettledSubagentStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return !isOrchestrationV2WorkActive(status);
}

/** A provider-native subagent's turns arrive on its parent's run, but the parent agent started them. */
const NATIVE_SUBAGENT_TURN_ORIGIN: ProviderUsageAnalytics.ProviderTurnOrigin = {
  createdBy: "agent",
  creationSource: "provider",
  scheduled: false,
  subagent: true,
};

const backgroundCapableTurnItemTypes: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "command_execution",
  "dynamic_tool",
  "subagent",
]);

function isSettledTurnItemStatus(status: OrchestrationV2TurnItem["status"]): boolean {
  return !isOrchestrationV2WorkActive(status);
}

function isSettledRunEligibleForInheritedBackground(status: OrchestrationV2Run["status"]): boolean {
  return status === "interrupted" || status === "failed" || status === "cancelled";
}

/** Use durable provider-thread lineage; sessions can host multiple threads. */
export function selectInheritedBackgroundTurnItems(input: {
  readonly threadId: ThreadId;
  readonly currentProviderThreadId: ProviderThreadId;
  readonly currentRunOrdinal: number;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): ReadonlyArray<InheritedBackgroundTurnItemRoute> {
  const settledPriorRunIds = new Set(
    input.runs
      .filter(
        (run) =>
          run.threadId === input.threadId &&
          run.ordinal < input.currentRunOrdinal &&
          isSettledRunEligibleForInheritedBackground(run.status),
      )
      .map((run) => run.id),
  );
  return input.turnItems.flatMap((turnItem) =>
    turnItem.threadId === input.threadId &&
    turnItem.providerThreadId === input.currentProviderThreadId &&
    turnItem.runId !== null &&
    settledPriorRunIds.has(turnItem.runId) &&
    backgroundCapableTurnItemTypes.has(turnItem.type) &&
    !isSettledTurnItemStatus(turnItem.status)
      ? [{ id: turnItem.id, runId: turnItem.runId }]
      : [],
  );
}

type SubagentTurnItem = Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>;

// Tool calls and artifacts that indicate a turn already produced side effects and must not replay.
const sideEffectTurnItemTypes: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "command_execution",
  "file_change",
  "dynamic_tool",
  "file_search",
  "web_search",
  "subagent",
  "proposed_plan",
  "todo_list",
]);

const MAX_STALE_SESSION_RETRIES = 1;

export type NativeSessionRecoveryReason =
  | ProviderAdapter.ProviderAdapterError
  | {
      readonly reason: "stale_native_session_terminal";
      readonly providerTurnOrdinal?: number;
    };

export interface FailedTurnRecoveryRequest {
  readonly category: RuntimeRecoveryCategory;
  readonly strategy: Exclude<RuntimeRecoveryStrategy, "none">;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly providerTurnOrdinal: number;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly reason: string;
  /** Hidden internal prompt sent directly to provider; omitted when safely replaying original prompt before side effects. */
  readonly internalContinuationPrompt?: string | undefined;
  /** Accurate clean-session fallback prompt used if native compaction start fails synchronously. */
  readonly cleanSessionFallbackPrompt?: string | undefined;
  /** True when the failure was an oversized payload (e.g. HTTP 413) so clean-session resume omits original attachments. */
  readonly skipOriginalAttachments?: boolean | undefined;
}

export type FailedTurnRecoveryOutcome = NativeSessionRecoveryOutcome;

export type NativeSessionRecoveryOutcome =
  | {
      readonly status: "recovered";
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly attempt: OrchestrationV2RunAttempt;
      /** Set when a two-phase overflow recovery launched native compaction and awaits its completion before resuming. */
      readonly awaitingCompaction?: true;
    }
  | { readonly status: "not_recoverable" }
  | {
      readonly status: "cancelled";
      readonly providerThread?: OrchestrationV2ProviderThread;
      readonly attempt?: OrchestrationV2RunAttempt;
    }
  | { readonly status: "ownership_lost" }
  | {
      readonly status: "failed";
      readonly error: ProviderAdapter.ProviderAdapterError;
      readonly providerThread?: OrchestrationV2ProviderThread;
      readonly attempt?: OrchestrationV2RunAttempt;
    };

// Tool calls that only a live provider process can end.
const processBoundToolCallTypes: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "command_execution",
  "dynamic_tool",
]);

type OpenRunOwnedSubagentProjection = {
  readonly subagents: ReadonlyMap<NodeId, OrchestrationV2Subagent>;
  readonly turnItems: ReadonlyMap<NodeId, SubagentTurnItem>;
  readonly childTurnItems: ReadonlyMap<TurnItemId, OrchestrationV2TurnItem>;
  readonly nodes: ReadonlyMap<NodeId, OrchestrationV2ExecutionNode>;
  readonly linkedChildThreadIds: ReadonlySet<ThreadId>;
};

export type UnsettledWork = {
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
};

type RunOwnedSubagentTerminalStatus = Extract<
  OrchestrationV2Subagent["status"],
  "interrupted" | "failed" | "cancelled"
>;

function isOpenExecutionNodeStatus(status: OrchestrationV2ExecutionNode["status"]): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

function isRunOwnedSubagentTerminalStatus(
  status: ProviderTerminalEvent["status"],
): status is RunOwnedSubagentTerminalStatus {
  return status === "interrupted" || status === "failed" || status === "cancelled";
}

function streamedThreadId(event: ProviderAdapter.ProviderAdapterEvent): ThreadId | null {
  if (event.type === "message.updated") return event.message.threadId;
  if (event.type === "turn_item.updated") return event.turnItem.threadId;
  return null;
}

function childTurnsContinue(terminal: ProviderTerminalEvent): boolean {
  return terminal.status === "failed" && terminal.childTurnsContinue === true;
}

function emptyOpenRunOwnedSubagentProjection(): OpenRunOwnedSubagentProjection {
  return {
    subagents: new Map(),
    turnItems: new Map(),
    childTurnItems: new Map(),
    nodes: new Map(),
    linkedChildThreadIds: new Set(),
  };
}

function withLinkedChildThreadId(
  current: OpenRunOwnedSubagentProjection,
  childThreadId: ThreadId | null,
): OpenRunOwnedSubagentProjection {
  if (childThreadId === null || current.linkedChildThreadIds.has(childThreadId)) {
    return current;
  }
  const linkedChildThreadIds = new Set(current.linkedChildThreadIds);
  linkedChildThreadIds.add(childThreadId);
  return { ...current, linkedChildThreadIds };
}

export const cascadeTerminalizeRunOwnedSubagents = Effect.fn(
  "RunExecutionService.cascadeTerminalizeRunOwnedSubagents",
)(function* (input: {
  readonly run: OrchestrationV2Run;
  readonly open: OpenRunOwnedSubagentProjection;
  readonly status: RunOwnedSubagentTerminalStatus;
  readonly completedAt: DateTime.Utc;
  readonly allocateEventId: () => Effect.Effect<EventId, IdAllocator.IdAllocatorV2AllocationError>;
}): Effect.fn.Return<
  ReadonlyArray<OrchestrationV2DomainEvent>,
  IdAllocator.IdAllocatorV2AllocationError
> {
  const events: Array<OrchestrationV2DomainEvent> = [];
  // Prefer lifetime linkage over currently-open rows: subagent/turn-item
  // snapshots may terminalize before the linked child-thread node settles.
  const childThreadIds = new Set(input.open.linkedChildThreadIds);
  for (const item of [...input.open.subagents.values(), ...input.open.turnItems.values()]) {
    if (item.childThreadId !== null) {
      childThreadIds.add(item.childThreadId);
    }
  }
  const keys = new Set<NodeId>([
    ...input.open.subagents.keys(),
    ...input.open.turnItems.keys(),
    ...input.open.nodes.keys(),
  ]);
  for (const key of keys) {
    const subagent = input.open.subagents.get(key);
    if (subagent !== undefined && !isSettledSubagentStatus(subagent.status)) {
      events.push({
        id: yield* input.allocateEventId(),
        type: "subagent.updated",
        threadId: subagent.threadId,
        runId: input.run.id,
        nodeId: subagent.id,
        driver: subagent.driver,
        providerInstanceId: subagent.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...subagent,
          status: input.status,
          completedAt: input.completedAt,
          updatedAt: input.completedAt,
        },
      });
    }
    const node = input.open.nodes.get(key);
    if (
      node !== undefined &&
      ((node.threadId === input.run.threadId && node.runId === input.run.id) ||
        childThreadIds.has(node.threadId)) &&
      isOpenExecutionNodeStatus(node.status)
    ) {
      events.push({
        id: yield* input.allocateEventId(),
        type: "node.updated",
        threadId: node.threadId,
        runId: node.runId ?? input.run.id,
        nodeId: node.id,
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...node,
          status: input.status,
          completedAt: input.completedAt,
        },
      });
    }
    const turnItem = input.open.turnItems.get(key);
    if (
      turnItem !== undefined &&
      turnItem.runId === input.run.id &&
      !isSettledTurnItemStatus(turnItem.status)
    ) {
      events.push({
        id: yield* input.allocateEventId(),
        type: "turn-item.updated",
        threadId: turnItem.threadId,
        runId: input.run.id,
        ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...turnItem,
          status: input.status,
          completedAt: input.completedAt,
          updatedAt: input.completedAt,
        },
      });
    }
  }
  for (const turnItem of input.open.childTurnItems.values()) {
    if (!childThreadIds.has(turnItem.threadId) || isSettledTurnItemStatus(turnItem.status)) {
      continue;
    }
    events.push({
      id: yield* input.allocateEventId(),
      type: "turn-item.updated",
      threadId: turnItem.threadId,
      runId: turnItem.runId ?? input.run.id,
      ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: input.completedAt,
      payload: {
        ...turnItem,
        ...("streaming" in turnItem ? { streaming: false } : {}),
        status: input.status,
        completedAt: input.completedAt,
        updatedAt: input.completedAt,
      },
    });
  }
  return events;
});

const interruptLostToolCalls = Effect.fn("RunExecutionService.interruptLostToolCalls")(
  function* (input: {
    readonly run: OrchestrationV2Run;
    readonly toolCalls: Iterable<OrchestrationV2TurnItem>;
    readonly completedAt: DateTime.Utc;
    readonly allocateEventId: () => Effect.Effect<
      EventId,
      IdAllocator.IdAllocatorV2AllocationError
    >;
  }) {
    const events: Array<OrchestrationV2DomainEvent> = [];
    for (const toolCall of input.toolCalls) {
      events.push({
        id: yield* input.allocateEventId(),
        type: "turn-item.updated",
        threadId: toolCall.threadId,
        runId: toolCall.runId ?? input.run.id,
        ...(toolCall.nodeId === null ? {} : { nodeId: toolCall.nodeId }),
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...toolCall,
          status: "interrupted",
          completedAt: input.completedAt,
          updatedAt: input.completedAt,
        },
      });
    }
    return events;
  },
);

function finalProviderThreadStatus(
  disposition: ProviderTerminalEvent["threadDisposition"],
): OrchestrationV2ProviderThread["status"] {
  return disposition === "broken" ? "error" : "idle";
}

export function makeProviderEventRoutingState(input: {
  readonly identity: ProviderEventRouteIdentity;
  readonly inheritedBackgroundTurnItems?: ReadonlyArray<InheritedBackgroundTurnItemRoute>;
  readonly providerTurnId: ProviderTurnId | null;
  readonly relatedThreadIds?: ReadonlyArray<ThreadId>;
  readonly relatedProviderThreadIds?: ReadonlyArray<ProviderThreadId>;
}): ProviderEventRoutingState {
  return {
    ownedThreadIds: new Set([input.identity.threadId, ...(input.relatedThreadIds ?? [])]),
    rootTurnEnded: false,
    workflowMemberParents: new Map(),
    ownedProviderThreadIds: new Set([
      input.identity.providerThreadId,
      ...(input.relatedProviderThreadIds ?? []),
    ]),
    ownedProviderTurns:
      input.providerTurnId === null
        ? new Map()
        : new Map([[input.providerTurnId, input.identity.providerThreadId]]),
    inheritedBackgroundTurnItems: new Map(
      (input.inheritedBackgroundTurnItems ?? []).map((item) => [item.id, item.runId]),
    ),
    rootProviderTurnId: input.providerTurnId,
  };
}

// The pump can run ahead of ingestion. Keep every possible child from the point it is
// announced, even across handoffs. The ordered router still checks ownership at consumption.
export function makeProviderSnapshotFilter(
  identity: ProviderEventRouteIdentity,
  relatedThreadIds: ReadonlyArray<ThreadId> = [],
  initialTurnId: ProviderTurnId | null = null,
) {
  const threads = new Set([identity.threadId, ...relatedThreadIds]);
  let rootTurnId = initialTurnId;
  let ended = false;
  const possibleOwner = (item: {
    readonly threadId: ThreadId;
    readonly runId: OrchestrationV2Run["id"] | null;
  }) => item.runId === identity.runId || threads.has(item.threadId);
  return (event: ProviderAdapter.ProviderAdapterEvent) => {
    // Once the root ends, even a rejected event can wake a pending background-work check.
    if (ended) return true;
    switch (event.type) {
      case "app_thread.created": {
        const parent = event.appThread.lineage.parentThreadId;
        if (parent !== null && threads.has(parent)) threads.add(event.appThread.id);
        break;
      }
      case "subagent.updated":
        if (event.subagent.runId === identity.runId && event.subagent.childThreadId !== null)
          threads.add(event.subagent.childThreadId);
        break;
      case "provider_turn.updated":
        if (event.providerTurn.runAttemptId === identity.attemptId)
          rootTurnId = event.providerTurn.id;
        break;
      case "turn.terminal":
        if (event.providerTurnId === rootTurnId) ended = true;
        break;
      case "message.updated":
        return possibleOwner(event.message);
      case "turn_item.updated":
        return possibleOwner(event.turnItem);
      case "node.updated":
        return possibleOwner(event.node);
      case "plan.updated":
        return possibleOwner(event.plan);
    }
    return true;
  };
}

export function routeProviderEvent(
  event: ProviderAdapter.ProviderAdapterEvent,
  input: ProviderEventRouteIdentity,
  state: ProviderEventRoutingState,
): readonly [boolean, ProviderEventRoutingState] {
  const ownsThread = (threadId: ThreadId): boolean => state.ownedThreadIds.has(threadId);
  const ownsChildThread = (threadId: ThreadId): boolean =>
    threadId !== input.threadId && ownsThread(threadId);
  const ownsRun = (runId: string | null): boolean => runId === input.runId;
  // ACP plan ids are session-scoped, so a turn can update a plan an earlier turn of this
  // thread reported. Only an active root turn adopts those rows, never a lingering run.
  const adoptsEarlierPlan = (threadId: ThreadId): boolean =>
    threadId === input.threadId && !state.rootTurnEnded;
  const addProviderThread = (providerThreadId: ProviderThreadId): ProviderEventRoutingState => ({
    ...state,
    ownedProviderThreadIds: new Set([...state.ownedProviderThreadIds, providerThreadId]),
  });
  const addProviderTurn = (
    providerTurnId: ProviderTurnId,
    providerThreadId: ProviderThreadId,
    root: boolean,
  ): ProviderEventRoutingState => ({
    ...state,
    ownedProviderTurns: new Map(state.ownedProviderTurns).set(providerTurnId, providerThreadId),
    rootProviderTurnId: root ? providerTurnId : state.rootProviderTurnId,
  });

  switch (event.type) {
    case "provider_session.updated":
      return [false, state];
    case "app_thread.created": {
      if (event.appThread.id === input.threadId) {
        return [true, state];
      }
      const isOwnedSubagent =
        event.appThread.lineage.relationshipToParent === "subagent" &&
        event.appThread.lineage.parentThreadId !== null &&
        ownsThread(event.appThread.lineage.parentThreadId) &&
        (!state.rootTurnEnded ||
          state.workflowMemberParents.get(event.appThread.id) ===
            event.appThread.lineage.parentThreadId);
      if (!isOwnedSubagent) {
        return [false, state];
      }
      return [
        true,
        {
          ...state,
          ownedThreadIds: new Set([...state.ownedThreadIds, event.appThread.id]),
        },
      ];
    }
    case "thread_model_selection.updated":
      return [event.threadId === input.threadId, state];
    case "provider_thread.updated": {
      const belongs =
        state.ownedProviderThreadIds.has(event.providerThread.id) ||
        (event.providerThread.appThreadId !== null && ownsThread(event.providerThread.appThreadId));
      return belongs ? [true, addProviderThread(event.providerThread.id)] : [false, state];
    }
    case "provider_turn.updated": {
      const isRoot = event.providerTurn.runAttemptId === input.attemptId;
      const belongs =
        isRoot ||
        (event.providerTurn.providerThreadId !== input.providerThreadId &&
          state.ownedProviderThreadIds.has(event.providerTurn.providerThreadId)) ||
        state.ownedProviderTurns.has(event.providerTurn.id) ||
        (event.threadId !== undefined && ownsChildThread(event.threadId));
      return belongs
        ? [
            true,
            addProviderTurn(event.providerTurn.id, event.providerTurn.providerThreadId, isRoot),
          ]
        : [false, state];
    }
    case "node.updated": {
      const belongs =
        ownsRun(event.node.runId) ||
        ownsChildThread(event.node.threadId) ||
        ((event.node.kind === "todo_list" || event.node.kind === "plan") &&
          adoptsEarlierPlan(event.node.threadId));
      if (!belongs || event.node.providerThreadId === null) {
        return [belongs, state];
      }
      return [true, addProviderThread(event.node.providerThreadId)];
    }
    case "subagent.updated": {
      const moved = event.subagent;
      if (
        moved.origin === "provider_native" &&
        moved.threadId === input.threadId &&
        moved.runId !== null &&
        !ownsRun(moved.runId) &&
        moved.childThreadId !== null &&
        ownsChildThread(moved.childThreadId)
      ) {
        const ownedThreadIds = new Set(state.ownedThreadIds);
        ownedThreadIds.delete(moved.childThreadId);
        const ownedProviderThreadIds = new Set(state.ownedProviderThreadIds);
        if (moved.providerThreadId !== null) ownedProviderThreadIds.delete(moved.providerThreadId);
        const ownedProviderTurns = new Map(state.ownedProviderTurns);
        for (const [turnId, threadId] of ownedProviderTurns) {
          if (threadId === moved.providerThreadId) ownedProviderTurns.delete(turnId);
        }
        return [false, { ...state, ownedThreadIds, ownedProviderThreadIds, ownedProviderTurns }];
      }
      const belongs = ownsRun(event.subagent.runId) || ownsChildThread(event.subagent.threadId);
      const coordinator = event.subagent;
      // Resumes reattribute child threads to the live run, which may not have observed their creation.
      const adopted =
        ownsRun(coordinator.runId) &&
        !state.rootTurnEnded &&
        isOrchestrationV2WorkActive(coordinator.status) &&
        coordinator.origin === "provider_native" &&
        coordinator.childThreadId !== null &&
        !ownsThread(coordinator.childThreadId)
          ? {
              ...state,
              ownedThreadIds: new Set([...state.ownedThreadIds, coordinator.childThreadId]),
            }
          : state;
      if (
        !ownsRun(coordinator.runId) ||
        coordinator.workflow === undefined ||
        coordinator.childThreadId === null
      ) {
        return [belongs, adopted];
      }
      const workflowMemberParents = new Map(state.workflowMemberParents);
      for (const member of coordinator.workflow.agents) {
        if (member.childThreadId !== undefined) {
          workflowMemberParents.set(member.childThreadId, coordinator.childThreadId);
        }
      }
      return [true, { ...adopted, workflowMemberParents }];
    }
    case "message.updated":
      return [ownsRun(event.message.runId) || ownsChildThread(event.message.threadId), state];
    case "steer.updated":
      return [ownsRun(event.runId), state];
    case "turn_item.updated": {
      if (
        ownsRun(event.turnItem.runId) ||
        ownsChildThread(event.turnItem.threadId) ||
        ((event.turnItem.type === "todo_list" || event.turnItem.type === "proposed_plan") &&
          adoptsEarlierPlan(event.turnItem.threadId))
      ) {
        return [true, state];
      }
      const inheritedRunId = state.inheritedBackgroundTurnItems.get(event.turnItem.id);
      const isInheritedBackgroundItem =
        event.turnItem.threadId === input.threadId &&
        event.turnItem.runId !== null &&
        event.turnItem.runId === inheritedRunId &&
        backgroundCapableTurnItemTypes.has(event.turnItem.type);
      if (!isInheritedBackgroundItem) {
        return [false, state];
      }
      if (!isSettledTurnItemStatus(event.turnItem.status)) {
        return [true, state];
      }
      const inheritedBackgroundTurnItems = new Map(state.inheritedBackgroundTurnItems);
      inheritedBackgroundTurnItems.delete(event.turnItem.id);
      return [true, { ...state, inheritedBackgroundTurnItems }];
    }
    case "plan.updated":
      return [
        ownsRun(event.plan.runId) ||
          ownsChildThread(event.plan.threadId) ||
          adoptsEarlierPlan(event.plan.threadId),
        state,
      ];
    case "runtime_request.updated":
      return [
        (event.threadId !== undefined && ownsChildThread(event.threadId)) ||
          (event.runtimeRequest.providerTurnId !== null &&
            state.ownedProviderTurns.has(event.runtimeRequest.providerTurnId)),
        state,
      ];
    case "background_work.updated":
      return [state.ownedProviderTurns.has(event.providerTurnId), state];
    case "background_work.lost":
    case "command_output.delta":
    case "prompt_suggestion.updated":
      // The session manager handles these itself; runs never see them.
      return [false, state];
    case "turn.terminal":
      return event.providerTurnId === state.rootProviderTurnId
        ? [true, { ...state, rootTurnEnded: true }]
        : [false, state];
  }
}

export class RunExecutionStartError extends Schema.TaggedError<RunExecutionStartError>()(
  "RunExecutionStartError",
  {
    commandId: CommandId,
    runId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to start orchestration V2 run execution ${this.runId}.`;
  }
}

const isProviderEventStreamError = Schema.is(ProviderAdapter.ProviderAdapterEventStreamError);

export class RunExecutionIngestError extends Schema.TaggedError<RunExecutionIngestError>()(
  "RunExecutionIngestError",
  {
    runId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed while ingesting orchestration V2 run execution ${this.runId}.`;
  }
}
const isRunExecutionIngestError = Schema.is(RunExecutionIngestError);

function hasUniqueViolation(cause: Cause.Cause<unknown>): boolean {
  const seen = new Set<unknown>();
  let value: unknown = Cause.squash(cause);
  while (Predicate.isObject(value) && !seen.has(value)) {
    seen.add(value);
    if (SqlError.isSqlError(value) && value.reason._tag === "UniqueViolation") return true;
    value = value.cause;
  }
  return false;
}

export const RunExecutionServiceV2Error = Schema.Union([
  RunExecutionStartError,
  RunExecutionIngestError,
]);
export type RunExecutionServiceV2Error = typeof RunExecutionServiceV2Error.Type;

export interface RunExecutionServiceV2StartRootRunInput {
  readonly tryModelFallback?: (request: FallbackRequest) => Effect.Effect<FallbackOutcome>;
  readonly releaseModelProbe?: () => void;
  readonly onModelProbeStarted?: () => void;
  readonly finishModelProbe?: (success: boolean, at: number) => void;
  readonly outcomeUnknown?: (cause: unknown) => boolean;
  readonly commandId: CommandId;
  readonly appThread: OrchestrationV2AppThread;
  readonly providerSessionId: ProviderSessionId;
  readonly session: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly checkpointScope: OrchestrationV2CheckpointScope;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly attempt: OrchestrationV2RunAttempt;
  readonly attemptId: RunAttemptId;
  /** Waits for a baseline started with `forkBaseline`; without it the run captures one itself. */
  readonly baseline?: Effect.Effect<void>;
  readonly providerTurnOrdinal: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly resume?: boolean;
  readonly loadInheritedBackgroundTurnItems?: () => Effect.Effect<
    ReadonlyArray<InheritedBackgroundTurnItemRoute>,
    unknown
  >;
  readonly relatedThreadIds?: ReadonlyArray<ThreadId>;
  readonly relatedProviderThreadIds?: ReadonlyArray<ProviderThreadId>;
  readonly readLatestProviderTurnOrdinal?: ProviderAdapter.ProviderAdapterTurnInput["readLatestProviderTurnOrdinal"];
  readonly reserveProviderTurnOrdinal?: ProviderAdapter.ProviderAdapterTurnInput["reserveProviderTurnOrdinal"];
  readonly shouldStartProviderTurn?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly shouldFinalizeRun?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean, never>;
  readonly loadRunInterruptReason?: () => Effect.Effect<string | undefined, never>;
  readonly hasWorkspaceMoved?: () => Effect.Effect<boolean, never>;
  /** Restores inline context handoffs if the provider drops this turn's prompt before persisting it. */
  readonly loadDroppedInlineHandoffs?: () => Effect.Effect<
    ReadonlyArray<OrchestrationV2ContextHandoff>,
    never
  >;
  /**
   * Stored rows of a thread's unsettled work. Work a dead runtime left is ended from these, since
   * Stop may have settled it after the snapshots this run holds.
   */
  readonly loadUnsettledWork?: (
    threadId: ThreadId,
    nodeIds: ReadonlyArray<NodeId>,
  ) => Effect.Effect<UnsettledWork, ProjectionStoreV2Error>;
  /**
   * Runs the turn in a fresh native session when its start or initial terminal found the
   * native session gone before any side effects, returning an explicit recovery outcome.
   */
  readonly recoverLostNativeSession?: (
    turnInput: ProviderAdapter.ProviderAdapterTurnInput,
    error: NativeSessionRecoveryReason,
    options?: { readonly reserveRecoveryBudget?: () => Effect.Effect<boolean> },
  ) => Effect.Effect<NativeSessionRecoveryOutcome, ProviderAdapter.ProviderAdapterError>;
  /** Root run id of the logical task chain (across restart continuations) for persistent recovery budgets. */
  readonly recoveryRootRunId?: RunId;
  /**
   * Recovers a failed provider turn via in-place retry, clean-session handoff, or compaction
   * using hidden internal continuation signals instead of fake user messages.
   */
  readonly recoverFailedTurn?: (
    turnInput: ProviderAdapter.ProviderAdapterTurnInput,
    request: FailedTurnRecoveryRequest,
  ) => Effect.Effect<FailedTurnRecoveryOutcome, ProviderAdapter.ProviderAdapterError>;
  readonly message: ProviderAdapter.ProviderAdapterTurnMessage;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy;
}

type RunBaselineInput = Pick<
  RunExecutionServiceV2StartRootRunInput,
  "appThread" | "run" | "checkpointScope"
> & { readonly sourceOrdinalWithinScope?: number | undefined };

export interface RunExecutionServiceV2Shape {
  readonly startRootRun: (
    input: RunExecutionServiceV2StartRootRunInput,
  ) => Effect.Effect<void, RunExecutionServiceV2Error>;
  /**
   * Starts the run's baseline capture on a child fiber so it overlaps provider session startup.
   * Pass the returned effect to `startRootRun`, which awaits it before prompting the provider.
   */
  readonly forkBaseline: (input: RunBaselineInput) => Effect.Effect<Effect.Effect<void>>;
}

export class RunExecutionServiceV2 extends Context.Service<
  RunExecutionServiceV2,
  RunExecutionServiceV2Shape
>()("t3/orchestration-v2/RunExecutionService/RunExecutionServiceV2") {}

export const layer: Layer.Layer<
  RunExecutionServiceV2,
  never,
  | DelegateLaunches.DelegateLaunches
  | CheckpointService.CheckpointServiceV2
  | ThreadViewers
  | EventSink.EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ServerSettings.ServerSettingsService
  | McpAppModelContext.McpAppModelContext
  | PreviewAgentActivity.PreviewAgentActivity
  | TurnItemPositionStore.TurnItemPositionStoreV2
  | ThreadCommandExecutor.ThreadCommandExecutor
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
> = Layer.effect(
  RunExecutionServiceV2,
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const launches = yield* DelegateLaunches.DelegateLaunches;
    const checkpointService = yield* CheckpointService.CheckpointServiceV2;
    const viewers = yield* ThreadViewers;
    const eventSink = yield* EventSink.EventSinkV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const backgroundCompactionEnabled = serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.backgroundCompactionEnabled),
      Effect.orElseSucceed(() => true),
    );
    const mcpAppModelContext = yield* McpAppModelContext.McpAppModelContext;
    const previewAgentActivity = yield* PreviewAgentActivity.PreviewAgentActivity;
    const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
    const finalizationObserver = yield* RunFinalizationService.RunFinalizationObserver;
    const turnAnalytics = yield* ProviderUsageAnalytics.ProviderTurnAnalytics;
    const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const recoveryStore = yield* RuntimeRecoveryStore;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    // A stalled read (an unresponsive mount) must not hold the run's event stream.
    const readMediaSizes = (markdown: string, workspaceRoot: string) =>
      readMessageMediaSizes(markdown, workspaceRoot).pipe(
        Effect.provideService(Path.Path, path),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        // Detached: a stuck file open finishes uninterruptibly, so the deadline waits on the join.
        Effect.forkDetach,
        Effect.flatMap((read) =>
          Fiber.join(read).pipe(
            Effect.timeoutOption("2 seconds"),
            Effect.tap((sizes) =>
              Option.isNone(sizes) ? Effect.forkDetach(Fiber.interrupt(read)) : Effect.void,
            ),
          ),
        ),
        Effect.map(Option.getOrUndefined),
      );

    const writeFinalRunEvents = Effect.fn("RunExecutionService.writeFinalRunEvents")(
      function* (input: {
        readonly run: OrchestrationV2Run;
        readonly rootNode: OrchestrationV2ExecutionNode;
        readonly checkpointScope: OrchestrationV2CheckpointScope;
        readonly providerThread: OrchestrationV2ProviderThread;
        readonly attempt: OrchestrationV2RunAttempt;
        readonly shouldFinalizeRun?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
        readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean, never>;
        readonly loadRunInterruptReason?: () => Effect.Effect<string | undefined, never>;
        readonly openRunOwnedSubagents?: OpenRunOwnedSubagentProjection;
        readonly openRunOwnedSubagentsTerminal?: ProviderTerminalEvent;
        // Root turn snapshot written with the run when T3 ends the run itself.
        readonly abandonedProviderTurn?: OrchestrationV2ProviderTurn;
        // Stored root tool calls still open when the provider runtime was lost; nothing else ends them.
        readonly lostToolCalls?: ReadonlyArray<OrchestrationV2TurnItem>;
        readonly restoredHandoffs?: ReadonlyArray<OrchestrationV2ContextHandoff>;
        readonly terminal: ProviderTerminalEvent;
        readonly completedAt?: DateTime.Utc;
        readonly failureItemPersisted: boolean;
        readonly refreshAfterTurn: Effect.Effect<void>;
        readonly writeIfRunCurrent?: {
          readonly activeAttemptId: RunAttemptId;
          readonly expectedStatus: OrchestrationV2Run["status"];
          readonly unlessInterruptRequested?: boolean;
        };
      }) {
        const completedAt = input.completedAt ?? (yield* DateTime.now);
        const finalizedAttempt: OrchestrationV2RunAttempt = {
          ...input.attempt,
          status: input.terminal.status,
          completedAt,
        };
        const allocateEventId = () => idAllocator.allocate.event({ threadId: input.run.threadId });
        const buildRestoredHandoffEvents = () =>
          input.terminal.promptDropped === true &&
          input.restoredHandoffs !== undefined &&
          input.restoredHandoffs.length > 0
            ? Effect.forEach(input.restoredHandoffs, (handoff) =>
                Effect.map(allocateEventId(), (id) => ({
                  id,
                  type: "context-handoff.updated" as const,
                  threadId: input.run.threadId,
                  runId: input.run.id,
                  providerInstanceId: input.run.providerInstanceId,
                  occurredAt: completedAt,
                  payload: { ...handoff, updatedAt: completedAt },
                })),
              )
            : Effect.succeed([]);
        const shouldFinalizeRun =
          input.shouldFinalizeRun === undefined ? true : yield* input.shouldFinalizeRun();
        if (!shouldFinalizeRun) {
          const restoredHandoffEvents = yield* buildRestoredHandoffEvents();
          const unpairedInterruptEvents =
            input.terminal.status === "interrupted" &&
            (input.hasUnpairedRunInterruptRequest === undefined
              ? false
              : yield* input.hasUnpairedRunInterruptRequest())
              ? [
                  {
                    id: yield* allocateEventId(),
                    type: "turn-item.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: makeInterruptResultTurnItem({
                      idAllocator,
                      run: input.run,
                      rootNode: input.rootNode,
                      providerThread: input.providerThread,
                      reason:
                        input.loadRunInterruptReason === undefined
                          ? undefined
                          : yield* input.loadRunInterruptReason(),
                      completedAt,
                    }),
                  },
                ]
              : [];
          const earlyEvents = [...unpairedInterruptEvents, ...restoredHandoffEvents];
          if (earlyEvents.length > 0) {
            yield* eventSink.writeWithEffects({
              effects: [],
              events: earlyEvents,
            });
            yield* input.refreshAfterTurn;
          }
          return false;
        }
        // A provider can announce a running turn and then reject the prompt.
        if (input.terminal.promptDropped && input.run.restartContinuationOfRunId !== undefined) {
          yield* Effect.logWarning("orchestration-v2.restart-continuation.prompt-dropped", {
            threadId: input.run.threadId,
            sourceRunId: input.run.restartContinuationOfRunId,
            runId: input.run.id,
          });
        }
        const reason =
          input.terminal.status === "interrupted"
            ? ((input.loadRunInterruptReason === undefined
                ? undefined
                : yield* input.loadRunInterruptReason()) ?? input.terminal.reason)
            : undefined;
        const open = input.openRunOwnedSubagents ?? emptyOpenRunOwnedSubagentProjection();
        const hasOpenSubagentProjection =
          open.subagents.size > 0 ||
          open.turnItems.size > 0 ||
          open.childTurnItems.size > 0 ||
          open.nodes.size > 0;
        const subagentTerminal = input.openRunOwnedSubagentsTerminal ?? input.terminal;
        const cascadedSubagentEvents =
          isRunOwnedSubagentTerminalStatus(subagentTerminal.status) &&
          !childTurnsContinue(subagentTerminal) &&
          hasOpenSubagentProjection
            ? yield* cascadeTerminalizeRunOwnedSubagents({
                run: input.run,
                open,
                status: subagentTerminal.status,
                completedAt,
                allocateEventId,
              })
            : [];
        // The run settles now; turn-end checkpoint capture follows on this thread's effect lane.
        const persistedStatus = input.terminal.status;
        // Omit delegatedCompletion; the startup snapshot must not overwrite newer acknowledgements, successors, or Stop barriers.
        const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } =
          input.run;
        const finalizedRun: OrchestrationV2Run = {
          ...runWithoutDelegatedCompletion,
          status: persistedStatus,
          completedAt,
        };
        const finalizedRootNode: OrchestrationV2ExecutionNode = {
          ...input.rootNode,
          status: persistedStatus,
          completedAt,
          checkpointScopeId: input.checkpointScope.id,
        };
        const finalizedProviderThread: OrchestrationV2ProviderThread = {
          ...input.providerThread,
          status: finalProviderThreadStatus(input.terminal.threadDisposition),
          updatedAt: completedAt,
        };
        const restoredHandoffEvents = yield* buildRestoredHandoffEvents();
        const runEventId = yield* allocateEventId();
        const nodeEventId = yield* allocateEventId();
        const providerThreadEventId = yield* allocateEventId();
        const checkpointCaptureCommandId = CommandId.make(
          `command:effect:checkpoint.capture:${input.run.id}`,
        );
        // Every settled run, failed or stopped included, captures a rollback point for the next message; enqueue before later starts on this effect lane.
        const finalization = {
          // Stored usage is never older than this run's snapshot, and a report that arrived
          // after the turn settled may only be in the store.
          keepStoredContextUsage: true,
          effects: [
            {
              id: `effect:checkpoint.capture:${input.run.id}`,
              commandId: checkpointCaptureCommandId,
              threadId: input.run.threadId,
              request: {
                type: "checkpoint.capture" as const,
                runId: input.run.id,
                scopeId: input.checkpointScope.id,
              },
            },
          ],
          events: [
            ...cascadedSubagentEvents,
            ...(yield* interruptLostToolCalls({
              run: input.run,
              toolCalls: input.lostToolCalls ?? [],
              completedAt,
              allocateEventId,
            })),
            ...(input.abandonedProviderTurn === undefined
              ? []
              : [
                  {
                    id: yield* allocateEventId(),
                    type: "provider-turn.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: input.abandonedProviderTurn,
                  },
                ]),
            {
              id: yield* allocateEventId(),
              type: "run-attempt.updated" as const,
              threadId: input.run.threadId,
              runId: input.run.id,
              nodeId: input.rootNode.id,
              providerInstanceId: input.run.providerInstanceId,
              occurredAt: completedAt,
              payload: finalizedAttempt,
            },
            ...(input.terminal.status === "interrupted"
              ? [
                  {
                    id: yield* allocateEventId(),
                    type: "turn-item.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: makeInterruptResultTurnItem({
                      idAllocator,
                      run: input.run,
                      rootNode: input.rootNode,
                      providerThread: input.providerThread,
                      reason,
                      completedAt,
                    }),
                  },
                ]
              : []),
            // Codex reports a hook that stops the turn as completed; keep its reason visible.
            ...(input.terminal.status === "completed" && input.terminal.reason !== undefined
              ? [
                  {
                    id: yield* allocateEventId(),
                    type: "turn-item.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: {
                      id: idAllocator.derive.runSignalTurnItem({
                        runId: input.run.id,
                        signal: PROVIDER_STOP_REASON_SIGNAL,
                      }),
                      threadId: input.run.threadId,
                      runId: input.run.id,
                      nodeId: input.rootNode.id,
                      providerThreadId: input.providerThread.id,
                      providerTurnId: input.rootNode.providerTurnId,
                      nativeItemRef: null,
                      parentItemId: null,
                      ordinal: input.run.ordinal * 100 + 98,
                      status: "completed" as const,
                      title: "Stopped by the provider",
                      startedAt: completedAt,
                      completedAt,
                      updatedAt: completedAt,
                      type: "system_notice" as const,
                      level: "warning" as const,
                      message: input.terminal.reason,
                    },
                  },
                ]
              : []),
            ...(input.terminal.status === "failed" && !input.failureItemPersisted
              ? [
                  {
                    id: yield* allocateEventId(),
                    type: "turn-item.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: makeProviderFailureTurnItem({
                      ...(input.terminal.failureItemId === undefined
                        ? {}
                        : { id: input.terminal.failureItemId }),
                      driver: input.terminal.driver,
                      threadId: input.run.threadId,
                      runId: input.run.id,
                      nodeId: input.rootNode.id,
                      providerThreadId: input.terminal.providerThreadId,
                      providerTurnId: input.terminal.providerTurnId,
                      itemOrdinal: input.terminal.failureItemOrdinal,
                      failure: input.terminal.failure,
                      occurredAt: completedAt,
                    }),
                  },
                ]
              : []),
            {
              id: runEventId,
              type: "run.updated",
              threadId: input.run.threadId,
              runId: input.run.id,
              nodeId: input.rootNode.id,
              providerInstanceId: input.run.providerInstanceId,
              occurredAt: completedAt,
              payload: finalizedRun,
            },
            {
              id: nodeEventId,
              type: "node.updated",
              threadId: input.run.threadId,
              runId: input.run.id,
              nodeId: input.rootNode.id,
              providerInstanceId: input.run.providerInstanceId,
              occurredAt: completedAt,
              payload: finalizedRootNode,
            },
            {
              id: providerThreadEventId,
              type: "provider-thread.updated",
              threadId: input.run.threadId,
              providerInstanceId: input.run.providerInstanceId,
              occurredAt: completedAt,
              payload: finalizedProviderThread,
            },
            ...restoredHandoffEvents,
          ],
        } satisfies Parameters<typeof eventSink.writeWithEffects>[0];
        if (input.writeIfRunCurrent !== undefined) {
          const result = yield* eventSink.writeIfRunCurrent({
            threadId: input.run.threadId,
            runId: input.run.id,
            activeAttemptId: input.writeIfRunCurrent.activeAttemptId,
            expectedStatus: input.writeIfRunCurrent.expectedStatus,
            ...(input.writeIfRunCurrent.unlessInterruptRequested === true
              ? {
                  unlessInterruptRequested: {
                    requestId: idAllocator.derive.runSignalTurnItem({
                      runId: input.run.id,
                      signal: "interrupt-request",
                    }),
                    resultId: idAllocator.derive.runSignalTurnItem({
                      runId: input.run.id,
                      signal: "interrupt-result",
                    }),
                  },
                }
              : {}),
            events: finalization.events,
            effects: finalization.effects,
            // A failed attempt can leave a steer waiting forever ahead of its checkpoint.
            ...(persistedStatus === "failed"
              ? {
                  cancelUnsettledEffects: {
                    effectTypes: ["provider-turn.steer"],
                    reason: `Run ${input.run.id} failed during steer delivery.`,
                  },
                }
              : {}),
            keepStoredContextUsage: true,
          });
          if (!result.committed) {
            if (restoredHandoffEvents.length > 0) {
              yield* eventSink.writeWithEffects({
                effects: [],
                events: restoredHandoffEvents,
              });
              yield* input.refreshAfterTurn;
            }
            return false;
          }
        } else {
          yield* eventSink.writeWithEffects(finalization);
        }
        yield* turnAnalytics.runSettled({
          runId: input.run.id,
          status: input.terminal.status,
          completedAt,
          childrenRunning: hasOpenSubagentProjection && cascadedSubagentEvents.length === 0,
        });
        yield* input.refreshAfterTurn;
        return true;
      },
    );

    const captureRunBaseline = Effect.fn("RunExecutionService.captureBaseline")(function* (
      input: RunBaselineInput,
    ) {
      // Side chats share the parent's worktree; a snapshot would capture the parent's edits.
      if (input.appThread.lineage.sideChat === true) return;
      yield* checkpointService
        .captureBaseline({
          scope: input.checkpointScope,
          ordinalWithinScope: Math.max(0, input.run.ordinal - 1),
          sourceOrdinalWithinScope: input.sourceOrdinalWithinScope,
          thread: input.appThread,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "orchestration V2 checkpoint baseline capture failed; starting provider without a baseline",
                  { runId: input.run.id, cause },
                ),
          ),
        );
    });

    return RunExecutionServiceV2.of({
      forkBaseline: (input) =>
        captureRunBaseline(input).pipe(
          Effect.forkChild({ startImmediately: true }),
          Effect.map(Fiber.join),
        ),
      startRootRun: Effect.fn("RunExecutionService.startRootRun")(function* (input) {
        const rootTurnOrigin: ProviderUsageAnalytics.ProviderTurnOrigin = {
          createdBy: input.message.createdBy,
          creationSource: input.message.creationSource,
          scheduled: input.message.scheduledTaskId !== undefined,
          subagent: input.appThread.lineage.relationshipToParent === "subagent",
        };
        // Startup failure and stream shutdown can report the same attempt.
        const refreshAfterTurn = yield* Effect.cached(
          finalizationObserver.refreshAfterTurn(input.appThread.projectId).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("failed to refresh pull requests after run termination", {
                threadId: input.run.threadId,
                runId: input.run.id,
                cause,
              }),
            ),
          ),
        );
        const failedProviderTurnId =
          input.attempt.providerTurnId ??
          idAllocator.derive.providerTurn({
            driver: input.providerThread.driver,
            nativeTurnId: `failed:${input.attempt.id}`,
          });
        const makeFailedTerminalEvent = (
          failure: OrchestrationV2ProviderFailure,
          failureItemOrdinal: number,
        ): ProviderTerminalEvent => ({
          type: "turn.terminal",
          driver: input.providerThread.driver,
          providerThreadId: input.providerThread.id,
          providerTurnId: failedProviderTurnId,
          runOrdinal: input.run.ordinal,
          failureItemOrdinal,
          status: "failed",
          failure,
          threadDisposition: "reusable",
        });
        const responseStreamingMode = yield* Effect.gen(function* () {
          const responseStreamingMode = yield* serverSettings.getSettings.pipe(
            Effect.map(
              (settings) =>
                resolveProjectSettings(settings, input.appThread.projectId).settings
                  .responseStreamingMode,
            ),
          );
          yield* input.baseline ?? captureRunBaseline(input);
          if (
            input.shouldStartProviderTurn !== undefined &&
            !(yield* input.shouldStartProviderTurn())
          ) {
            return null;
          }
          return responseStreamingMode;
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              if (Cause.hasInterruptsOnly(cause)) {
                return yield* Effect.failCause(cause);
              }
              yield* Effect.logError("orchestration V2 run preparation failed", {
                runId: input.run.id,
                cause,
              });
              yield* writeFinalRunEvents({
                run: input.run,
                rootNode: input.rootNode,
                checkpointScope: input.checkpointScope,
                providerThread: input.providerThread,
                attempt: input.attempt,
                terminal: makeFailedTerminalEvent(
                  makeProviderFailure({
                    cause: Cause.squash(cause),
                    message: "Run preparation failed.",
                    class: "unknown",
                  }),
                  input.providerTurnOrdinal * 100 + 1,
                ),
                failureItemPersisted: false,
                refreshAfterTurn,
                writeIfRunCurrent: {
                  activeAttemptId: input.attemptId,
                  expectedStatus: "running",
                },
              });
              return null;
            }),
          ),
          Effect.mapError(
            (cause) =>
              new RunExecutionStartError({
                commandId: input.commandId,
                runId: input.run.id,
                cause,
              }),
          ),
        );
        if (responseStreamingMode === null) {
          return;
        }
        const terminalEvent = yield* Ref.make<ProviderTerminalEvent | null>(null);
        const latestTurnItemOrdinal = yield* Ref.make(input.providerTurnOrdinal * 100);
        const latestProviderThread = yield* Ref.make(input.providerThread);
        const latestAttempt = yield* Ref.make(input.attempt);
        const latestRootProviderTurn = yield* Ref.make<OrchestrationV2ProviderTurn | null>(null);
        // Later root turns in one attempt are provider continuations, such as Codex goal turns.
        let firstRootProviderTurnId: ProviderTurnId | undefined;
        const analyticsContext = {
          runId: input.run.id,
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimePolicy.runtimeMode,
          interactionMode: input.runtimePolicy.interactionMode,
          origin: rootTurnOrigin,
          ...(input.run.restartContinuationOfRunId === undefined
            ? {}
            : { restartContinuation: true }),
        } satisfies ProviderUsageAnalytics.ProviderTurnAnalyticsContext;
        if (input.attempt.reason === "initial") {
          yield* turnAnalytics.runStarted({
            runId: input.run.id,
            driver: input.providerThread.driver,
            context: { ...analyticsContext, segment: "initial" },
          });
        }
        const routeIdentity: ProviderEventRouteIdentity = {
          threadId: input.run.threadId,
          runId: input.run.id,
          attemptId: input.attempt.id,
          providerThreadId: input.providerThread.id,
        };
        const eventSubscription =
          input.session.subscribeEvents === undefined
            ? { events: input.session.events, close: Effect.void }
            : yield* input.session.subscribeEvents(
                input.session.providerSession.capabilities.sessions
                  .supportsMultipleProviderThreadsPerSession
                  ? makeProviderSnapshotFilter(
                      routeIdentity,
                      input.relatedThreadIds,
                      input.attempt.providerTurnId,
                    )
                  : undefined,
              );
        let currentEventSubscription = eventSubscription;
        const inheritedBackgroundTurnItems = yield* (
          input.loadInheritedBackgroundTurnItems?.() ?? Effect.succeed([])
        ).pipe(
          Effect.onError(() => eventSubscription.close),
          Effect.mapError(
            (cause) =>
              new RunExecutionStartError({
                commandId: input.commandId,
                runId: input.run.id,
                cause,
              }),
          ),
        );
        const inheritedBackgroundTurnItemsById = new Map(
          inheritedBackgroundTurnItems.map((item) => [item.id, item.runId]),
        );
        const eventRouting = yield* Ref.make<ProviderEventRoutingState>(
          makeProviderEventRoutingState({
            identity: routeIdentity,
            inheritedBackgroundTurnItems,
            providerTurnId: input.attempt.providerTurnId,
            ...(input.relatedThreadIds === undefined
              ? {}
              : { relatedThreadIds: input.relatedThreadIds }),
            ...(input.relatedProviderThreadIds === undefined
              ? {}
              : { relatedProviderThreadIds: input.relatedProviderThreadIds }),
          }),
        );
        const rootTerminalSeen = yield* Ref.make(false);
        const rootRunFinalized = yield* Ref.make(false);
        const providerThreadOwnerLost = yield* Ref.make(false);
        const pendingFallback = yield* Ref.make<ProviderTerminalEvent | null>(null);
        const pendingStaleSessionRecovery = yield* Ref.make<ProviderTerminalEvent | null>(null);
        type PendingAutoRecoveryState = {
          readonly terminal: Extract<ProviderTerminalEvent, { readonly status: "failed" }>;
          readonly classification: RuntimeRecoveryClassification;
          readonly decision: Extract<RecoveryPlanDecision, { readonly decision: "recover" }>;
          readonly hadProgress: boolean;
        };
        type PendingCompactionResumeState = {
          readonly originalTerminal: Extract<ProviderTerminalEvent, { readonly status: "failed" }>;
          readonly attemptNumber: number;
          readonly maxAttempts: number;
          readonly hadProgress: boolean;
          readonly skipOriginalAttachments: boolean;
        };
        const pendingAutoRecovery = yield* Ref.make<PendingAutoRecoveryState | null>(null);
        const pendingCompactionResume = yield* Ref.make<PendingCompactionResumeState | null>(null);
        const taskRecoveryKey = makeTaskRecoveryKey(
          input.run.threadId,
          input.recoveryRootRunId ?? input.run.id,
        );
        const initialRecoveryBudget = yield* recoveryStore.getBudget(taskRecoveryKey);
        const externalWriteLedger = new ExternalWriteLedger(initialRecoveryBudget.externalWrites);
        const completedToolIds = new Set<TurnItemId>();
        const completedStepSummaries = new Map<string, string>();
        const openStreamingMessages = new Map<string, OrchestrationV2ConversationMessage>();
        const openStreamingTurnItems = new Map<TurnItemId, OrchestrationV2TurnItem>();
        let currentProviderTurnOrdinal = input.providerTurnOrdinal;
        let activeRecoveryRetryItem: {
          readonly id: TurnItemId;
          readonly itemOrdinal: number;
          readonly startedAt: DateTime.Utc;
          readonly failure: OrchestrationV2ProviderFailure;
          readonly retry: OrchestrationV2ProviderRetry;
        } | null = null;
        let staleSessionRetryCount = 0;
        let rootTurnHadSideEffects = false;
        const rootTurnAssistantTexts = new Map<string, string>();
        let currentTurnInput: ProviderAdapter.ProviderAdapterTurnInput | undefined;
        const pendingBackgroundProviderTurns = new Set<ProviderTurnId>();
        const activeChildProviderTurns = yield* Ref.make<ReadonlySet<ProviderTurnId>>(new Set());
        const activeChildSubagents = yield* Ref.make<ReadonlyMap<NodeId, ThreadId>>(new Map());
        const activeBackgroundTurnItems = yield* Ref.make<
          ReadonlySet<OrchestrationV2TurnItem["id"]>
        >(new Set(inheritedBackgroundTurnItemsById.keys()));
        const openRunOwnedSubagents = yield* Ref.make(emptyOpenRunOwnedSubagentProjection());
        // Open tool calls on the root thread, to end from their stored rows if the runtime is lost.
        const openRootToolCalls = new Set<TurnItemId>();
        // The last stored root snapshot still reports background work, by flag or task roster.
        let rootSnapshotPendingWork = false;
        // Owned child threads whose last snapshot reported pending work, such as a queued native
        // continuation. Unlike the root's, these must hold the stream past owner loss.
        const childSnapshotPendingWork = new Set<ProviderThreadId>();
        let rootTurnOwnershipChecked = false;
        const usage = makeTurnUsageCheckpoints();
        // The turn and threshold whose background compaction trigger was last stored at once.
        let compactionTrigger: string | undefined;
        const assistantStreaming = makeAssistantStreamingFilter(responseStreamingMode);
        // Set when ingestion ends or finalization settles the run's open items, which a later
        // streaming snapshot must not reopen.
        let idleFlushClosed = false;
        const workspaceHandedOff = Effect.suspend(() =>
          input.shouldFinalizeRun === undefined || input.hasWorkspaceMoved === undefined
            ? Effect.succeed(false)
            : input.hasWorkspaceMoved(),
        );
        const finalizeRootRun = Effect.fn("RunExecutionService.finalizeRootRun")(function* (
          terminal: ProviderTerminalEvent,
          abandonedProviderTurn?: OrchestrationV2ProviderTurn,
          options?: { readonly failureItemPersisted?: boolean },
        ) {
          if (yield* Ref.get(rootRunFinalized)) {
            return;
          }
          const providerThread = yield* Ref.get(latestProviderThread);
          const currentAttempt = yield* Ref.get(latestAttempt);
          const finalizedAttemptBase: OrchestrationV2RunAttempt = {
            ...currentAttempt,
            providerThreadId: providerThread.id,
            ...(terminal.providerTurnId !== failedProviderTurnId
              ? { providerTurnId: terminal.providerTurnId }
              : {}),
          };
          const openSubagents = yield* Ref.get(openRunOwnedSubagents);
          const writeTerminal = Effect.fnUntraced(
            function* (settledTerminal: ProviderTerminalEvent) {
              const restoredHandoffs =
                settledTerminal.promptDropped === true &&
                input.loadDroppedInlineHandoffs !== undefined
                  ? yield* input.loadDroppedInlineHandoffs()
                  : undefined;
              return yield* writeFinalRunEvents({
                run: input.run,
                rootNode: input.rootNode,
                checkpointScope: input.checkpointScope,
                providerThread,
                attempt: finalizedAttemptBase,
                ...(input.shouldFinalizeRun === undefined
                  ? {}
                  : {
                      shouldFinalizeRun: input.shouldFinalizeRun,
                      // Stop may commit between the ownership read and this
                      // terminal write. Gate the events and checkpoint together.
                      writeIfRunCurrent: {
                        activeAttemptId: input.attempt.id,
                        expectedStatus: "running" as const,
                        unlessInterruptRequested: settledTerminal !== terminal,
                      },
                    }),
                ...(input.hasUnpairedRunInterruptRequest === undefined
                  ? {}
                  : {
                      hasUnpairedRunInterruptRequest: input.hasUnpairedRunInterruptRequest,
                    }),
                ...(input.loadRunInterruptReason === undefined
                  ? {}
                  : { loadRunInterruptReason: input.loadRunInterruptReason }),
                openRunOwnedSubagents: openSubagents,
                openRunOwnedSubagentsTerminal: terminal,
                ...(abandonedProviderTurn === undefined ? {} : { abandonedProviderTurn }),
                ...(restoredHandoffs === undefined ? {} : { restoredHandoffs }),
                terminal: settledTerminal,
                failureItemPersisted:
                  options?.failureItemPersisted ?? settledTerminal.status === "failed",
                refreshAfterTurn,
              });
            },
            (effect) =>
              effect.pipe(
                Effect.mapError(
                  (cause) => new RunExecutionIngestError({ runId: input.run.id, cause }),
                ),
              ),
          );
          // A workspace handoff detaches the session and stops the turn that asked
          // for it: the run completes, while its native subagents still settle
          // as interrupted. The completed write refuses in the same transaction
          // as a stored Stop request, so a racing Stop stays authoritative.
          const handedOff = terminal.status === "interrupted" && (yield* workspaceHandedOff);
          if (!handedOff || !(yield* writeTerminal({ ...terminal, status: "completed" }))) {
            yield* writeTerminal(terminal);
          }
          if (isRunOwnedSubagentTerminalStatus(terminal.status) && !childTurnsContinue(terminal)) {
            yield* Ref.set(openRunOwnedSubagents, emptyOpenRunOwnedSubagentProjection());
            idleFlushClosed = true;
          }
          yield* Ref.set(rootRunFinalized, true);
        });
        // The stored rows of the work this run still tracks as open on the given threads.
        const loadTrackedWork = Effect.fn("RunExecutionService.loadTrackedWork")(function* (
          threadIds: Iterable<ThreadId>,
        ) {
          const open = yield* Ref.get(openRunOwnedSubagents);
          const subagents = new Map<NodeId, OrchestrationV2Subagent>();
          const nodes = new Map<NodeId, OrchestrationV2ExecutionNode>();
          const turnItems = new Map<TurnItemId, OrchestrationV2TurnItem>();
          if (input.loadUnsettledWork === undefined) return { subagents, nodes, turnItems };
          const trackedItemIds = new Set<TurnItemId>([
            ...openRootToolCalls.keys(),
            ...open.childTurnItems.keys(),
            ...[...open.turnItems.values()].map((item) => item.id),
          ]);
          for (const threadId of new Set(threadIds)) {
            const stored = yield* input.loadUnsettledWork(
              threadId,
              [...open.nodes.values(), ...open.subagents.values()]
                .filter((record) => record.threadId === threadId)
                .map((record) => record.id),
            );
            for (const subagent of stored.subagents) {
              if (open.subagents.has(subagent.id) && !isSettledSubagentStatus(subagent.status)) {
                subagents.set(subagent.id, subagent);
              }
            }
            for (const node of stored.nodes) {
              if (open.nodes.has(node.id) && isOpenExecutionNodeStatus(node.status)) {
                nodes.set(node.id, node);
              }
            }
            for (const item of stored.turnItems) {
              if (trackedItemIds.has(item.id) && !isSettledTurnItemStatus(item.status)) {
                turnItems.set(item.id, item);
              }
            }
          }
          return { subagents, nodes, turnItems };
        });
        const loadLostRootToolCalls = loadTrackedWork([input.run.threadId]).pipe(
          Effect.map(({ turnItems }) =>
            [...turnItems.values()].filter((item) => openRootToolCalls.has(item.id)),
          ),
        );
        // Subagents and tool calls that outlived the root run die with the provider runtime. Stop
        // can settle them meanwhile, so each write holds only while its stored row is unchanged.
        const endWorkLostAfterRootRun = Effect.fn("RunExecutionService.endWorkLostAfterRootRun")(
          function* (completedAt: DateTime.Utc) {
            const allocateEventId = () =>
              idAllocator.allocate.event({ threadId: input.run.threadId });
            const open = yield* Ref.get(openRunOwnedSubagents);
            const stored = yield* loadTrackedWork([
              input.run.threadId,
              ...[
                ...open.subagents.values(),
                ...open.nodes.values(),
                ...open.childTurnItems.values(),
              ].map((record) => record.threadId),
            ]);
            for (const subagent of stored.subagents.values()) {
              const subagentItemId = open.turnItems.get(subagent.id)?.id;
              const subagentItem =
                subagentItemId === undefined ? undefined : stored.turnItems.get(subagentItemId);
              const events = yield* cascadeTerminalizeRunOwnedSubagents({
                run: input.run,
                open: {
                  subagents: new Map([[subagent.id, subagent]]),
                  turnItems: new Map(
                    subagentItem?.type === "subagent" ? [[subagent.id, subagentItem]] : [],
                  ),
                  childTurnItems: new Map(
                    [...stored.turnItems].filter(
                      ([id, item]) =>
                        open.childTurnItems.has(id) && item.threadId === subagent.childThreadId,
                    ),
                  ),
                  nodes: new Map(
                    [...stored.nodes].filter(
                      ([id, node]) =>
                        id === subagent.id || node.threadId === subagent.childThreadId,
                    ),
                  ),
                  linkedChildThreadIds: new Set(
                    subagent.childThreadId === null ? [] : [subagent.childThreadId],
                  ),
                },
                status: "failed",
                completedAt,
                allocateEventId,
              });
              yield* eventSink.writeIfSubagentUnchanged({ expected: subagent, events });
            }
            for (const toolCall of stored.turnItems.values()) {
              if (!openRootToolCalls.has(toolCall.id)) continue;
              yield* eventSink.writeIfTurnItemUnchanged({
                expected: toolCall,
                events: yield* interruptLostToolCalls({
                  run: input.run,
                  toolCalls: [toolCall],
                  completedAt,
                  allocateEventId,
                }),
              });
            }
            yield* Ref.set(openRunOwnedSubagents, emptyOpenRunOwnedSubagentProjection());
            openRootToolCalls.clear();
          },
          (effect) =>
            effect.pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  Effect.logWarning(
                    "orchestration V2 failed to end work lost with the provider runtime",
                    { runId: input.run.id, cause },
                  ),
              ),
            ),
        );
        // Runs for every provider event, including streamed text updates; avoid a per-event span.
        const trackChildLifecycle = Effect.fnUntraced(function* (
          event: ProviderAdapter.ProviderAdapterEvent,
          deliverable: boolean,
        ) {
          const routing = yield* Ref.get(eventRouting);
          if (event.type === "provider_turn.updated") {
            const isRoot =
              event.providerTurn.runAttemptId === input.attempt.id ||
              event.providerTurn.id === routing.rootProviderTurnId;
            if (!isRoot) {
              yield* Ref.update(activeChildProviderTurns, (current) => {
                const next = new Set(current);
                if (isTerminalProviderTurnStatus(event.providerTurn.status)) {
                  next.delete(event.providerTurn.id);
                } else {
                  next.add(event.providerTurn.id);
                }
                return next;
              });
            }
          }
          if (event.type === "subagent.updated") {
            const belongsToRootRun = event.subagent.runId === input.run.id;
            const belongsToOwnedChildThread =
              event.subagent.threadId !== input.run.threadId &&
              routing.ownedThreadIds.has(event.subagent.threadId);
            if (belongsToRootRun || belongsToOwnedChildThread) {
              yield* Ref.update(activeChildSubagents, (current) => {
                const next = new Map(current);
                if (isSettledSubagentStatus(event.subagent.status)) {
                  next.delete(event.subagent.id);
                } else {
                  next.set(event.subagent.id, event.subagent.threadId);
                }
                return next;
              });
            }
            // Preserve childThreadId linkage for the root-run lifetime even after the subagent
            // row terminalizes, so open child-thread nodes can still be proven linked on a
            // later root interrupt. A provider records nested native subagents on the child
            // thread, runless; they die with this run too.
            if (
              belongsToRootRun ||
              (belongsToOwnedChildThread &&
                event.subagent.runId === null &&
                event.subagent.origin === "provider_native")
            ) {
              yield* Ref.update(openRunOwnedSubagents, (current) => {
                const withLink = withLinkedChildThreadId(current, event.subagent.childThreadId);
                const subagents = new Map(withLink.subagents);
                if (isSettledSubagentStatus(event.subagent.status)) {
                  subagents.delete(event.subagent.id);
                } else {
                  subagents.set(event.subagent.id, event.subagent);
                }
                return { ...withLink, subagents };
              });
            }
          }
          if (event.type === "node.updated") {
            const belongsToRootSubagent =
              event.node.kind === "subagent" && event.node.runId === input.run.id;
            const belongsToOwnedChildThread =
              event.node.threadId !== input.run.threadId &&
              routing.ownedThreadIds.has(event.node.threadId);
            if (
              !belongsToRootSubagent &&
              !(
                belongsToOwnedChildThread &&
                (event.node.runId === null || event.node.runId === input.run.id)
              )
            ) {
              return;
            }
            yield* Ref.update(openRunOwnedSubagents, (current) => {
              const nodes = new Map(current.nodes);
              if (isOpenExecutionNodeStatus(event.node.status)) {
                nodes.set(event.node.id, event.node);
              } else {
                nodes.delete(event.node.id);
              }
              return { ...current, nodes };
            });
          }
          if (event.type === "turn_item.updated") {
            const belongsToRootRun = event.turnItem.runId === input.run.id;
            const belongsToOwnedChildThread =
              event.turnItem.threadId !== input.run.threadId &&
              routing.ownedThreadIds.has(event.turnItem.threadId);
            const belongsToInheritedBackgroundItem =
              event.turnItem.threadId === input.run.threadId &&
              event.turnItem.runId !== null &&
              inheritedBackgroundTurnItemsById.get(event.turnItem.id) === event.turnItem.runId;
            if (
              backgroundCapableTurnItemTypes.has(event.turnItem.type) &&
              (belongsToRootRun || belongsToOwnedChildThread || belongsToInheritedBackgroundItem)
            ) {
              yield* Ref.update(activeBackgroundTurnItems, (current) => {
                const next = new Set(current);
                if (isSettledTurnItemStatus(event.turnItem.status)) {
                  next.delete(event.turnItem.id);
                } else {
                  next.add(event.turnItem.id);
                }
                return next;
              });
              if (
                event.turnItem.threadId === input.run.threadId &&
                processBoundToolCallTypes.has(event.turnItem.type)
              ) {
                if (isSettledTurnItemStatus(event.turnItem.status)) {
                  openRootToolCalls.delete(event.turnItem.id);
                } else {
                  openRootToolCalls.add(event.turnItem.id);
                }
              }
            }
            if (
              belongsToOwnedChildThread &&
              (event.turnItem.runId === null || belongsToRootRun) &&
              deliverable
            ) {
              yield* Ref.update(openRunOwnedSubagents, (current) => {
                const childTurnItems = new Map(current.childTurnItems);
                if (isSettledTurnItemStatus(event.turnItem.status)) {
                  childTurnItems.delete(event.turnItem.id);
                } else {
                  childTurnItems.set(event.turnItem.id, event.turnItem);
                }
                return { ...current, childTurnItems };
              });
            }
            if (belongsToRootRun && event.turnItem.type === "subagent") {
              const subagentItem = event.turnItem;
              yield* Ref.update(openRunOwnedSubagents, (current) => {
                const withLink = withLinkedChildThreadId(current, subagentItem.childThreadId);
                const turnItems = new Map(withLink.turnItems);
                if (isSettledTurnItemStatus(subagentItem.status)) {
                  turnItems.delete(subagentItem.subagentId);
                } else {
                  turnItems.set(subagentItem.subagentId, subagentItem);
                }
                return { ...withLink, turnItems };
              });
            }
          }
        });
        const agentTurnsSettled = Effect.gen(function* () {
          if (!(yield* Ref.get(rootTerminalSeen))) {
            return false;
          }
          const terminal = yield* Ref.get(terminalEvent);
          if (
            terminal !== null &&
            terminal.status !== "completed" &&
            !childTurnsContinue(terminal)
          ) {
            return true;
          }
          if (pendingBackgroundProviderTurns.size > 0) {
            return false;
          }
          const childProviderTurns = yield* Ref.get(activeChildProviderTurns);
          if (childProviderTurns.size > 0) {
            return false;
          }
          const childSubagents = yield* Ref.get(activeChildSubagents);
          return childSubagents.size === 0;
        });
        // Claude background Bash has no turn-item projection. Use only the
        // thread-scoped probe: session-wide pending work (siblings, wake
        // buffers, session subagents) must not pin this root subscription.
        const threadHasPendingBackgroundWork = Effect.gen(function* () {
          // The live probe reads adapter state, which can be ahead of the events consumed here.
          if (rootSnapshotPendingWork) {
            return true;
          }
          if (input.session.hasPendingBackgroundWorkForThread === undefined) {
            return false;
          }
          return yield* input.session
            .hasPendingBackgroundWorkForThread(yield* Ref.get(latestProviderThread))
            .pipe(Effect.catchCause(() => Effect.succeed(false)));
        });
        const unknownSideEffects = Effect.gen(function* () {
          if (
            rootSnapshotPendingWork ||
            pendingBackgroundProviderTurns.size ||
            openRootToolCalls.size ||
            childSnapshotPendingWork.size ||
            externalWriteLedger.hasInProgressWrites() ||
            (yield* Ref.get(activeChildProviderTurns)).size ||
            (yield* Ref.get(activeChildSubagents)).size ||
            (yield* Ref.get(activeBackgroundTurnItems)).size
          )
            return true;
          return input.session.hasPendingBackgroundWorkForThread === undefined
            ? false
            : yield* input.session
                .hasPendingBackgroundWorkForThread(yield* Ref.get(latestProviderThread))
                .pipe(Effect.catchCause(() => Effect.succeed(true)));
        });
        const shouldStopProviderEventIngestion = Effect.gen(function* () {
          if (!(yield* agentTurnsSettled)) {
            return false;
          }
          const terminal = yield* Ref.get(terminalEvent);
          if (
            terminal !== null &&
            terminal.status !== "completed" &&
            !childTurnsContinue(terminal)
          ) {
            // A failed turn can leave background work running in a live provider process.
            return (
              terminal.status !== "failed" ||
              (yield* Ref.get(providerThreadOwnerLost)) ||
              !(yield* threadHasPendingBackgroundWork)
            );
          }
          // Newly owned items depend on adapters emitting a non-terminal event before the root
          // terminal. Owner loss (a newer run claimed lastRunOrdinal) must not close this stream
          // while these sets are non-empty: turn_item.updated writes are not ownership-gated, so
          // late completions still land.
          const backgroundItems = yield* Ref.get(activeBackgroundTurnItems);
          if (backgroundItems.size > 0 || childSnapshotPendingWork.size > 0) {
            return false;
          }
          if (yield* Ref.get(providerThreadOwnerLost)) {
            return true;
          }
          return !(yield* threadHasPendingBackgroundWork);
        });
        // Held text writes nothing, so its item would take a position only
        // when finally written, behind every item that began after it.
        const reservedHeldTurnItemIds = new Set<TurnItemId>();
        // Ends once the root turn and the children it drives settle. Background commands such
        // as a dev server keep this consumer alive afterwards and must not pin preview focus.
        const endPreviewActivity = yield* previewAgentActivity.begin(input.run.threadId);
        // Per-event routing and lifecycle bookkeeping share the run's tracing boundary.
        // A finished reply records its images' sizes once, so clients reserve their space on
        // first render instead of resizing rows as each asset URL arrives.
        const withMessageMediaSizes = Effect.fnUntraced(function* (
          event: ProviderAdapter.ProviderAdapterEvent,
        ) {
          if (
            event.type === "message.updated" &&
            event.message.role === "assistant" &&
            !event.message.streaming &&
            event.message.mediaSizes === undefined
          ) {
            const mediaSizes = yield* readMediaSizes(event.message.text, input.checkpointScope.cwd);
            return mediaSizes === undefined
              ? event
              : { ...event, message: { ...event.message, mediaSizes } };
          }
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            !event.turnItem.streaming &&
            event.turnItem.mediaSizes === undefined
          ) {
            const mediaSizes = yield* readMediaSizes(
              event.turnItem.text,
              input.checkpointScope.cwd,
            );
            return mediaSizes === undefined
              ? event
              : { ...event, turnItem: { ...event.turnItem, mediaSizes } };
          }
          return event;
        });
        const routeEvent = Effect.fnUntraced(function* (
          event: ProviderAdapter.ProviderAdapterEvent,
        ) {
          const previous = yield* Ref.get(eventRouting);
          const [accepted, routing] = routeProviderEvent(event, routeIdentity, previous);
          yield* Ref.set(eventRouting, routing);
          if (
            event.type === "subagent.updated" &&
            event.subagent.childThreadId !== null &&
            previous.ownedThreadIds.has(event.subagent.childThreadId) &&
            !routing.ownedThreadIds.has(event.subagent.childThreadId)
          ) {
            const moved = event.subagent;
            const detached = yield* Ref.modify(openRunOwnedSubagents, (current) => {
              const subagentIds = new Set([moved.id]);
              for (const subagent of current.subagents.values()) {
                if (subagent.threadId === moved.childThreadId) subagentIds.add(subagent.id);
              }
              const childTurnItems = new Map(
                [...current.childTurnItems].filter(
                  ([, item]) => item.threadId !== moved.childThreadId,
                ),
              );
              const turnItems = new Map(current.turnItems);
              turnItems.delete(moved.id);
              const detachedItems = new Set(
                [...current.childTurnItems.values(), ...current.turnItems.values()]
                  .filter(
                    (item) => item.threadId === moved.childThreadId || item.nodeId === moved.id,
                  )
                  .map((item) => item.id),
              );
              return [
                { itemIds: detachedItems, subagentIds },
                {
                  subagents: new Map([...current.subagents].filter(([id]) => !subagentIds.has(id))),
                  turnItems,
                  childTurnItems,
                  nodes: new Map(
                    [...current.nodes].filter(
                      ([id, node]) => id !== moved.id && node.threadId !== moved.childThreadId,
                    ),
                  ),
                  linkedChildThreadIds: new Set(
                    [...current.linkedChildThreadIds].filter((id) => id !== moved.childThreadId),
                  ),
                },
              ];
            });
            yield* Ref.update(
              activeChildSubagents,
              (current) =>
                new Map(
                  [...current].filter(
                    ([id, threadId]) =>
                      !detached.subagentIds.has(id) && threadId !== moved.childThreadId,
                  ),
                ),
            );
            yield* Ref.update(
              activeChildProviderTurns,
              (current) => new Set([...current].filter((id) => routing.ownedProviderTurns.has(id))),
            );
            for (const id of pendingBackgroundProviderTurns) {
              if (!routing.ownedProviderTurns.has(id)) {
                pendingBackgroundProviderTurns.delete(id);
              }
            }
            // Routing now rejects the moved thread's snapshots, so none would clear its entry.
            for (const id of childSnapshotPendingWork) {
              if (!routing.ownedProviderThreadIds.has(id)) childSnapshotPendingWork.delete(id);
            }
            yield* Ref.update(
              activeBackgroundTurnItems,
              (current) => new Set([...current].filter((id) => !detached.itemIds.has(id))),
            );
          }
          return { event, accepted };
        });
        const timedRetries = new Map<string, number>();
        // Per-event ingestion avoids adding a span for every provider snapshot.
        const ingestDelivered = Effect.fnUntraced(function* (
          event: ProviderAdapter.ProviderAdapterEvent,
          deliveredEvent: ProviderAdapter.ProviderAdapterEvent,
        ) {
          const rootTerminalAlreadySeen = yield* Ref.get(rootTerminalSeen);
          const isRootProviderThreadUpdate =
            event.type === "provider_thread.updated" &&
            event.providerThread.id === input.providerThread.id;
          const nativeChildTurn =
            event.type === "provider_turn.updated" &&
            event.providerTurn.providerThreadId !== input.providerThread.id;
          // A root turn may report only its turn.terminal, which the ingestor turns into its update.
          const rootProviderTurnId =
            event.type === "turn.terminal"
              ? event.providerTurnId
              : event.type === "provider_turn.updated" && !nativeChildTurn
                ? event.providerTurn.id
                : undefined;
          firstRootProviderTurnId ??= rootProviderTurnId;
          const storedEvents = yield* providerEventIngestor.ingestNormalized({
            analyticsContext: nativeChildTurn
              ? {
                  ...analyticsContext,
                  origin: NATIVE_SUBAGENT_TURN_ORIGIN,
                  segment: "native_child",
                }
              : {
                  ...analyticsContext,
                  segment:
                    rootProviderTurnId !== undefined &&
                    rootProviderTurnId !== firstRootProviderTurnId
                      ? "continuation"
                      : input.attempt.reason,
                },
            providerSessionId: input.providerSessionId,
            providerInstanceId: input.run.providerInstanceId,
            threadId: input.run.threadId,
            runId: input.run.id,
            nodeId: input.rootNode.id,
            event: deliveredEvent,
            ...(isRootProviderThreadUpdate
              ? rootTerminalAlreadySeen
                ? {
                    writeIfProviderThreadOwner: {
                      providerThreadId: input.providerThread.id,
                      runId: input.run.id,
                      activeAttemptId: input.attempt.id,
                      expectedLastRunOrdinal: input.run.ordinal,
                    },
                  }
                : {
                    writeIfRunCurrent: {
                      runId: input.run.id,
                      activeAttemptId: input.attempt.id,
                      expectedStatus: "running" as const,
                    },
                  }
              : {}),
          });
          if (
            event.type === "turn.terminal" ||
            (event.type === "turn_item.updated" && event.turnItem.type === "error")
          ) {
            for (const { event: stored } of storedEvents) {
              if (stored.type === "turn-item.updated" && stored.payload.type === "error") {
                const cooldown = "modelCooldown" in event ? event.modelCooldown : undefined;
                // The ingestor fills a missing reset from the hub's routes for this model.
                const hubReset =
                  event.type === "turn.terminal" &&
                  event.status === "failed" &&
                  !event.failure.resetAt
                    ? stored.payload.failure.resetAt
                    : undefined;
                const modelCooldown =
                  hubReset && (!cooldown?.resetAt || hubReset > cooldown.resetAt)
                    ? { resetAt: hubReset, accountResetAt: cooldown?.accountResetAt }
                    : cooldown;
                yield* launches.observe(input.run.providerInstanceId, stored.payload, {
                  timedRetries,
                  isUsageLoginCurrent: input.session.isUsageLoginCurrent,
                  model:
                    (event.type === "turn_item.updated" && event.retryModel) ||
                    input.run.modelSelection.model,
                  rateLimited: "rateLimited" in event && event.rateLimited === true,
                  modelCooldown: modelCooldown
                    ? { ...modelCooldown, model: input.run.modelSelection.model }
                    : undefined,
                });
              }
            }
          }
          if (isRootProviderThreadUpdate && rootTerminalAlreadySeen && storedEvents.length === 0) {
            yield* Ref.set(providerThreadOwnerLost, true);
          }
          return storedEvents.length;
        });
        // Routing can mark the turn ended before its final checkpoint commits. Keep the
        // snapshot available to the failed-run transaction until ingestion succeeds.
        let flushingUsage: OrchestrationV2ProviderTurn | undefined;
        const flushUsage = Effect.fnUntraced(function* (
          update: NonNullable<ReturnType<typeof usage.finish>>,
        ) {
          flushingUsage = update.providerTurn;
          yield* ingestDelivered(update, update);
          flushingUsage = undefined;
        });
        // The timer only wakes ingestion. The flush runs as an ingestion step outside any provider
        // batch, so it stays ordered with routing and snapshots, and a write has committed when
        // it returns.
        const idleFlushTicks = yield* Queue.sliding<{
          readonly type: "idle_flush";
          readonly at: number | "view";
        }>(1);
        let idleFlushWake:
          | {
              readonly at: number;
              readonly watchesUsage: boolean;
              readonly fiber: Fiber.Fiber<void>;
            }
          | undefined;
        const scheduleIdleFlush = Effect.suspend(() => {
          const at = Math.min(assistantStreaming.nextIdleFlushAt() ?? Infinity, usage.dueAt());
          const watchesUsage = usage.dueAt() !== Infinity;
          if (
            idleFlushClosed ||
            at === Infinity ||
            (idleFlushWake !== undefined &&
              idleFlushWake.at <= at &&
              (!watchesUsage || idleFlushWake.watchesUsage))
          )
            return Effect.void;
          const previous = idleFlushWake?.fiber;
          return Effect.gen(function* () {
            if (previous !== undefined) yield* Fiber.interrupt(previous);
            const now = DateTime.toEpochMillis(yield* DateTime.now);
            const timer = Effect.sleep(Duration.millis(Math.max(0, at - now))).pipe(Effect.as(at));
            const wake = watchesUsage
              ? Effect.raceFirst(
                  timer,
                  viewers.whenViewed(input.run.threadId).pipe(Effect.as("view" as const)),
                )
              : timer;
            const fiber = yield* wake.pipe(
              Effect.flatMap((scheduled) =>
                Queue.offer(idleFlushTicks, { type: "idle_flush", at: scheduled }),
              ),
              Effect.asVoid,
              Effect.forkDetach,
            );
            idleFlushWake = { at, watchesUsage, fiber };
          });
        });
        const closeIdleFlush = Effect.suspend(() => {
          idleFlushClosed = true;
          const wake = idleFlushWake;
          idleFlushWake = undefined;
          return wake === undefined ? Effect.void : Fiber.interrupt(wake.fiber);
        });
        // Per-tick ingestion avoids adding a span for every idle wake.
        const flushIdleSnapshots = Effect.fnUntraced(function* (wokeAt: number | "view") {
          // A tick means its timer slept until `wokeAt`, but the wall clock can still read up
          // to a millisecond earlier; trusting it would keep the finished wake and never re-arm.
          const now = Math.max(
            DateTime.toEpochMillis(yield* DateTime.now),
            wokeAt === "view" ? 0 : wokeAt,
          );
          // Another event may have replaced this timer while the wake was queued.
          if (idleFlushWake) yield* Fiber.interrupt(idleFlushWake.fiber);
          idleFlushWake = undefined;
          if (idleFlushClosed) return;
          const pending =
            wokeAt === "view" || viewers.isViewed(input.run.threadId)
              ? usage.finish()
              : usage.takeDue(now);
          if (pending) yield* flushUsage(pending);
          const rootSettled = yield* Ref.get(rootRunFinalized);
          for (const event of assistantStreaming.takeIdleFlushes(now)) {
            // Settling the root run closed its messages; only children may still stream.
            if (rootSettled && streamedThreadId(event) === input.run.threadId) continue;
            // The held text's child may have been handed to another run since it arrived.
            if (!routeProviderEvent(event, routeIdentity, yield* Ref.get(eventRouting))[0])
              continue;
            // A failed write fails ingestion like any provider write.
            yield* ingestDelivered(event, event);
            yield* trackChildLifecycle(event, true);
          }
          yield* scheduleIdleFlush;
        });
        const hasSubstantiveAssistantOutput = (
          failure?: Pick<OrchestrationV2ProviderFailure, "message" | "code">,
        ): boolean =>
          [...rootTurnAssistantTexts.values()].some((text) =>
            failure === undefined
              ? text.trim().length > 0
              : !isPureProviderErrorNotice(text, failure),
          );

        const buildProgressFingerprint = (
          failure?: Pick<OrchestrationV2ProviderFailure, "message" | "code">,
        ): string => {
          let substantiveAssistantChars = 0;
          for (const text of rootTurnAssistantTexts.values()) {
            if (failure === undefined || !isPureProviderErrorNotice(text, failure)) {
              substantiveAssistantChars += text.trim().length;
            }
          }
          return [
            `tools=${completedToolIds.size}`,
            `writes_done=${externalWriteLedger.completedCount()}`,
            `writes_open=${externalWriteLedger.inProgressEntries().length}`,
            `text=${substantiveAssistantChars}`,
            `steps=${completedStepSummaries.size}`,
            `side_effects=${rootTurnHadSideEffects ? 1 : 0}`,
          ].join("|");
        };

        const buildTailContextSummary = (): ReadonlyArray<string> => {
          const lines: Array<string> = [...completedStepSummaries.values()].slice(-8);
          for (const text of [...rootTurnAssistantTexts.values()].slice(-2)) {
            const trimmed = text.trim();
            if (trimmed.length > 0) {
              lines.push(`assistant_tail: ${sanitizeTextForRecovery(trimmed, 200)}`);
            }
          }
          return lines;
        };

        const emitRecoveryRetryStatus = Effect.fnUntraced(function* (
          status: "running" | "completed" | "failed" | "interrupted" | "cancelled",
          override?: {
            readonly failure: OrchestrationV2ProviderFailure;
            readonly retry: OrchestrationV2ProviderRetry;
          },
        ) {
          const now = yield* DateTime.now;
          const providerThread = yield* Ref.get(latestProviderThread);
          if (override !== undefined) {
            const itemOrdinal =
              activeRecoveryRetryItem?.itemOrdinal ?? (yield* Ref.get(latestTurnItemOrdinal)) + 1;
            const id =
              activeRecoveryRetryItem?.id ??
              idAllocator.derive.runSignalTurnItem({
                runId: input.run.id,
                signal: "runtime-auto-recovery",
              });
            const startedAt = activeRecoveryRetryItem?.startedAt ?? now;
            const sanitizedFailure = makeProviderFailure({
              class: override.failure.class,
              code: override.failure.code,
              message: override.failure.message,
              retryable: override.failure.retryable,
              ...(override.failure.resetAt === undefined
                ? {}
                : { resetAt: override.failure.resetAt }),
              ...(override.failure.verificationUrl === undefined
                ? {}
                : { verificationUrl: override.failure.verificationUrl }),
            });
            activeRecoveryRetryItem = {
              id,
              itemOrdinal,
              startedAt,
              failure: sanitizedFailure,
              retry: override.retry,
            };
          }
          if (activeRecoveryRetryItem === null) return;
          const item = makeProviderRetryTurnItem({
            id: activeRecoveryRetryItem.id,
            driver: providerThread.driver,
            threadId: input.run.threadId,
            runId: input.run.id,
            nodeId: input.rootNode.id,
            providerThreadId: providerThread.id,
            providerTurnId: (yield* Ref.get(latestRootProviderTurn))?.id ?? failedProviderTurnId,
            itemOrdinal: activeRecoveryRetryItem.itemOrdinal,
            failure: activeRecoveryRetryItem.failure,
            retry: activeRecoveryRetryItem.retry,
            status,
            startedAt: activeRecoveryRetryItem.startedAt,
            updatedAt: now,
          });
          yield* idAllocator.allocate.event({ threadId: input.run.threadId }).pipe(
            Effect.flatMap((id) =>
              eventSink.writeWithEffects({
                effects: [],
                events: [
                  {
                    id,
                    type: "turn-item.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    driver: providerThread.driver,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: now,
                    payload: item,
                  },
                ],
              }),
            ),
            Effect.ignore,
          );
          if (status !== "running") {
            activeRecoveryRetryItem = null;
          }
        });

        const allocateNextProviderTurnOrdinal = Effect.fnUntraced(function* () {
          const providerThread = yield* Ref.get(latestProviderThread);
          const storedLatest =
            input.readLatestProviderTurnOrdinal === undefined
              ? 0
              : yield* input
                  .readLatestProviderTurnOrdinal({
                    threadId: input.run.threadId,
                    providerThreadId: providerThread.id,
                  })
                  .pipe(Effect.orElseSucceed(() => 0));
          currentProviderTurnOrdinal = Math.max(currentProviderTurnOrdinal, storedLatest) + 1;
          return currentProviderTurnOrdinal;
        });

        const cleanupDirtyTailFrames = Effect.fnUntraced(
          function* () {
            // Always discard buffered streaming snapshots for this run and cancel/drain pending
            // idle-flush wakes first so a delayed flush can never reopen closed dirty tail frames.
            assistantStreaming.discardRun(input.run.id);
            const wake = idleFlushWake;
            idleFlushWake = undefined;
            if (wake !== undefined) {
              yield* Fiber.interrupt(wake.fiber);
            }
            yield* Queue.clear(idleFlushTicks);
            yield* scheduleIdleFlush;
            if (openStreamingMessages.size === 0 && openStreamingTurnItems.size === 0) return;
            const now = yield* DateTime.now;
            const providerThread = yield* Ref.get(latestProviderThread);
            const cleanupEvents: Array<OrchestrationV2DomainEvent> = [];
            for (const message of openStreamingMessages.values()) {
              cleanupEvents.push({
                id: yield* idAllocator.allocate.event({ threadId: input.run.threadId }),
                type: "message.updated" as const,
                threadId: message.threadId,
                runId: input.run.id,
                ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
                driver: providerThread.driver,
                providerInstanceId: input.run.providerInstanceId,
                occurredAt: now,
                payload: { ...message, streaming: false, updatedAt: now },
              });
            }
            for (const item of openStreamingTurnItems.values()) {
              cleanupEvents.push({
                id: yield* idAllocator.allocate.event({ threadId: input.run.threadId }),
                type: "turn-item.updated" as const,
                threadId: item.threadId,
                runId: input.run.id,
                ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
                driver: providerThread.driver,
                providerInstanceId: input.run.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...item,
                  ...("streaming" in item ? { streaming: false } : {}),
                  status: isSettledTurnItemStatus(item.status)
                    ? item.status
                    : ("interrupted" as const),
                  completedAt: item.completedAt ?? now,
                  updatedAt: now,
                },
              });
            }
            openStreamingMessages.clear();
            openStreamingTurnItems.clear();
            if (cleanupEvents.length > 0) {
              yield* eventSink.writeWithEffects({ effects: [], events: cleanupEvents });
            }
          },
          (effect) => effect.pipe(Effect.ignore),
        );

        const isRecoverableStaleSessionTerminal = (terminal: ProviderTerminalEvent): boolean =>
          terminal.status === "failed" &&
          terminal.threadDisposition === "broken" &&
          terminal.promptDropped === true &&
          terminal.failure.retryable === true &&
          isStaleSessionNotFoundCode(terminal.failure.code) &&
          terminal.childTurnsContinue !== true &&
          input.message.scheduledTaskId === undefined &&
          !rootTurnHadSideEffects &&
          !hasSubstantiveAssistantOutput(terminal.failure) &&
          staleSessionRetryCount < MAX_STALE_SESSION_RETRIES &&
          input.recoverLostNativeSession !== undefined &&
          currentTurnInput !== undefined;

        const ingestEvent = Effect.fnUntraced(function* ({
          event,
          accepted,
        }: {
          event: ProviderAdapter.ProviderAdapterEvent;
          accepted: boolean;
        }) {
          if (!accepted) return;
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          if (event.type === "turn.terminal") {
            yield* Ref.set(terminalEvent, event);
            const pending = usage.finish();
            if (pending) yield* flushUsage(pending);
          }
          if (
            (event.type === "turn_item.updated" &&
              event.turnItem.runId === input.run.id &&
              sideEffectTurnItemTypes.has(event.turnItem.type)) ||
            (event.type === "subagent.updated" && event.subagent.runId === input.run.id) ||
            (event.type === "plan.updated" && event.plan.runId === input.run.id) ||
            (event.type === "steer.updated" && event.runId === input.run.id)
          ) {
            rootTurnHadSideEffects = true;
          }
          if (event.type === "turn_item.updated" && event.turnItem.runId === input.run.id) {
            const turnItem = event.turnItem;
            const observedWrite = externalWriteLedger.observeTurnItemChange(
              turnItem,
              DateTime.formatIso(turnItem.updatedAt),
            );
            if (observedWrite?.changed === true) {
              // Persist external write state transitions immediately (especially `in_progress`)
              // so a mid-execution server crash cannot lose the non-idempotent write ledger.
              yield* recoveryStore.persistExternalWrites(
                taskRecoveryKey,
                externalWriteLedger.snapshot(),
              );
            }
            if (
              (turnItem.type === "assistant_message" || turnItem.type === "reasoning") &&
              "streaming" in turnItem
            ) {
              if (turnItem.streaming) {
                openStreamingTurnItems.set(turnItem.id, turnItem);
              } else {
                openStreamingTurnItems.delete(turnItem.id);
              }
            }
            if (turnItem.status === "completed") {
              if (sideEffectTurnItemTypes.has(turnItem.type)) {
                completedToolIds.add(turnItem.id);
              }
              if (turnItem.type === "command_execution") {
                completedStepSummaries.set(
                  turnItem.id,
                  `command completed: ${summarizeShellCommandSafely(turnItem.input)}`,
                );
              } else if (turnItem.type === "file_change") {
                completedStepSummaries.set(
                  turnItem.id,
                  `file updated: ${sanitizeTextForRecovery(turnItem.fileName, 140)}`,
                );
              } else if (turnItem.type === "dynamic_tool") {
                completedStepSummaries.set(
                  turnItem.id,
                  `tool completed: ${sanitizeTextForRecovery(turnItem.toolName ?? "dynamic_tool", 120)}`,
                );
              }
            }
          }
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.runId === input.run.id &&
            event.turnItem.type === "assistant_message"
          ) {
            const key =
              event.turnItem.messageId === null
                ? `item:${event.turnItem.id}`
                : `msg:${event.turnItem.messageId}`;
            rootTurnAssistantTexts.set(key, event.turnItem.text);
          } else if (
            event.type === "message.updated" &&
            event.message.runId === input.run.id &&
            event.message.role === "assistant"
          ) {
            rootTurnAssistantTexts.set(`msg:${event.message.id}`, event.message.text);
            if (event.message.streaming) {
              openStreamingMessages.set(event.message.id, event.message);
            } else {
              openStreamingMessages.delete(event.message.id);
            }
          }
          if (
            event.type === "turn.terminal" &&
            (yield* Ref.get(pendingCompactionResume)) !== null
          ) {
            yield* Ref.set(terminalEvent, event);
            yield* Ref.set(rootTerminalSeen, true);
            return;
          }
          if (event.type === "turn.terminal" && isRecoverableStaleSessionTerminal(event)) {
            const staleReservation = yield* recoveryStore.tryReserveExternalRecovery({
              taskKey: taskRecoveryKey,
              kind: "stale_session",
              progressFingerprint: buildProgressFingerprint(event.failure ?? undefined),
              externalWrites: externalWriteLedger.snapshot(),
              countsAsAutoContinuation: true,
            });
            if (staleReservation.allowed) {
              yield* Ref.set(pendingStaleSessionRecovery, event);
              yield* Ref.set(terminalEvent, event);
              yield* Ref.set(rootTerminalSeen, true);
              return;
            }
          }
          if (
            event.type === "turn.terminal" &&
            event.status === "failed" &&
            event.childTurnsContinue !== true &&
            input.recoverFailedTurn !== undefined &&
            currentTurnInput !== undefined
          ) {
            const interruptPending =
              input.hasUnpairedRunInterruptRequest === undefined
                ? false
                : yield* input
                    .hasUnpairedRunInterruptRequest()
                    .pipe(Effect.orElseSucceed(() => false));
            if (!interruptPending) {
              const now = yield* DateTime.now;
              const hadProgress =
                rootTurnHadSideEffects || hasSubstantiveAssistantOutput(event.failure);
              const classification = classifyProviderFailure({
                driver: event.driver,
                failure: event.failure,
                threadDisposition: event.threadDisposition,
                promptDropped: event.promptDropped,
                hadProgress,
                isScheduledRun: input.message.scheduledTaskId !== undefined,
                nowMs: DateTime.toEpochMillis(now),
              });
              const progressFingerprint = buildProgressFingerprint(event.failure);
              const externalWrites = externalWriteLedger.snapshot();
              const decision = yield* recoveryStore.planAndCommitRecovery({
                taskKey: taskRecoveryKey,
                classification,
                progressFingerprint,
                hadProgress,
                externalWrites,
                supportsNativeCompaction: input.session.compactThread !== undefined,
                threadDisposition: event.threadDisposition,
              });
              if (decision.captureEvidence) {
                yield* recoveryStore.recordFailureEvidence({
                  recordedAt: DateTime.formatIso(now),
                  taskKey: taskRecoveryKey,
                  threadId: input.run.threadId,
                  runId: input.run.id,
                  attemptId: input.attempt.id,
                  driver: event.driver,
                  model: input.modelSelection.model,
                  category: decision.category,
                  reason: decision.decision === "stop" ? decision.reason : classification.reason,
                  failure: {
                    class: event.failure.class,
                    code: event.failure.code,
                    message: event.failure.message,
                    retryable: event.failure.retryable,
                  },
                  progressFingerprint,
                  tailContextSummary: buildTailContextSummary(),
                  externalWrites,
                  budget: {
                    totalRecoveryRequests: decision.nextState.totalRecoveryRequests,
                    autoContinuations: decision.nextState.autoContinuations,
                    transientRetries: decision.nextState.transientRetries,
                    stateJitterLightRetries: decision.nextState.stateJitterLightRetries,
                    stateJitterControlledResumes: decision.nextState.stateJitterControlledResumes,
                    contextOverflowRecoveries: decision.nextState.contextOverflowRecoveries,
                    consecutiveZeroProgress: decision.nextState.consecutiveZeroProgress,
                    circuitTrippedReason: decision.nextState.circuitTrippedReason,
                  },
                });
              }
              if (decision.decision === "recover") {
                yield* Ref.set(pendingAutoRecovery, {
                  terminal: event,
                  classification,
                  decision,
                  hadProgress,
                });
                yield* Ref.set(terminalEvent, event);
                yield* Ref.set(rootTerminalSeen, true);
                return;
              }
              if (
                !decision.manualConfirmationRequired &&
                input.tryModelFallback &&
                fallbackReason(
                  {
                    driver: event.driver,
                    failure: event.failure,
                    threadDisposition: event.threadDisposition,
                    isScheduledRun: input.message.scheduledTaskId !== undefined,
                    hadProgress,
                    nowMs: DateTime.toEpochMillis(now),
                  },
                  true,
                )
              ) {
                if (activeRecoveryRetryItem) yield* emitRecoveryRetryStatus("failed");
                if (yield* unknownSideEffects) {
                  input.finishModelProbe?.(false, DateTime.toEpochMillis(now));
                  yield* input.tryModelFallback({
                    failure: event.failure,
                    hadProgress,
                    unsafe: true,
                    phase: "running",
                  });
                  const guarded = {
                    ...event,
                    failure: {
                      ...event.failure,
                      class: "provider_error" as const,
                      resetAt: null,
                      retryable: false,
                      message:
                        "Automatic recovery paused. Verify unfinished tools or background work before retrying.",
                    },
                  };
                  yield* Ref.set(terminalEvent, guarded);
                  yield* Ref.set(rootTerminalSeen, true);
                  yield* finalizeRootRun(guarded, undefined, { failureItemPersisted: false });
                  return;
                }
                yield* Ref.set(pendingFallback, event);
                yield* Ref.set(terminalEvent, event);
                yield* Ref.set(rootTerminalSeen, true);
                return;
              }
              if (
                !decision.manualConfirmationRequired &&
                classification.reason === "short_window_rate_limit"
              ) {
                if (activeRecoveryRetryItem) yield* emitRecoveryRetryStatus("failed");
                const throttled = {
                  ...event,
                  failure: { ...event.failure, class: "provider_error" as const, resetAt: null },
                };
                yield* Ref.set(terminalEvent, throttled);
                yield* Ref.set(rootTerminalSeen, true);
                yield* finalizeRootRun(throttled, undefined, { failureItemPersisted: false });
                return;
              }
              if (decision.manualConfirmationRequired) {
                const inProgressList = externalWriteLedger
                  .inProgressEntries()
                  .map((entry) => `[${entry.kind}] ${entry.summary}`)
                  .join("; ");
                const guardedFailure = makeProviderFailure({
                  class: event.failure.class,
                  code: event.failure.code,
                  retryable: false,
                  message: `${event.failure.message} Auto-recovery paused for manual confirmation because non-idempotent external write(s) were in progress with unknown outcome: ${inProgressList || "unknown operation"}. Verify whether they already succeeded before retrying.`,
                });
                yield* emitRecoveryRetryStatus("failed");
                const guardedEvent: ProviderTerminalEvent = {
                  ...event,
                  failure: guardedFailure,
                };
                yield* Ref.set(terminalEvent, guardedEvent);
                yield* Ref.set(rootTerminalSeen, true);
                yield* finalizeRootRun(guardedEvent, undefined, { failureItemPersisted: false });
                return;
              }
              if (activeRecoveryRetryItem !== null) {
                yield* emitRecoveryRetryStatus("failed");
              }
            }
          }
          if (event.type === "provider_turn.updated") {
            const activeProviderThreadId = (yield* Ref.get(latestProviderThread)).id;
            if (
              event.providerTurn.providerThreadId === activeProviderThreadId ||
              event.providerTurn.providerThreadId === input.providerThread.id
            ) {
              currentProviderTurnOrdinal = Math.max(
                currentProviderTurnOrdinal,
                event.providerTurn.ordinal,
              );
            }
            if (
              event.providerTurn.runAttemptId === input.attempt.id &&
              (event.providerTurn.providerThreadId === input.providerThread.id ||
                event.providerTurn.providerThreadId === activeProviderThreadId)
            ) {
              yield* Ref.set(latestRootProviderTurn, event.providerTurn);
              yield* Ref.update(latestAttempt, (current) => ({
                ...current,
                providerTurnId: event.providerTurn.id,
              }));
            }
            // BackgroundCompactionService starts from committed running-turn usage. A held
            // threshold crossing could otherwise go unseen until the turn has ended.
            const tokenUsage = event.providerTurn.tokenUsage;
            let crossesCompactionTrigger = false;
            if (
              input.session.prepareCompaction !== undefined &&
              event.providerTurn.status === "running" &&
              tokenUsage !== undefined &&
              (yield* backgroundCompactionEnabled)
            ) {
              const nativeThreadId = (yield* Ref.get(latestProviderThread)).nativeThreadRef
                ?.nativeId;
              const threshold =
                tokenUsage.autoCompactThreshold ??
                (nativeThreadId == null
                  ? undefined
                  : yield* input.session.compactionThreshold?.(nativeThreadId) ?? Effect.undefined);
              const trigger = shouldPrepareBackgroundCompaction(tokenUsage, threshold)
                ? `${event.providerTurn.id}:${threshold}`
                : undefined;
              crossesCompactionTrigger = trigger !== undefined && trigger !== compactionTrigger;
              compactionTrigger = trigger;
            }
            const immediate = viewers.isViewed(input.run.threadId) || crossesCompactionTrigger;
            const { flush, hold } = usage.offer(event, now, immediate);
            if (flush) yield* flushUsage(flush);
            if (hold) return yield* scheduleIdleFlush;
          }
          let storedEventCount = 0;
          const deliveredEvent = assistantStreaming.filter(event, now);
          const startedRootTurn =
            event.type === "provider_turn.updated" &&
            event.providerTurn.runAttemptId === input.attempt.id &&
            event.providerTurn.providerThreadId === input.providerThread.id &&
            !isTerminalProviderTurnStatus(event.providerTurn.status) &&
            !rootTurnOwnershipChecked
              ? event.providerTurn
              : undefined;
          const shouldStartProviderTurn = input.shouldStartProviderTurn;
          if (deliveredEvent && startedRootTurn !== undefined && shouldStartProviderTurn) {
            rootTurnOwnershipChecked = true;
            // Stop plans under this lock from stored turns. Storing the first turn and rechecking
            // the attempt under it means Stop either saw the turn or already settled the run.
            const [stored, owned, interruptPending] = yield* threadCommands.withLock(
              input.run.threadId,
              Effect.all([
                ingestDelivered(event, deliveredEvent),
                shouldStartProviderTurn().pipe(Effect.orElseSucceed(() => true)),
                input.hasUnpairedRunInterruptRequest === undefined
                  ? Effect.succeed(false)
                  : input.hasUnpairedRunInterruptRequest().pipe(Effect.orElseSucceed(() => false)),
              ]),
            );
            storedEventCount = stored;
            if (!owned || interruptPending) {
              yield* Ref.get(latestProviderThread).pipe(
                Effect.flatMap((providerThread) =>
                  input.session.interruptTurn({
                    providerThread,
                    providerTurnId: startedRootTurn.id,
                  }),
                ),
                Effect.catchCauseIf(
                  (cause) => !Cause.hasInterruptsOnly(cause),
                  (cause) =>
                    Effect.logWarning(
                      "orchestration V2 failed to interrupt a provider turn that started after Stop",
                      { runId: input.run.id, cause },
                    ),
                ),
                Effect.forkIn(scope),
              );
            } else if (
              input.run.restartContinuationOfRunId !== undefined &&
              startedRootTurn.status === "running"
            ) {
              yield* Effect.logInfo("orchestration-v2.restart-continuation.started", {
                threadId: input.run.threadId,
                sourceRunId: input.run.restartContinuationOfRunId,
                runId: input.run.id,
              });
            }
          } else if (deliveredEvent) {
            storedEventCount = yield* ingestDelivered(event, deliveredEvent);
          } else if (
            event.type === "turn_item.updated" &&
            (event.turnItem.type === "assistant_message" || event.turnItem.type === "reasoning") &&
            event.turnItem.streaming &&
            !reservedHeldTurnItemIds.has(event.turnItem.id)
          ) {
            yield* turnItemPositions.allocate({
              threadId: event.turnItem.threadId,
              turnItemId: event.turnItem.id,
              runId: event.turnItem.runId,
            });
            reservedHeldTurnItemIds.add(event.turnItem.id);
          }
          if (event.type === "provider_thread.updated") {
            if (event.providerThread.id === input.providerThread.id && storedEventCount > 0) {
              yield* Ref.set(latestProviderThread, event.providerThread);
              rootSnapshotPendingWork =
                event.pendingBackgroundWork === true ||
                (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0;
            } else if (event.providerThread.id !== input.providerThread.id) {
              if (event.pendingBackgroundWork === true) {
                childSnapshotPendingWork.add(event.providerThread.id);
              } else if (event.pendingBackgroundWork === false) {
                childSnapshotPendingWork.delete(event.providerThread.id);
              }
            }
          }
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.providerTurnId === (yield* Ref.get(eventRouting)).rootProviderTurnId
          ) {
            yield* Ref.update(latestTurnItemOrdinal, (current) =>
              Math.max(current, event.turnItem.ordinal),
            );
          }
          if (event.type === "turn.terminal") {
            input.finishModelProbe?.(
              event.status === "completed",
              DateTime.toEpochMillis(yield* DateTime.now),
            );
            if (event.status === "completed" && activeRecoveryRetryItem !== null) {
              yield* emitRecoveryRetryStatus("completed");
            } else if (
              (event.status === "interrupted" || event.status === "cancelled") &&
              activeRecoveryRetryItem !== null
            ) {
              yield* emitRecoveryRetryStatus(event.status);
            }
            yield* recoveryStore.persistExternalWrites(
              taskRecoveryKey,
              externalWriteLedger.snapshot(),
            );
            yield* Ref.set(terminalEvent, event);
            yield* Ref.set(rootTerminalSeen, true);
            yield* launches.finish(input.attempt.id, event.status === "completed");
            yield* finalizeRootRun(event);
          }
          if (event.type === "background_work.updated") {
            if (event.pending) {
              pendingBackgroundProviderTurns.add(event.providerTurnId);
            } else {
              pendingBackgroundProviderTurns.delete(event.providerTurnId);
            }
          }
          yield* trackChildLifecycle(event, deliveredEvent !== null);
          yield* scheduleIdleFlush;
        });
        const consumeRunEvents = (): Effect.Effect<void, RunExecutionIngestError> =>
          eventSink
            .consumeProviderEvents(
              // Image reads happen here, before an event can join the shared provider commit.
              currentEventSubscription.events.pipe(
                Stream.mapEffect(withMessageMediaSizes),
                Stream.merge(Stream.fromQueue(idleFlushTicks), { haltStrategy: "left" }),
              ),
              (event) =>
                event.type === "idle_flush"
                  ? flushIdleSnapshots(event.at)
                  : Effect.gen(function* () {
                      yield* ingestEvent(yield* routeEvent(event));
                    }),
              Effect.gen(function* () {
                if (
                  (yield* Ref.get(pendingStaleSessionRecovery)) === null &&
                  (yield* Ref.get(pendingAutoRecovery)) === null &&
                  (yield* Ref.get(pendingCompactionResume)) === null &&
                  (yield* agentTurnsSettled)
                ) {
                  yield* endPreviewActivity;
                }
                return yield* shouldStopProviderEventIngestion;
              }),
              // A streamed snapshot the filter will hold back writes nothing, so it stays out of
              // the shared commit. Only a hint: ingestion decides again when the snapshot runs.
              // Untraced: it runs for every snapshot.
              Effect.fnUntraced(function* (
                event: ProviderAdapter.ProviderAdapterEvent | { readonly type: "idle_flush" },
              ) {
                if (event.type === "idle_flush" || (yield* Ref.get(rootTerminalSeen))) return false;
                // The first held snapshot of a turn item still reserves its position.
                if (
                  event.type === "turn_item.updated" &&
                  !reservedHeldTurnItemIds.has(event.turnItem.id)
                )
                  return true;
                return !assistantStreaming.holds(
                  event,
                  DateTime.toEpochMillis(yield* DateTime.now),
                );
              }),
              { threadId: input.run.threadId, delegated: isDelegatedAppThread(input.appThread) },
            )
            .pipe(
              Effect.mapError(
                (cause) => new RunExecutionIngestError({ runId: input.run.id, cause }),
              ),
              Effect.flatMap(() =>
                Effect.gen(function* () {
                  const failed = yield* Ref.getAndSet(pendingFallback, null);
                  if (failed?.status === "failed" && input.tryModelFallback) {
                    yield* cleanupDirtyTailFrames();
                    input.finishModelProbe?.(false, DateTime.toEpochMillis(yield* DateTime.now));
                    const result = yield* input.tryModelFallback({
                      failure: failed.failure,
                      phase: "running",
                      hadProgress:
                        rootTurnHadSideEffects || hasSubstantiveAssistantOutput(failed.failure),
                      unsafe: yield* unknownSideEffects,
                    });
                    if (result.switched) {
                      yield* Ref.set(rootRunFinalized, true);
                      return;
                    }
                    yield* finalizeRootRun({ ...failed, failure: result.failure }, undefined, {
                      failureItemPersisted: false,
                    });
                    return;
                  }
                  const recoverable = yield* Ref.getAndSet(pendingStaleSessionRecovery, null);
                  if (
                    recoverable !== null &&
                    staleSessionRetryCount < MAX_STALE_SESSION_RETRIES &&
                    input.recoverLostNativeSession !== undefined &&
                    currentTurnInput !== undefined
                  ) {
                    staleSessionRetryCount += 1;
                    yield* cleanupDirtyTailFrames();
                    const nextOrdinal = yield* allocateNextProviderTurnOrdinal();
                    // Mark the stale-session provider turn as promptDropped right away so any
                    // concurrent restart sees it was never delivered, while keeping it active until
                    // recovery hands off or loses ownership.
                    const endedTurn = yield* Ref.get(latestRootProviderTurn);
                    const persistEndedTurn = Effect.fnUntraced(function* (
                      turn: OrchestrationV2ProviderTurn,
                      status: OrchestrationV2ProviderTurn["status"],
                      completedAt: DateTime.Utc | null,
                    ) {
                      const now = completedAt ?? (yield* DateTime.now);
                      const providerThread = yield* Ref.get(latestProviderThread);
                      const updatedTurn: OrchestrationV2ProviderTurn = {
                        ...turn,
                        status,
                        promptDropped: true,
                        completedAt,
                      };
                      yield* idAllocator.allocate.event({ threadId: input.run.threadId }).pipe(
                        Effect.flatMap((id) =>
                          eventSink.writeWithEffects({
                            effects: [],
                            events: [
                              {
                                id,
                                type: "provider-turn.updated" as const,
                                threadId: input.run.threadId,
                                runId: input.run.id,
                                nodeId: turn.nodeId,
                                driver: providerThread.driver,
                                providerInstanceId: input.run.providerInstanceId,
                                occurredAt: now,
                                payload: updatedTurn,
                              },
                            ],
                          }),
                        ),
                        Effect.andThen(Ref.set(latestRootProviderTurn, updatedTurn)),
                        Effect.ignore,
                      );
                    });
                    if (endedTurn !== null && !isTerminalProviderTurnStatus(endedTurn.status)) {
                      yield* persistEndedTurn(endedTurn, endedTurn.status, null);
                    }
                    // Stream.ensuring(close) ended the previous subscription when consumeProviderEvents exited;
                    // subscribe before starting the replacement turn so no events from the retry can be missed.
                    const nextSubscription =
                      input.session.subscribeEvents === undefined
                        ? { events: input.session.events, close: Effect.void }
                        : yield* input.session
                            .subscribeEvents()
                            .pipe(
                              Effect.mapError(
                                (cause) =>
                                  new RunExecutionIngestError({ runId: input.run.id, cause }),
                              ),
                            );
                    const recoveryExit = yield* Effect.exit(
                      input.recoverLostNativeSession(currentTurnInput, {
                        reason: "stale_native_session_terminal",
                        providerTurnOrdinal: nextOrdinal,
                      }),
                    );
                    if (Exit.isSuccess(recoveryExit)) {
                      const outcome = recoveryExit.value;
                      if (outcome.status === "recovered") {
                        const previousTurn = yield* Ref.get(latestRootProviderTurn);
                        if (
                          previousTurn !== null &&
                          !isTerminalProviderTurnStatus(previousTurn.status)
                        ) {
                          yield* persistEndedTurn(previousTurn, "failed", yield* DateTime.now);
                        }
                        currentEventSubscription = nextSubscription;
                        yield* Ref.set(latestProviderThread, outcome.providerThread);
                        yield* Ref.set(latestAttempt, outcome.attempt);
                        yield* Ref.set(terminalEvent, null);
                        yield* Ref.set(rootTerminalSeen, false);
                        yield* Ref.set(latestRootProviderTurn, null);
                        rootTurnOwnershipChecked = false;
                        rootTurnAssistantTexts.clear();
                        yield* Ref.update(eventRouting, (routing) => ({
                          ...routing,
                          rootTurnEnded: false,
                          rootProviderTurnId: null,
                        }));
                        return yield* consumeRunEvents();
                      }
                      yield* nextSubscription.close;
                      if (outcome.status === "ownership_lost") {
                        const previousTurn = yield* Ref.get(latestRootProviderTurn);
                        if (
                          previousTurn !== null &&
                          !isTerminalProviderTurnStatus(previousTurn.status)
                        ) {
                          yield* persistEndedTurn(previousTurn, "failed", yield* DateTime.now);
                        }
                        return;
                      }
                      if (outcome.status === "cancelled") {
                        if (outcome.providerThread !== undefined) {
                          yield* Ref.set(latestProviderThread, outcome.providerThread);
                        }
                        if (outcome.attempt !== undefined) {
                          yield* Ref.set(latestAttempt, outcome.attempt);
                        }
                        yield* finalizeRootRun({
                          type: "turn.terminal",
                          driver: recoverable.driver,
                          providerThreadId:
                            outcome.providerThread?.id ?? recoverable.providerThreadId,
                          providerTurnId:
                            outcome.attempt !== undefined
                              ? failedProviderTurnId
                              : recoverable.providerTurnId,
                          runOrdinal: recoverable.runOrdinal,
                          status: "interrupted",
                          failure: null,
                          threadDisposition: recoverable.threadDisposition,
                          ...(recoverable.promptDropped === true
                            ? { promptDropped: true as const }
                            : {}),
                        });
                        return;
                      }
                      if (outcome.status === "failed") {
                        if (outcome.providerThread !== undefined) {
                          yield* Ref.set(latestProviderThread, outcome.providerThread);
                        }
                        if (outcome.attempt !== undefined) {
                          yield* Ref.set(latestAttempt, outcome.attempt);
                        }
                        const latestItemOrdinal = yield* Ref.get(latestTurnItemOrdinal);
                        const recoveryFailure = makeProviderFailure({
                          cause: outcome.error,
                          class: "provider_error",
                        });
                        yield* Effect.logWarning(
                          "orchestration V2 failed to recover stale native session in a fresh session",
                          {
                            runId: input.run.id,
                            code: recoveryFailure.code,
                            reason: sanitizeTextForRecovery(recoveryFailure.message, 240),
                          },
                        );
                        const recoveryTerminal: ProviderTerminalEvent = {
                          ...makeFailedTerminalEvent(recoveryFailure, latestItemOrdinal + 1),
                          providerThreadId:
                            outcome.providerThread?.id ?? recoverable.providerThreadId,
                          providerTurnId:
                            outcome.attempt !== undefined
                              ? failedProviderTurnId
                              : recoverable.providerTurnId,
                          threadDisposition: "broken",
                          ...(recoverable.promptDropped === true
                            ? { promptDropped: true as const }
                            : {}),
                        };
                        yield* finalizeRootRun(recoveryTerminal, undefined, {
                          failureItemPersisted: false,
                        });
                        return;
                      }
                      yield* ingestDelivered(recoverable, recoverable).pipe(
                        Effect.mapError(
                          (cause) => new RunExecutionIngestError({ runId: input.run.id, cause }),
                        ),
                      );
                      yield* finalizeRootRun(recoverable);
                      return;
                    }
                    yield* nextSubscription.close;
                    if (Cause.hasInterruptsOnly(recoveryExit.cause)) {
                      return yield* Effect.interrupt;
                    }
                    const latestItemOrdinal = yield* Ref.get(latestTurnItemOrdinal);
                    const recoveryFailure = makeProviderFailure({
                      cause: Cause.squash(recoveryExit.cause),
                      class: "provider_error",
                    });
                    yield* Effect.logWarning(
                      "orchestration V2 failed to recover stale native session in a fresh session",
                      {
                        runId: input.run.id,
                        code: recoveryFailure.code,
                        reason: sanitizeTextForRecovery(recoveryFailure.message, 240),
                      },
                    );
                    const recoveryTerminal: ProviderTerminalEvent = {
                      ...makeFailedTerminalEvent(recoveryFailure, latestItemOrdinal + 1),
                      providerTurnId: recoverable.providerTurnId,
                      threadDisposition: "broken",
                      ...(recoverable.promptDropped === true
                        ? { promptDropped: true as const }
                        : {}),
                    };
                    yield* finalizeRootRun(recoveryTerminal, undefined, {
                      failureItemPersisted: false,
                    });
                    return;
                  }
                  const compactionResume = yield* Ref.getAndSet(pendingCompactionResume, null);
                  if (
                    compactionResume !== null &&
                    input.recoverFailedTurn !== undefined &&
                    currentTurnInput !== undefined
                  ) {
                    const compactionTerminal = yield* Ref.get(terminalEvent);
                    const interrupted =
                      compactionTerminal?.status === "interrupted" ||
                      compactionTerminal?.status === "cancelled" ||
                      (input.hasUnpairedRunInterruptRequest !== undefined &&
                        (yield* input
                          .hasUnpairedRunInterruptRequest()
                          .pipe(Effect.orElseSucceed(() => false))));
                    if (interrupted) {
                      yield* emitRecoveryRetryStatus("interrupted");
                      yield* finalizeRootRun(
                        compactionTerminal ?? {
                          type: "turn.terminal",
                          driver: compactionResume.originalTerminal.driver,
                          providerThreadId: compactionResume.originalTerminal.providerThreadId,
                          providerTurnId: compactionResume.originalTerminal.providerTurnId,
                          runOrdinal: compactionResume.originalTerminal.runOrdinal,
                          status: "interrupted",
                          failure: null,
                          threadDisposition: "reusable",
                        },
                      );
                      return;
                    }
                    if (
                      compactionTerminal?.status === "failed" &&
                      compactionTerminal.failure !== null
                    ) {
                      const compactionNow = yield* DateTime.now;
                      const compactionClassification = classifyProviderFailure({
                        driver: compactionTerminal.driver,
                        failure: compactionTerminal.failure,
                        threadDisposition: compactionTerminal.threadDisposition,
                        promptDropped: compactionTerminal.promptDropped,
                        hadProgress: compactionResume.hadProgress,
                        isScheduledRun: input.message.scheduledTaskId !== undefined,
                        nowMs: DateTime.toEpochMillis(compactionNow),
                      });
                      if (compactionClassification.category === "hard_reject") {
                        yield* emitRecoveryRetryStatus("failed");
                        yield* finalizeRootRun(compactionTerminal, undefined, {
                          failureItemPersisted: false,
                        });
                        return;
                      }
                    }
                    if (externalWriteLedger.hasInProgressWrites()) {
                      const inProgressList = externalWriteLedger
                        .inProgressEntries()
                        .map((entry) => `[${entry.kind}] ${entry.summary}`)
                        .join("; ");
                      const baseTerminal =
                        compactionTerminal?.status === "failed"
                          ? compactionTerminal
                          : compactionResume.originalTerminal;
                      const guardedFailure = makeProviderFailure({
                        class: baseTerminal.failure.class,
                        code: baseTerminal.failure.code,
                        retryable: false,
                        message: `${baseTerminal.failure.message} Auto-recovery paused for manual confirmation because non-idempotent external write(s) were in progress with unknown outcome: ${inProgressList || "unknown operation"}. Verify whether they already succeeded before retrying.`,
                      });
                      yield* emitRecoveryRetryStatus("failed");
                      yield* finalizeRootRun(
                        { ...baseTerminal, failure: guardedFailure },
                        undefined,
                        { failureItemPersisted: false },
                      );
                      return;
                    }
                    yield* cleanupDirtyTailFrames();
                    const compactionSucceeded = compactionTerminal?.status === "completed";
                    const nextStrategy: Exclude<RuntimeRecoveryStrategy, "none"> =
                      compactionSucceeded ? "retry_in_place" : "clean_session_resume";
                    const resumeFailureMessage =
                      compactionTerminal?.status === "failed"
                        ? compactionTerminal.failure.message
                        : compactionResume.originalTerminal.failure.message;
                    const internalContinuationPrompt = buildInternalContinuationPrompt({
                      mode: compactionSucceeded ? "compact_and_resume" : "clean_session_resume",
                      originalUserPrompt: currentTurnInput.message.text,
                      completedStepSummaries: [...completedStepSummaries.values()],
                      externalWrites: externalWriteLedger.snapshot(),
                      failureReason: resumeFailureMessage,
                    });
                    const nextSubscription =
                      input.session.subscribeEvents === undefined
                        ? { events: input.session.events, close: Effect.void }
                        : yield* input.session
                            .subscribeEvents()
                            .pipe(
                              Effect.mapError(
                                (cause) =>
                                  new RunExecutionIngestError({ runId: input.run.id, cause }),
                              ),
                            );
                    const nextOrdinal = yield* allocateNextProviderTurnOrdinal();
                    const resumeExit = yield* Effect.exit(
                      input.recoverFailedTurn(currentTurnInput, {
                        category: "context_overflow",
                        strategy: nextStrategy,
                        attemptNumber: compactionResume.attemptNumber,
                        maxAttempts: compactionResume.maxAttempts,
                        providerTurnOrdinal: nextOrdinal,
                        failure: compactionResume.originalTerminal.failure,
                        reason: resumeFailureMessage,
                        internalContinuationPrompt,
                        skipOriginalAttachments: compactionResume.skipOriginalAttachments,
                      }),
                    );
                    if (Exit.isSuccess(resumeExit) && resumeExit.value.status === "recovered") {
                      currentEventSubscription = nextSubscription;
                      yield* Ref.set(latestProviderThread, resumeExit.value.providerThread);
                      yield* Ref.set(latestAttempt, resumeExit.value.attempt);
                      yield* Ref.set(terminalEvent, null);
                      yield* Ref.set(rootTerminalSeen, false);
                      yield* Ref.set(latestRootProviderTurn, null);
                      rootTurnOwnershipChecked = false;
                      yield* Ref.update(eventRouting, (routing) => ({
                        ...routing,
                        rootTurnEnded: false,
                        rootProviderTurnId: null,
                      }));
                      return yield* consumeRunEvents();
                    }
                    yield* nextSubscription.close;
                    if (Exit.isFailure(resumeExit) && Cause.hasInterruptsOnly(resumeExit.cause)) {
                      return yield* Effect.interrupt;
                    }
                    if (
                      Exit.isSuccess(resumeExit) &&
                      resumeExit.value.status === "ownership_lost"
                    ) {
                      return;
                    }
                    if (Exit.isSuccess(resumeExit) && resumeExit.value.status === "cancelled") {
                      yield* emitRecoveryRetryStatus("interrupted");
                      yield* finalizeRootRun({
                        type: "turn.terminal",
                        driver: compactionResume.originalTerminal.driver,
                        providerThreadId:
                          resumeExit.value.providerThread?.id ??
                          compactionResume.originalTerminal.providerThreadId,
                        providerTurnId: compactionResume.originalTerminal.providerTurnId,
                        runOrdinal: compactionResume.originalTerminal.runOrdinal,
                        status: "interrupted",
                        failure: null,
                        threadDisposition: compactionResume.originalTerminal.threadDisposition,
                      });
                      return;
                    }
                    yield* emitRecoveryRetryStatus("failed");
                    yield* finalizeRootRun(compactionResume.originalTerminal, undefined, {
                      failureItemPersisted: false,
                    });
                    return;
                  }
                  const autoRecovery = yield* Ref.getAndSet(pendingAutoRecovery, null);
                  if (
                    autoRecovery !== null &&
                    input.recoverFailedTurn !== undefined &&
                    currentTurnInput !== undefined
                  ) {
                    const {
                      terminal: failedTerminal,
                      classification: failedClassification,
                      decision,
                      hadProgress,
                    } = autoRecovery;
                    const checkInterruptedOrUnowned = Effect.gen(function* () {
                      const interruptRequested =
                        input.hasUnpairedRunInterruptRequest !== undefined &&
                        (yield* input
                          .hasUnpairedRunInterruptRequest()
                          .pipe(Effect.orElseSucceed(() => false)));
                      if (interruptRequested) return "cancelled" as const;
                      const owned =
                        input.shouldStartProviderTurn === undefined
                          ? true
                          : yield* input
                              .shouldStartProviderTurn()
                              .pipe(Effect.orElseSucceed(() => false));
                      return owned ? ("ok" as const) : ("ownership_lost" as const);
                    });
                    const beforeSleep = yield* checkInterruptedOrUnowned;
                    if (beforeSleep === "ownership_lost") {
                      return;
                    }
                    if (beforeSleep === "cancelled") {
                      yield* emitRecoveryRetryStatus("interrupted");
                      yield* finalizeRootRun({
                        type: "turn.terminal",
                        driver: failedTerminal.driver,
                        providerThreadId: failedTerminal.providerThreadId,
                        providerTurnId: failedTerminal.providerTurnId,
                        runOrdinal: failedTerminal.runOrdinal,
                        status: "interrupted",
                        failure: null,
                        threadDisposition: failedTerminal.threadDisposition,
                      });
                      return;
                    }
                    yield* cleanupDirtyTailFrames();
                    yield* emitRecoveryRetryStatus("running", {
                      failure: failedTerminal.failure,
                      retry: {
                        attempt: decision.attemptNumber,
                        maxAttempts: decision.maxAttempts,
                        retryDelayMs: decision.delayMs,
                      },
                    });
                    if (decision.delayMs > 0) {
                      yield* Effect.sleep(Duration.millis(decision.delayMs));
                    }
                    const afterSleep = yield* checkInterruptedOrUnowned;
                    if (afterSleep === "ownership_lost") {
                      return;
                    }
                    if (afterSleep === "cancelled") {
                      yield* emitRecoveryRetryStatus("interrupted");
                      yield* finalizeRootRun({
                        type: "turn.terminal",
                        driver: failedTerminal.driver,
                        providerThreadId: failedTerminal.providerThreadId,
                        providerTurnId: failedTerminal.providerTurnId,
                        runOrdinal: failedTerminal.runOrdinal,
                        status: "interrupted",
                        failure: null,
                        threadDisposition: failedTerminal.threadDisposition,
                      });
                      return;
                    }
                    // Re-check both in-memory and persisted external write ledgers AFTER backoff
                    // sleep, immediately before dispatching recovery, in case an unsettled write
                    // landed during the backoff window.
                    const persistedAfterSleep = yield* recoveryStore.getBudget(taskRecoveryKey);
                    const persistedInProgressAfterSleep = persistedAfterSleep.externalWrites.filter(
                      (entry) => entry.state === "in_progress",
                    );
                    if (
                      externalWriteLedger.hasInProgressWrites() ||
                      persistedInProgressAfterSleep.length > 0
                    ) {
                      const inProgressEntries =
                        externalWriteLedger.inProgressEntries().length > 0
                          ? externalWriteLedger.inProgressEntries()
                          : persistedInProgressAfterSleep;
                      const inProgressList = inProgressEntries
                        .map((entry) => `[${entry.kind}] ${entry.summary}`)
                        .join("; ");
                      const guardedFailure = makeProviderFailure({
                        class: failedTerminal.failure.class,
                        code: failedTerminal.failure.code,
                        retryable: false,
                        message: `${failedTerminal.failure.message} Auto-recovery paused for manual confirmation because non-idempotent external write(s) were in progress with unknown outcome: ${inProgressList || "unknown operation"}. Verify whether they already succeeded before retrying.`,
                      });
                      yield* emitRecoveryRetryStatus("failed");
                      yield* finalizeRootRun(
                        { ...failedTerminal, failure: guardedFailure },
                        undefined,
                        { failureItemPersisted: false },
                      );
                      return;
                    }
                    const endedTurn = yield* Ref.get(latestRootProviderTurn);
                    if (endedTurn !== null && !isTerminalProviderTurnStatus(endedTurn.status)) {
                      const settledAt = yield* DateTime.now;
                      const providerThread = yield* Ref.get(latestProviderThread);
                      const failedTurnSnapshot: OrchestrationV2ProviderTurn = {
                        ...endedTurn,
                        status: "failed",
                        completedAt: settledAt,
                      };
                      yield* idAllocator.allocate.event({ threadId: input.run.threadId }).pipe(
                        Effect.flatMap((id) =>
                          eventSink.writeWithEffects({
                            effects: [],
                            events: [
                              {
                                id,
                                type: "provider-turn.updated" as const,
                                threadId: input.run.threadId,
                                runId: input.run.id,
                                nodeId: endedTurn.nodeId,
                                driver: providerThread.driver,
                                providerInstanceId: input.run.providerInstanceId,
                                occurredAt: settledAt,
                                payload: failedTurnSnapshot,
                              },
                            ],
                          }),
                        ),
                        Effect.andThen(Ref.set(latestRootProviderTurn, failedTurnSnapshot)),
                        Effect.ignore,
                      );
                    }
                    const nextSubscription =
                      input.session.subscribeEvents === undefined
                        ? { events: input.session.events, close: Effect.void }
                        : yield* input.session
                            .subscribeEvents()
                            .pipe(
                              Effect.mapError(
                                (cause) =>
                                  new RunExecutionIngestError({ runId: input.run.id, cause }),
                              ),
                            );
                    const needsHiddenContinuation =
                      hadProgress ||
                      decision.strategy !== "retry_in_place" ||
                      decision.requiresVerifyFirst ||
                      externalWriteLedger.snapshot().length > 0;
                    const internalContinuationPrompt = needsHiddenContinuation
                      ? buildInternalContinuationPrompt({
                          mode: decision.strategy,
                          originalUserPrompt: currentTurnInput.message.text,
                          completedStepSummaries: [...completedStepSummaries.values()],
                          externalWrites: externalWriteLedger.snapshot(),
                          failureReason: failedTerminal.failure.message,
                        })
                      : undefined;
                    const cleanSessionFallbackPrompt =
                      decision.strategy === "compact_and_resume"
                        ? buildInternalContinuationPrompt({
                            mode: "clean_session_resume",
                            originalUserPrompt: currentTurnInput.message.text,
                            completedStepSummaries: [...completedStepSummaries.values()],
                            externalWrites: externalWriteLedger.snapshot(),
                            failureReason: failedTerminal.failure.message,
                          })
                        : undefined;
                    const nextOrdinal = yield* allocateNextProviderTurnOrdinal();
                    const recoveryExit = yield* Effect.exit(
                      input.recoverFailedTurn(currentTurnInput, {
                        category: decision.category,
                        strategy: decision.strategy,
                        attemptNumber: decision.attemptNumber,
                        maxAttempts: decision.maxAttempts,
                        providerTurnOrdinal: nextOrdinal,
                        failure: failedTerminal.failure,
                        reason: failedTerminal.failure.message,
                        ...(internalContinuationPrompt === undefined
                          ? {}
                          : { internalContinuationPrompt }),
                        ...(cleanSessionFallbackPrompt === undefined
                          ? {}
                          : { cleanSessionFallbackPrompt }),
                        skipOriginalAttachments: failedClassification.dropAttachmentsOnCleanResume,
                      }),
                    );
                    if (Exit.isSuccess(recoveryExit)) {
                      const outcome = recoveryExit.value;
                      if (outcome.status === "recovered") {
                        if (outcome.awaitingCompaction === true) {
                          yield* Ref.set(pendingCompactionResume, {
                            originalTerminal: failedTerminal,
                            attemptNumber: decision.attemptNumber,
                            maxAttempts: decision.maxAttempts,
                            hadProgress,
                            skipOriginalAttachments:
                              failedClassification.dropAttachmentsOnCleanResume,
                          });
                        }
                        currentEventSubscription = nextSubscription;
                        yield* Ref.set(latestProviderThread, outcome.providerThread);
                        yield* Ref.set(latestAttempt, outcome.attempt);
                        yield* Ref.set(terminalEvent, null);
                        yield* Ref.set(rootTerminalSeen, false);
                        yield* Ref.set(latestRootProviderTurn, null);
                        rootTurnOwnershipChecked = false;
                        yield* Ref.update(eventRouting, (routing) => ({
                          ...routing,
                          rootTurnEnded: false,
                          rootProviderTurnId: null,
                        }));
                        return yield* consumeRunEvents();
                      }
                      yield* nextSubscription.close;
                      if (outcome.status === "ownership_lost") {
                        return;
                      }
                      if (outcome.status === "cancelled") {
                        yield* emitRecoveryRetryStatus("interrupted");
                        yield* finalizeRootRun({
                          type: "turn.terminal",
                          driver: failedTerminal.driver,
                          providerThreadId:
                            outcome.providerThread?.id ?? failedTerminal.providerThreadId,
                          providerTurnId: failedTerminal.providerTurnId,
                          runOrdinal: failedTerminal.runOrdinal,
                          status: "interrupted",
                          failure: null,
                          threadDisposition: failedTerminal.threadDisposition,
                        });
                        return;
                      }
                      if (outcome.status === "failed") {
                        if (outcome.providerThread !== undefined) {
                          yield* Ref.set(latestProviderThread, outcome.providerThread);
                        }
                        if (outcome.attempt !== undefined) {
                          yield* Ref.set(latestAttempt, outcome.attempt);
                        }
                        yield* emitRecoveryRetryStatus("failed");
                        const latestItemOrdinal = yield* Ref.get(latestTurnItemOrdinal);
                        const recoveryFailure = makeProviderFailure({
                          cause: outcome.error,
                          class: "provider_error",
                        });
                        yield* finalizeRootRun(
                          {
                            ...makeFailedTerminalEvent(recoveryFailure, latestItemOrdinal + 1),
                            providerThreadId:
                              outcome.providerThread?.id ?? failedTerminal.providerThreadId,
                            providerTurnId: failedTerminal.providerTurnId,
                            threadDisposition: failedTerminal.threadDisposition,
                          },
                          undefined,
                          { failureItemPersisted: false },
                        );
                        return;
                      }
                      // not_recoverable: fall through and finalize original failure.
                      yield* emitRecoveryRetryStatus("failed");
                      yield* ingestDelivered(failedTerminal, failedTerminal).pipe(
                        Effect.mapError(
                          (cause) => new RunExecutionIngestError({ runId: input.run.id, cause }),
                        ),
                      );
                      yield* finalizeRootRun(failedTerminal);
                      return;
                    }
                    yield* nextSubscription.close;
                    if (Cause.hasInterruptsOnly(recoveryExit.cause)) {
                      return yield* Effect.interrupt;
                    }
                    yield* emitRecoveryRetryStatus("failed");
                    const latestItemOrdinal = yield* Ref.get(latestTurnItemOrdinal);
                    const recoveryFailure = makeProviderFailure({
                      cause: Cause.squash(recoveryExit.cause),
                      class: "provider_error",
                    });
                    yield* finalizeRootRun(
                      {
                        ...makeFailedTerminalEvent(recoveryFailure, latestItemOrdinal + 1),
                        providerTurnId: failedTerminal.providerTurnId,
                        threadDisposition: failedTerminal.threadDisposition,
                      },
                      undefined,
                      { failureItemPersisted: false },
                    );
                    return;
                  }
                  const terminal = yield* Ref.get(terminalEvent);
                  if (terminal === null) {
                    // A session release interrupts or fails the stream; a clean
                    // end without a terminal means the run would never settle.
                    return yield* new RunExecutionIngestError({
                      runId: input.run.id,
                      cause: new ProviderAdapter.ProviderAdapterEventStreamError({
                        driver: input.providerThread.driver,
                        providerSessionId: input.providerSessionId,
                        raisedByT3: true,
                        cause: "Provider event stream ended without a root terminal.",
                      }),
                    });
                  }
                  yield* finalizeRootRun(terminal);
                }),
              ),
            );
        const consumeEvents = consumeRunEvents().pipe(
          Effect.ensuring(closeIdleFlush),
          // Server shutdown interrupts the subscription and leaves the run to
          // restart recovery; every other failure fails the run.
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.gen(function* () {
                yield* launches.finish(input.attempt.id, false);
                const completedAt = yield* DateTime.now;
                const routing = yield* Ref.get(eventRouting);
                const latestTurn = yield* Ref.get(latestRootProviderTurn);
                const rootProviderTurn =
                  flushingUsage?.tokenUsage &&
                  latestTurn?.id === flushingUsage.id &&
                  !latestTurn.tokenUsage
                    ? { ...latestTurn, tokenUsage: flushingUsage.tokenUsage }
                    : latestTurn;
                const squashed = Cause.squash(cause);
                // An exclusive session closes when its thread detaches, and no terminal
                // follows. The process is gone, so a handoff settles here with no interrupt.
                if (
                  isRunExecutionIngestError(squashed) &&
                  isProviderEventStreamError(squashed.cause) &&
                  squashed.cause.detachedThreadId === input.run.threadId &&
                  (yield* workspaceHandedOff)
                ) {
                  const handedOff = yield* finalizeRootRun(
                    {
                      type: "turn.terminal",
                      driver: input.providerThread.driver,
                      providerThreadId: input.providerThread.id,
                      providerTurnId: routing.rootProviderTurnId ?? failedProviderTurnId,
                      runOrdinal: input.run.ordinal,
                      status: "interrupted",
                      failure: null,
                      threadDisposition: "reusable",
                    },
                    rootProviderTurn === null ||
                      isTerminalProviderTurnStatus(rootProviderTurn.status)
                      ? undefined
                      : { ...rootProviderTurn, status: "interrupted", completedAt },
                  ).pipe(
                    Effect.as(true),
                    Effect.catchCauseIf(
                      (settleCause) => !Cause.hasInterruptsOnly(settleCause),
                      (settleCause) =>
                        Effect.logWarning(
                          "orchestration V2 failed to settle a run after its workspace handoff",
                          { runId: input.run.id, cause: settleCause },
                        ).pipe(Effect.as(false)),
                    ),
                  );
                  if (handedOff) {
                    // Its tool calls, the handoff's own among them, died with that process.
                    yield* endWorkLostAfterRootRun(completedAt);
                    return;
                  }
                }
                yield* Effect.logWarning("orchestration V2 provider event ingestion failed", {
                  runId: input.run.id,
                  cause,
                });
                // An adapter fails its stream when its runtime is gone. A failed write, or a session T3
                // released or saw end, leaves work that can still report or that the releaser settles.
                const runtimeLost =
                  isRunExecutionIngestError(squashed) &&
                  isProviderEventStreamError(squashed.cause) &&
                  squashed.cause.raisedByT3 !== true;
                if (yield* Ref.get(rootRunFinalized)) {
                  if (runtimeLost) yield* endWorkLostAfterRootRun(completedAt);
                  return;
                }
                const providerThread = yield* Ref.get(latestProviderThread);
                // Stop background work too; the failed consumer cannot persist terminal events.
                const abandonedProviderTurn =
                  routing.rootProviderTurnId !== null && !routing.rootTurnEnded
                    ? yield* input.session
                        .interruptTurn({
                          providerThread,
                          providerTurnId: routing.rootProviderTurnId,
                          requestRuntimeRestart: true,
                        })
                        .pipe(
                          Effect.as(true),
                          // An adapter whose session scope is closing exits interrupted. That is
                          // its fiber, not this one: Effect never hands a fiber its own interrupt.
                          Effect.catchCause((interruptCause) =>
                            Effect.logWarning(
                              "orchestration V2 failed to interrupt turn after ingestion failure",
                              { runId: input.run.id, cause: interruptCause },
                            ).pipe(Effect.as(false)),
                          ),
                          // A failed interrupt leaves the stored turn running so the next start
                          // retries it. The snapshot is cached before it is published, so it may
                          // not be stored: replay a terminal one as-is.
                          Effect.map((interrupted) =>
                            !interrupted || rootProviderTurn === null
                              ? null
                              : isTerminalProviderTurnStatus(rootProviderTurn.status)
                                ? rootProviderTurn
                                : {
                                    ...rootProviderTurn,
                                    status: "interrupted" as const,
                                    completedAt,
                                  },
                          ),
                        )
                    : null;
                const latestItemOrdinal = yield* Ref.get(latestTurnItemOrdinal);
                const openSubagents = yield* Ref.get(openRunOwnedSubagents);
                const droppedPrompt =
                  (yield* Ref.get(terminalEvent))?.promptDropped === true ||
                  rootProviderTurn?.promptDropped === true;
                const recoveredHandoffs =
                  droppedPrompt && input.loadDroppedInlineHandoffs !== undefined
                    ? yield* input.loadDroppedInlineHandoffs()
                    : undefined;
                const lostToolCalls = runtimeLost
                  ? yield* loadLostRootToolCalls.pipe(
                      Effect.catchCauseIf(
                        (loadCause) => !Cause.hasInterruptsOnly(loadCause),
                        (loadCause) =>
                          Effect.logWarning(
                            "orchestration V2 failed to read tool calls lost with the provider runtime",
                            { runId: input.run.id, cause: loadCause },
                          ).pipe(Effect.as([])),
                      ),
                    )
                  : [];
                const currentAttempt = yield* Ref.get(latestAttempt);
                let nextRetryWarningAt = completedAt;
                const writeFailedRun = (snapshot: typeof abandonedProviderTurn) =>
                  writeFinalRunEvents({
                    run: input.run,
                    rootNode: input.rootNode,
                    checkpointScope: input.checkpointScope,
                    providerThread,
                    attempt: { ...currentAttempt, providerThreadId: providerThread.id },
                    writeIfRunCurrent: {
                      activeAttemptId: input.attempt.id,
                      expectedStatus: "running",
                    },
                    openRunOwnedSubagents: openSubagents,
                    ...(snapshot === null ? {} : { abandonedProviderTurn: snapshot }),
                    ...(recoveredHandoffs === undefined
                      ? {}
                      : { restoredHandoffs: recoveredHandoffs }),
                    lostToolCalls,
                    completedAt,
                    terminal: {
                      ...makeFailedTerminalEvent(
                        makeProviderFailure({
                          cause: squashed,
                          message:
                            knownProviderFailureMessage(squashed) ??
                            userFacingDatabaseErrorMessage(squashed),
                          class: "unknown",
                        }),
                        latestItemOrdinal + 1,
                      ),
                      ...(droppedPrompt ? { promptDropped: true as const } : {}),
                    },
                    failureItemPersisted: false,
                    refreshAfterTurn,
                  });
                yield* writeFailedRun(abandonedProviderTurn).pipe(
                  // A unique violation repeats on every retry, and the turn snapshot is the one
                  // row keyed by provider data: settle without it, and stop if that still collides.
                  Effect.catchCauseIf(
                    (writeCause) =>
                      abandonedProviderTurn !== null && hasUniqueViolation(writeCause),
                    () => writeFailedRun(null),
                  ),
                  // Storage failures can be defects; retry both failure channels.
                  Effect.catchCause((writeCause) =>
                    Effect.gen(function* () {
                      if (Cause.hasInterruptsOnly(writeCause)) {
                        return yield* Effect.failCause(writeCause);
                      }
                      const now = yield* DateTime.now;
                      if (DateTime.isGreaterThanOrEqualTo(now, nextRetryWarningAt)) {
                        yield* Effect.logWarning(
                          "orchestration V2 run failure finalization retry",
                          {
                            runId: input.run.id,
                            attemptId: input.attempt.id,
                            cause: writeCause,
                          },
                        );
                        // Persistent storage failures must not flood the same disk.
                        nextRetryWarningAt = DateTime.add(now, { minutes: 10 });
                      }
                      return yield* Effect.fail(writeCause);
                    }),
                  ),
                  // oxlint-disable-next-line t3code/no-unbounded-retry -- a failed run must reach its terminal write; forked in the service scope, so only shutdown ends it
                  Effect.retry({
                    schedule: Schedule.exponential("1 second").pipe(
                      Schedule.modifyDelay(({ duration }) =>
                        Effect.succeed(Duration.min(duration, Duration.seconds(30))),
                      ),
                    ),
                    while: (failure) => !(Cause.isCause(failure) && hasUniqueViolation(failure)),
                  }),
                  // Startup may cancel the consumer and fail its own terminal
                  // write. Only service shutdown or the atomic gate ends recovery.
                  Effect.forkIn(scope),
                  Effect.flatMap(Fiber.join),
                );
              }),
          ),
          Effect.ensuring(endPreviewActivity),
          Effect.ensuring(Effect.suspend(() => currentEventSubscription.close)),
        );

        // A provider turn is a sign that the session is still alive. Keep
        // its already-issued MCP credential valid even when the agent goes
        // a long time between browser-tool calls.
        const touchMcpCredential = McpSessionRegistry.touchActiveMcpThread(input.run.threadId).pipe(
          Effect.ignoreCause({
            log: true,
            message: "Failed to refresh MCP credential liveness.",
          }),
        );
        // Install the consumer's finalizers before Stop can interrupt startup. Once we
        // submit the turn, the consumer must outlive the startup worker.
        const prepared = yield* Effect.acquireUseRelease(
          Effect.forkDetach(consumeEvents, { startImmediately: true }),
          (providerEventFiber) =>
            Effect.gen(function* () {
              yield* touchMcpCredential;
              const appContext = yield* McpAppModelContext.forProvider(
                mcpAppModelContext,
                input.run.threadId,
              );
              // Ingestion can settle the run during the context read. A failed
              // ownership read fails the start below.
              const shouldStart =
                input.shouldStartProviderTurn === undefined
                  ? Exit.succeed(true)
                  : yield* Effect.exit(input.shouldStartProviderTurn());
              if (Exit.isFailure(shouldStart) || !shouldStart.value) input.releaseModelProbe?.();
              if (Exit.isSuccess(shouldStart) && !shouldStart.value) return null;
              return { providerEventFiber, appContext, shouldStart };
            }),
          (fiber, exit) =>
            Exit.isFailure(exit) || exit.value === null ? Fiber.interrupt(fiber) : Effect.void,
        );
        if (prepared === null) return;
        const { providerEventFiber, appContext, shouldStart } = prepared;
        const turnInput = {
          appThread: input.appThread,
          threadId: input.run.threadId,
          runId: input.run.id,
          runOrdinal: input.run.ordinal,
          providerTurnOrdinal: input.providerTurnOrdinal,
          ...(input.nativeThreadHasTurns === undefined
            ? {}
            : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
          ...(input.run.restartContinuationOfRunId === undefined
            ? {}
            : {
                restartContinuationOfRunId: input.run.restartContinuationOfRunId,
              }),
          attemptId: input.attemptId,
          rootNodeId: input.rootNode.id,
          providerThread: input.providerThread,
          message: input.message,
          modelSelection: input.modelSelection,
          runtimePolicy: input.runtimePolicy,
          ...(appContext.length === 0 ? {} : { appContext }),
          ...(input.readLatestProviderTurnOrdinal === undefined
            ? {}
            : { readLatestProviderTurnOrdinal: input.readLatestProviderTurnOrdinal }),
          ...(input.reserveProviderTurnOrdinal === undefined
            ? {}
            : { reserveProviderTurnOrdinal: input.reserveProviderTurnOrdinal }),
          authorizeAdapterRetry: Effect.fn("RunExecutionService.authorizeAdapterRetry")(
            function* (retryRequest: {
              readonly reason: string;
              readonly countsAsAutoContinuation?: boolean;
              readonly mode?: "check" | "reserve";
            }) {
              if (input.message.scheduledTaskId !== undefined) return false;
              if (externalWriteLedger.hasInProgressWrites()) return false;
              const reservationInput = {
                taskKey: taskRecoveryKey,
                kind: "adapter_retry" as const,
                progressFingerprint: buildProgressFingerprint(),
                externalWrites: externalWriteLedger.snapshot(),
                countsAsAutoContinuation: retryRequest.countsAsAutoContinuation === true,
              };
              const reservation =
                retryRequest.mode === "check"
                  ? yield* recoveryStore.checkExternalRecovery(reservationInput)
                  : yield* recoveryStore.tryReserveExternalRecovery(reservationInput);
              return reservation.allowed;
            },
          ),
        };
        currentTurnInput = turnInput;
        const compact =
          input.message.attachments.length === 0 &&
          input.message.text.trim().toLowerCase() === "/compact";
        const { message: _message, ...resumeInput } = turnInput;
        let startSkippedByRecovery = false;
        const startTurn =
          input.resume === true
            ? (input.session.resumeTurn?.({ ...resumeInput, messageId: input.message.messageId }) ??
              Effect.fail(
                new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: input.session.driver,
                  threadId: input.run.threadId,
                  providerThreadId: input.providerThread.id,
                  runId: input.run.id,
                  cause: new ProviderAdapter.ProviderResumeUnsupportedError({
                    driver: input.session.driver,
                    providerThreadId: input.providerThread.id,
                  }),
                }),
              ))
            : compact
              ? (input.session.compactThread?.(turnInput) ??
                Effect.fail(
                  new ProviderAdapter.ProviderAdapterTurnStartError({
                    driver: input.session.driver,
                    threadId: input.run.threadId,
                    providerThreadId: input.providerThread.id,
                    runId: input.run.id,
                    cause: new ProviderAdapter.ProviderCompactionUnsupportedError({
                      driver: input.session.driver,
                      providerThreadId: input.providerThread.id,
                    }),
                  }),
                ))
              : input.session.startTurn(turnInput).pipe(
                  Effect.catch((error) =>
                    input.recoverLostNativeSession === undefined ||
                    input.message.scheduledTaskId !== undefined ||
                    externalWriteLedger.hasInProgressWrites()
                      ? Effect.fail(error)
                      : input
                          .recoverLostNativeSession(turnInput, error, {
                            reserveRecoveryBudget: () =>
                              recoveryStore
                                .tryReserveExternalRecovery({
                                  taskKey: taskRecoveryKey,
                                  kind: "stale_session",
                                  progressFingerprint: buildProgressFingerprint(),
                                  externalWrites: externalWriteLedger.snapshot(),
                                  countsAsAutoContinuation: true,
                                })
                                .pipe(Effect.map((reservation) => reservation.allowed)),
                          })
                          .pipe(
                            Effect.flatMap((outcome) => {
                              if (outcome.status === "recovered") {
                                return Ref.set(latestProviderThread, outcome.providerThread).pipe(
                                  Effect.andThen(Ref.set(latestAttempt, outcome.attempt)),
                                );
                              }
                              if (outcome.status === "cancelled") {
                                startSkippedByRecovery = true;
                                return Effect.gen(function* () {
                                  if (outcome.providerThread !== undefined) {
                                    yield* Ref.set(latestProviderThread, outcome.providerThread);
                                  }
                                  if (outcome.attempt !== undefined) {
                                    yield* Ref.set(latestAttempt, outcome.attempt);
                                  }
                                  yield* Fiber.interrupt(providerEventFiber);
                                  const providerThread = yield* Ref.get(latestProviderThread);
                                  const currentAttempt = yield* Ref.get(latestAttempt);
                                  const latestItemOrdinal = yield* Ref.get(latestTurnItemOrdinal);
                                  const openSubagents = yield* Ref.get(openRunOwnedSubagents);
                                  const interruptedTerminal: ProviderTerminalEvent = {
                                    ...makeFailedTerminalEvent(
                                      makeProviderFailure({
                                        class: "provider_error",
                                        message: "Interrupted",
                                      }),
                                      latestItemOrdinal + 1,
                                    ),
                                    providerThreadId: providerThread.id,
                                    status: "interrupted",
                                    failure: null,
                                    threadDisposition: "broken",
                                    promptDropped: true,
                                  };
                                  yield* writeFinalRunEvents({
                                    run: input.run,
                                    rootNode: input.rootNode,
                                    checkpointScope: input.checkpointScope,
                                    providerThread,
                                    attempt: {
                                      ...currentAttempt,
                                      providerThreadId: providerThread.id,
                                    },
                                    writeIfRunCurrent: {
                                      activeAttemptId: input.attempt.id,
                                      expectedStatus: "running",
                                    },
                                    openRunOwnedSubagents: openSubagents,
                                    terminal: interruptedTerminal,
                                    failureItemPersisted: true,
                                    refreshAfterTurn,
                                  });
                                }).pipe(
                                  Effect.catchCause((writeCause) =>
                                    Effect.logWarning(
                                      "orchestration V2 failed to finalize cancelled recovery",
                                      { runId: input.run.id, cause: writeCause },
                                    ),
                                  ),
                                );
                              }
                              if (outcome.status === "ownership_lost") {
                                startSkippedByRecovery = true;
                                return Fiber.interrupt(providerEventFiber).pipe(Effect.asVoid);
                              }
                              if (outcome.status === "failed") {
                                return Effect.gen(function* () {
                                  if (outcome.providerThread !== undefined) {
                                    yield* Ref.set(latestProviderThread, outcome.providerThread);
                                  }
                                  if (outcome.attempt !== undefined) {
                                    yield* Ref.set(latestAttempt, outcome.attempt);
                                  }
                                  return yield* outcome.error;
                                });
                              }
                              return Effect.fail(error);
                            }),
                          ),
                  ),
                );
        const startWithRetry = Effect.gen(function* () {
          input.onModelProbeStarted?.();
          let result = yield* Effect.result(startTurn);
          while (
            result._tag === "Failure" &&
            input.tryModelFallback &&
            !input.resume &&
            !compact &&
            !input.outcomeUnknown?.(result.failure) &&
            !(yield* unknownSideEffects)
          ) {
            const failure = extractFailureFromCause(result.failure);
            const classification = classifyProviderFailure({
              driver: input.session.driver,
              failure,
              threadDisposition: "broken",
              hadProgress: false,
              isScheduledRun: input.message.scheduledTaskId !== undefined,
              nowMs: DateTime.toEpochMillis(yield* DateTime.now),
            });
            if (classification.category !== "transient_transport_or_rate_limit") break;
            const decision = yield* recoveryStore.planAndCommitRecovery({
              taskKey: taskRecoveryKey,
              classification,
              progressFingerprint: buildProgressFingerprint(failure),
              hadProgress: false,
              externalWrites: externalWriteLedger.snapshot(),
              supportsNativeCompaction: false,
              threadDisposition: "broken",
            });
            if (decision.decision === "stop") break;
            yield* Effect.sleep(decision.delayMs);
            if (
              (input.shouldStartProviderTurn && !(yield* input.shouldStartProviderTurn())) ||
              (yield* unknownSideEffects) ||
              (yield* Ref.get(rootTerminalSeen))
            )
              break;
            result = yield* Effect.result(startTurn);
          }
          if (result._tag === "Failure") return yield* result.failure;
        });
        yield* Effect.andThen(shouldStart, startWithRetry).pipe(
          // Wait for acceptance so abandoned startup cannot leave a refresher
          // on the already-detached ingestion fiber.
          Effect.tap(() =>
            startSkippedByRecovery
              ? Effect.void
              : Fiber.await(providerEventFiber).pipe(
                  Effect.raceFirst(touchMcpCredential.pipe(Effect.delay("1 hour"), Effect.forever)),
                  Effect.forkDetach,
                ),
          ),
          Effect.catchCause((cause) =>
            Effect.logError("orchestration V2 provider turn start failed", {
              runId: input.run.id,
              cause,
            }).pipe(
              Effect.andThen(launches.finish(input.attempt.id, false)),
              Effect.andThen(Fiber.interrupt(providerEventFiber)),
              Effect.andThen(
                Effect.gen(function* () {
                  const failure = extractFailureFromCause(cause);
                  input.finishModelProbe?.(false, DateTime.toEpochMillis(yield* DateTime.now));
                  if (
                    !input.tryModelFallback ||
                    Exit.isFailure(shouldStart) ||
                    Cause.hasInterruptsOnly(cause) ||
                    input.outcomeUnknown?.(Cause.squash(cause)) ||
                    (yield* Ref.get(rootRunFinalized))
                  )
                    return { switched: false, failure };
                  return yield* input.tryModelFallback({
                    failure,
                    phase: "running",
                    unsafe: yield* unknownSideEffects,
                    hadProgress: rootTurnHadSideEffects || hasSubstantiveAssistantOutput(failure),
                  });
                }),
              ),
              Effect.flatMap((result) =>
                Effect.gen(function* () {
                  if (result.switched) return;
                  const shortThrottle =
                    result.failure.class === "usage_limit" &&
                    classifyProviderFailure({
                      driver: input.session.driver,
                      failure: result.failure,
                      threadDisposition: "broken",
                      hadProgress: false,
                      isScheduledRun: input.message.scheduledTaskId !== undefined,
                      nowMs: DateTime.toEpochMillis(yield* DateTime.now),
                    }).reason === "short_window_rate_limit";
                  const providerThread = yield* Ref.get(latestProviderThread);
                  const currentAttempt = yield* Ref.get(latestAttempt);
                  const latestItemOrdinal = yield* Ref.get(latestTurnItemOrdinal);
                  yield* writeFinalRunEvents({
                    run: input.run,
                    rootNode: input.rootNode,
                    checkpointScope: input.checkpointScope,
                    providerThread,
                    attempt: { ...currentAttempt, providerThreadId: providerThread.id },
                    writeIfRunCurrent: {
                      activeAttemptId: input.attempt.id,
                      expectedStatus: "running",
                    },
                    openRunOwnedSubagents: yield* Ref.get(openRunOwnedSubagents),
                    terminal: makeFailedTerminalEvent(
                      shortThrottle
                        ? { ...result.failure, class: "provider_error", resetAt: null }
                        : result.failure.class === "usage_limit" && result.failure.resetAt
                          ? result.failure
                          : makeProviderFailure({
                              cause: Cause.squash(cause),
                              class: Exit.isFailure(shouldStart) ? "unknown" : "provider_error",
                            }),
                      latestItemOrdinal + 1,
                    ),
                    failureItemPersisted: false,
                    refreshAfterTurn,
                  });
                }),
              ),
              Effect.mapError(
                (writeCause) =>
                  new RunExecutionStartError({
                    commandId: input.commandId,
                    runId: input.run.id,
                    cause: { start: cause, write: writeCause },
                  }),
              ),
            ),
          ),
        );
      }),
    } satisfies RunExecutionServiceV2Shape);
  }),
);
