import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { automationsFromToolItem } from "@t3tools/shared/toolOutput";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { projectTurnItemForWire } from "./WireProjection.ts";
import { encodeThreadHistoryCursor } from "./threadHistoryPaging.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";

const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  ),
  SqlitePersistence.layerMemory,
);

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-6.3-astra",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const providerInstanceId = modelSelection.instanceId;

const AUTOMATION_ID = "Automation_7497aa75ebe481918c0504650c7c60a8";
const OTHER_THREAD_AUTOMATION_ID = "Automation_99999999999999999999999999999999";

const GENUI_MARKER = `\uE200genui\uE202{"display_automation":{"automation_id":"${AUTOMATION_ID}"}}\uE201`;
const OTHER_MARKER = `\uE200genui\uE202{"display_automation":{"automation_id":"${OTHER_THREAD_AUTOMATION_ID}"}}\uE201`;

function turnItemEvent(input: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly nodeId: NodeId;
  readonly occurredAt: DateTime.Utc;
  readonly payload: Extract<
    OrchestrationV2DomainEvent,
    { readonly type: "turn-item.updated" }
  >["payload"];
}): Extract<OrchestrationV2DomainEvent, { readonly type: "turn-item.updated" }> {
  return {
    id: EventId.make(input.id),
    type: "turn-item.updated",
    threadId: input.threadId,
    runId: input.runId,
    nodeId: input.nodeId,
    driver,
    providerInstanceId,
    occurredAt: input.occurredAt,
    payload: input.payload,
  };
}

it.layer(layerTest)("ProjectionStore assistant automation metadata hydration", (it) => {
  it.effect(
    "hydrates folded historical messages, enforces message ordinal and fork boundaries, and blocks cross-thread or prompt leakage",
    () =>
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const t0 = DateTime.makeUnsafe("2026-12-30T12:40:00.000Z");
        const t1 = DateTime.makeUnsafe("2026-12-30T12:41:26.000Z");
        const t2 = DateTime.makeUnsafe("2026-12-30T12:41:37.000Z");
        const t3 = DateTime.makeUnsafe("2026-12-30T12:42:00.000Z");
        const t4 = DateTime.makeUnsafe("2026-12-30T12:43:00.000Z");

        const projectId = ProjectId.make("project-automations");
        const threadA = ThreadId.make("thread-a");
        const threadB = ThreadId.make("thread-b");
        const forkedChild = ThreadId.make("thread-a-fork");
        const runA1 = RunId.make("run-a-1");
        const runA2 = RunId.make("run-a-2");
        const runA3 = RunId.make("run-a-3");
        const runB1 = RunId.make("run-b-1");
        const rootNodeA1 = NodeId.make("node-a-1");
        const rootNodeA2 = NodeId.make("node-a-2");
        const rootNodeA3 = NodeId.make("node-a-3");
        const rootNodeB1 = NodeId.make("node-b-1");

        const events: OrchestrationV2DomainEvent[] = [
          threadCreatedEvent(
            "evt-1",
            makeThread(threadA, t0, {
              projectId,
              title: "小米粥",
            }),
            t0,
          ),
          runEvent(
            "evt-2",
            "run.created",
            makeRun(threadA, runA1, t0, {
              ordinal: 1,
              status: "completed",
              rootNodeId: rootNodeA1,
              modelSelection,
              completedAt: t2,
            }),
            t2,
          ),
          turnItemEvent({
            id: "evt-3",
            threadId: threadA,
            runId: runA1,
            nodeId: rootNodeA1,
            occurredAt: t0,
            payload: {
              id: TurnItemId.make("item-a-user-1"),
              threadId: threadA,
              runId: runA1,
              nodeId: rootNodeA1,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1000001,
              status: "completed",
              title: null,
              startedAt: t0,
              completedAt: t0,
              updatedAt: t0,
              type: "user_message",
              createdBy: "user",
              creationSource: "web",
              inputIntent: "turn_start",
              messageId: MessageId.make("msg-a-user-1"),
              text: "明早八点帮我核验",
              attachments: [],
            },
          }),
          // Early commentary assistant message BEFORE the tool call in runA1 must NOT read the later tool receipt.
          turnItemEvent({
            id: "evt-3b",
            threadId: threadA,
            runId: runA1,
            nodeId: rootNodeA1,
            occurredAt: t0,
            payload: {
              id: TurnItemId.make("item-a-assistant-early"),
              threadId: threadA,
              runId: runA1,
              nodeId: rootNodeA1,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1000002,
              status: "completed",
              title: null,
              startedAt: t0,
              completedAt: t0,
              updatedAt: t0,
              type: "assistant_message",
              phase: "commentary",
              messageId: MessageId.make("msg-a-assistant-early"),
              text: `准备创建 ${GENUI_MARKER}`,
              streaming: false,
            },
          }),
          turnItemEvent({
            id: "evt-4",
            threadId: threadA,
            runId: runA1,
            nodeId: rootNodeA1,
            occurredAt: t1,
            payload: {
              id: TurnItemId.make("item-a-tool-create"),
              threadId: threadA,
              runId: runA1,
              nodeId: rootNodeA1,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1000003,
              status: "completed",
              title: "create",
              startedAt: t1,
              completedAt: t1,
              updatedAt: t1,
              type: "dynamic_tool",
              toolName: "codex_apps.automations.create",
              input: { title: "核验 Compose 聊天交付" },
              output: {
                meta: null,
                content: [],
                structuredContent: {
                  success: true,
                  automation_id: AUTOMATION_ID,
                  automation: {
                    id: AUTOMATION_ID,
                    title: "核验 Compose 聊天交付",
                    prompt: "SECRET INTERNAL PROMPT MUST NEVER LEAK",
                    schedule:
                      "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
                    timing_mode: "flexible_schedule",
                    display_schedule: null,
                    is_enabled: true,
                    schedule_status: "active",
                    default_timezone: "Asia/Shanghai",
                    next_run_time: "2026-12-31T08:00:00+08:00",
                    last_run_time: null,
                    updated_at: "2026-12-30T12:41:26.278884+00:00",
                  },
                },
                isError: false,
              },
            },
          }),
          turnItemEvent({
            id: "evt-5",
            threadId: threadA,
            runId: runA1,
            nodeId: rootNodeA1,
            occurredAt: t2,
            payload: {
              id: TurnItemId.make("item-a-assistant-1"),
              threadId: threadA,
              runId: runA1,
              nodeId: rootNodeA1,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1000004,
              status: "completed",
              title: null,
              startedAt: t2,
              completedAt: t2,
              updatedAt: t2,
              type: "assistant_message",
              phase: "final_answer",
              messageId: MessageId.make("msg-a-assistant-1"),
              text: `明早我会核对交付结果。\n\n${GENUI_MARKER}`,
              streaming: false,
            },
          }),
          // Unrelated threadB with a different automation — must never leak to threadA.
          threadCreatedEvent(
            "evt-6",
            makeThread(threadB, t0, {
              projectId,
              title: "Other Thread",
            }),
            t0,
          ),
          runEvent(
            "evt-7",
            "run.created",
            makeRun(threadB, runB1, t0, {
              ordinal: 1,
              status: "completed",
              rootNodeId: rootNodeB1,
              modelSelection,
              completedAt: t2,
            }),
            t2,
          ),
          turnItemEvent({
            id: "evt-8",
            threadId: threadB,
            runId: runB1,
            nodeId: rootNodeB1,
            occurredAt: t1,
            payload: {
              id: TurnItemId.make("item-b-tool-create"),
              threadId: threadB,
              runId: runB1,
              nodeId: rootNodeB1,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1000001,
              status: "completed",
              title: "create",
              startedAt: t1,
              completedAt: t1,
              updatedAt: t1,
              type: "dynamic_tool",
              toolName: "codex_apps.automations.create",
              input: { title: "Secret Other Thread Task" },
              output: {
                structuredContent: {
                  success: true,
                  automation: {
                    id: OTHER_THREAD_AUTOMATION_ID,
                    title: "Secret Other Thread Task",
                    is_enabled: true,
                    schedule_status: "active",
                  },
                },
              },
            },
          }),
          // Run 2 in threadA references AUTOMATION_ID (no tool call in runA2) and OTHER_THREAD_AUTOMATION_ID.
          runEvent(
            "evt-9",
            "run.created",
            makeRun(threadA, runA2, t3, {
              ordinal: 2,
              status: "completed",
              rootNodeId: rootNodeA2,
              modelSelection,
            }),
            t3,
          ),
          turnItemEvent({
            id: "evt-10",
            threadId: threadA,
            runId: runA2,
            nodeId: rootNodeA2,
            occurredAt: t3,
            payload: {
              id: TurnItemId.make("item-a-assistant-2"),
              threadId: threadA,
              runId: runA2,
              nodeId: rootNodeA2,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2000001,
              status: "completed",
              title: null,
              startedAt: t3,
              completedAt: t3,
              updatedAt: t3,
              type: "assistant_message",
              phase: "final_answer",
              messageId: MessageId.make("msg-a-assistant-2"),
              text: `${GENUI_MARKER}\n\n${OTHER_MARKER}`,
              streaming: false,
            },
          }),
          // Fork child thread at runA2.
          threadCreatedEvent(
            "evt-11",
            makeThread(forkedChild, t3, {
              projectId,
              title: "Forked Child",
              forkedFrom: {
                type: "run",
                threadId: threadA,
                runId: runA2,
              },
            }),
            t3,
          ),
          // Run 3 in threadA AFTER the fork updates the automation title.
          runEvent(
            "evt-12",
            "run.created",
            makeRun(threadA, runA3, t4, {
              ordinal: 3,
              status: "completed",
              rootNodeId: rootNodeA3,
              modelSelection,
            }),
            t4,
          ),
          turnItemEvent({
            id: "evt-13",
            threadId: threadA,
            runId: runA3,
            nodeId: rootNodeA3,
            occurredAt: t4,
            payload: {
              id: TurnItemId.make("item-a-tool-update"),
              threadId: threadA,
              runId: runA3,
              nodeId: rootNodeA3,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 3000001,
              status: "completed",
              title: "update",
              startedAt: t4,
              completedAt: t4,
              updatedAt: t4,
              type: "dynamic_tool",
              toolName: "codex_apps.automations.update",
              input: { jawbone_id: AUTOMATION_ID, title: "分叉后父会话新标题" },
              output: {
                structuredContent: {
                  success: true,
                  automation_id: AUTOMATION_ID,
                  automation: {
                    id: AUTOMATION_ID,
                    title: "分叉后父会话新标题",
                    is_enabled: false,
                    schedule_status: "paused",
                  },
                },
              },
            },
          }),
        ];

        for (const event of events) {
          yield* store.apply(event);
        }

        // Historical page with conversationOnly=true omits dynamic_tool rows yet still hydrates automations.
        const cursor = encodeThreadHistoryCursor({
          snapshotSequence: 14,
          sourceThreadId: threadA,
          sourceItemId: TurnItemId.make("item-a-tail"),
          position: 10,
          ordinal: 4000000,
        });
        const page = yield* store.getThreadHistoryPage(threadA, cursor, undefined, true);
        assert.isFalse(page.items.some((row) => row.item.type === "dynamic_tool"));

        // Commentary emitted BEFORE item-a-tool-create in runA1 must NOT read the future tool receipt.
        const earlyAssistant = page.items.find(
          (row) =>
            row.item.type === "assistant_message" && row.item.id === "item-a-assistant-early",
        );
        assert.isDefined(earlyAssistant);
        if (earlyAssistant.item.type === "assistant_message") {
          assert.isUndefined(earlyAssistant.item.automations);
        }

        const firstAssistant = page.items.find(
          (row) => row.item.type === "assistant_message" && row.item.id === "item-a-assistant-1",
        );
        assert.isDefined(firstAssistant);
        if (firstAssistant.item.type === "assistant_message") {
          assert.equal(
            firstAssistant.item.automations?.[AUTOMATION_ID]?.title,
            "核验 Compose 聊天交付",
          );
          assert.isFalse(JSON.stringify(firstAssistant.item).includes("SECRET INTERNAL PROMPT"));
        }

        // Run 2 message resolves run 1's title (NOT run 3's later title), and NEVER crosses into threadB.
        const secondAssistant = page.items.find(
          (row) => row.item.type === "assistant_message" && row.item.id === "item-a-assistant-2",
        );
        assert.isDefined(secondAssistant);
        if (secondAssistant.item.type === "assistant_message") {
          assert.equal(
            secondAssistant.item.automations?.[AUTOMATION_ID]?.title,
            "核验 Compose 聊天交付",
          );
          assert.isUndefined(secondAssistant.item.automations?.[OTHER_THREAD_AUTOMATION_ID]);
        }

        // Forked child thread inherited run 2 message must NOT see post-fork run 3 title from source thread.
        const forkedProjection = yield* store.getThreadProjection(forkedChild);
        const inheritedRun2 = forkedProjection.visibleTurnItems.find(
          (row) => row.item.type === "assistant_message" && row.item.id === "item-a-assistant-2",
        );
        assert.isDefined(inheritedRun2);
        if (inheritedRun2.item.type === "assistant_message") {
          assert.equal(
            inheritedRun2.item.automations?.[AUTOMATION_ID]?.title,
            "核验 Compose 聊天交付",
          );
        }

        // End-to-end WireProjection: double-serialized valid nested structuredContent receipt
        // survives projectTurnItemForWire compaction and yields trusted automations downstream.
        const doubleSerializedOutput = JSON.stringify({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                structuredContent: {
                  success: true,
                  automation_id: AUTOMATION_ID,
                  automation: {
                    id: AUTOMATION_ID,
                    title: "核验 Compose 聊天交付",
                    schedule:
                      "BEGIN:VEVENT\nDTSTART;TZID=Asia/Shanghai:20261231T080000\nEND:VEVENT",
                    is_enabled: true,
                    schedule_status: "active",
                    default_timezone: "Asia/Shanghai",
                    next_run_time: "2026-12-31T08:00:00+08:00",
                    prompt: "SECRET INTERNAL PROMPT",
                  },
                },
              }),
            },
          ],
        });
        const projectedTool = projectTurnItemForWire(
          {
            id: TurnItemId.make("item-wire-double-serialized"),
            threadId: threadA,
            runId: runA1,
            nodeId: NodeId.make("node-a-1"),
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 99,
            status: "completed",
            title: "peek",
            startedAt: t0,
            completedAt: t0,
            updatedAt: t0,
            type: "dynamic_tool",
            toolName: "codex_apps.automations.peek",
            input: {},
            output: doubleSerializedOutput,
          },
          { compactItemBodies: true },
        );
        assert.equal(projectedTool.type, "dynamic_tool");
        if (projectedTool.type === "dynamic_tool") {
          const downstream = automationsFromToolItem(projectedTool);
          assert.equal(downstream.length, 1);
          assert.equal(downstream[0]?.title, "核验 Compose 聊天交付");
          assert.isFalse(JSON.stringify(projectedTool).includes("SECRET INTERNAL PROMPT"));
        }
      }),
  );
});
