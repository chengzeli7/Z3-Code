import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import type * as ProviderAdapter from "./ProviderAdapter.ts";
import { estimateProviderEventBytes, makeProviderEventQueue } from "./ProviderEventQueue.ts";

const driver = ProviderDriverKind.make("codex");
const threadId = ThreadId.make("thread:queue-budget");
const providerThreadId = ProviderThreadId.make("pthread:queue-budget");
const providerTurnId = ProviderTurnId.make("pturn:queue-budget");
const now = DateTime.makeUnsafe("2026-12-12T00:00:00.000Z");

const messageEvent = (id: string, text: string): ProviderAdapter.ProviderAdapterEvent => ({
  type: "message.updated",
  driver,
  message: {
    id: MessageId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    createdBy: "agent",
    creationSource: "provider",
    role: "assistant",
    text,
    attachments: [],
    streaming: true,
    createdAt: now,
    updatedAt: now,
  },
});

const deltaEvent = (itemId: string, chunk: string): ProviderAdapter.ProviderAdapterEvent => ({
  type: "command_output.delta",
  driver,
  threadId,
  itemId: TurnItemId.make(itemId),
  chunk,
});

const approvalEvent = (id: string): ProviderAdapter.ProviderAdapterEvent => ({
  type: "runtime_request.updated",
  driver,
  threadId,
  runtimeRequest: {
    id: RuntimeRequestId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId,
    providerTurnId,
    kind: "approval",
    status: "pending",
    title: "Run command",
    detail: "npm test",
    options: [],
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
  } as never,
});

const terminalEvent = (): ProviderAdapter.ProviderAdapterEvent => ({
  type: "turn.terminal",
  driver,
  providerThreadId,
  providerTurnId,
  runOrdinal: 1,
  status: "completed",
  failure: null,
  threadDisposition: "reusable",
});

function reduceProjectedState(events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>) {
  const messages = new Map<string, string>();
  const firstSeenMessages: string[] = [];
  const deltas = new Map<string, string>();
  const approvals: string[] = [];
  let terminal: string | null = null;

  for (const event of events) {
    if (event.type === "message.updated") {
      if (!messages.has(event.message.id)) firstSeenMessages.push(event.message.id);
      messages.set(event.message.id, event.message.text);
    } else if (event.type === "command_output.delta") {
      deltas.set(event.itemId, (deltas.get(event.itemId) ?? "") + event.chunk);
    } else if (event.type === "runtime_request.updated") {
      approvals.push(event.runtimeRequest.id);
    } else if (event.type === "turn.terminal") {
      terminal = event.status;
    }
  }

  return {
    messages: Object.fromEntries(messages),
    firstSeenMessages,
    deltas: Object.fromEntries(deltas),
    approvals,
    terminal,
  };
}

describe("ProviderEventQueue", () => {
  it.effect(
    "budgets oversized snapshots and deltas without serializing individual characters",
    () =>
      Effect.gen(function* () {
        const queue = yield* makeProviderEventQueue({ maxRegularBytes: 2_048 });
        const text = "x".repeat(4_096);
        const stringify = yield* Effect.acquireRelease(
          Effect.sync(() => vi.spyOn(JSON, "stringify")),
          (spy) => Effect.sync(() => spy.mockRestore()),
        );
        assert.isTrue(yield* queue.offer(messageEvent("large", text)));
        const snapshot = yield* queue.take;
        assert.equal(snapshot.type, "message.updated");
        assert.isAtMost(estimateProviderEventBytes(snapshot), 2_048);
        const producer = yield* queue.offer(deltaEvent("large", text)).pipe(
          Effect.tap(() => queue.end),
          Effect.forkChild,
        );
        const parts = yield* Stream.runCollect(queue.stream);
        assert.isTrue(yield* Fiber.join(producer));
        assert.equal(
          parts.map((part) => (part.type === "command_output.delta" ? part.chunk : "")).join(""),
          text,
        );
        assert.equal(stringify.mock.calls.filter(([value]) => value === "x").length, 0);
      }),
  );

  it.effect("cuts at exact JSON byte boundaries including escapes and unpaired surrogates", () =>
    Effect.gen(function* () {
      const unit = 'a"\\\b\f\n\r\t\u0000\u001f\u007f\u0080\u07ff\u0800中🚀\ud800!\udfff';
      const prefix = unit.repeat(4);
      const marker = "\n… [truncated to fit event queue budget]";
      const maxRegularBytes =
        estimateProviderEventBytes(messageEvent("mixed", prefix + marker)) + 64;
      const queue = yield* makeProviderEventQueue({ maxRegularBytes });
      for (const extra of [0, 1, 2, 3, 4]) {
        const input = messageEvent("mixed", prefix + "🚀" + unit.repeat(8));
        const target = yield* makeProviderEventQueue({ maxRegularBytes: maxRegularBytes + extra });
        assert.isTrue(yield* target.offer(input));
        const output = yield* target.take;
        assert.deepEqual(
          output,
          messageEvent("mixed", prefix + (extra === 4 ? "🚀" : "") + marker),
        );
      }
      const delta = deltaEvent("mixed", prefix.repeat(4));
      const producer = yield* queue.offer(delta).pipe(
        Effect.tap(() => queue.end),
        Effect.forkChild,
      );
      const parts = yield* Stream.runCollect(queue.stream);
      assert.isTrue(yield* Fiber.join(producer));
      for (const part of parts) assert.isAtMost(estimateProviderEventBytes(part), maxRegularBytes);
      assert.equal(
        parts.map((part) => (part.type === "command_output.delta" ? part.chunk : "")).join(""),
        prefix.repeat(4),
      );
    }),
  );

  it.effect(
    "coalesces snapshots by entity and appends deltas in order while preserving causal boundaries",
    () =>
      Effect.gen(function* () {
        const queue = yield* makeProviderEventQueue();
        const rawEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
          messageEvent("m1", "a"),
          messageEvent("m1", "ab"),
          messageEvent("m1", "abc"),
          deltaEvent("cmd-1", "line1\n"),
          deltaEvent("cmd-1", "line2\n"),
          deltaEvent("cmd-1", "line3\n"),
          messageEvent("m2", "second-1"),
          messageEvent("m2", "second-2"),
          approvalEvent("req-1"),
          messageEvent("m1", "after-approval-1"),
          messageEvent("m1", "after-approval-2"),
          terminalEvent(),
        ];

        for (const ev of rawEvents) {
          assert.isTrue(yield* queue.offer(ev));
        }
        yield* queue.end;

        const beforeDrain = yield* queue.usage;
        assert.isAbove(beforeDrain.coalescedSnapshots, 0);
        assert.equal(beforeDrain.coalescedDeltas, 2);

        const drained = yield* Stream.runCollect(queue.stream);
        assert.deepEqual(reduceProjectedState(drained), reduceProjectedState(rawEvents));
        // Control barrier preserved: m1("abc") -> cmd-1 -> m2("second-2") -> req-1 -> m1("after-approval-2") -> terminal
        assert.deepEqual(
          drained.map((ev) => ev.type),
          [
            "message.updated",
            "command_output.delta",
            "message.updated",
            "runtime_request.updated",
            "message.updated",
            "turn.terminal",
          ],
        );
      }),
  );

  it.effect(
    "bounds regular items/bytes with backpressure while keeping reserved capacity for approvals and terminals",
    () =>
      Effect.gen(function* () {
        const queue = yield* makeProviderEventQueue({
          maxRegularItems: 2,
          maxRegularBytes: 2_000,
          maxControlItems: 4,
          maxControlBytes: 4_000,
        });

        // Fill the regular lane to capacity with distinct entities.
        assert.isTrue(yield* queue.offer(messageEvent("m1", "first")));
        assert.isTrue(yield* queue.offer(messageEvent("m2", "second")));

        // Third distinct entity must suspend on regular backpressure.
        const blockedOffered = yield* Deferred.make<void>();
        const blockedFiber = yield* queue
          .offer(messageEvent("m3", "third"))
          .pipe(Effect.andThen(Deferred.succeed(blockedOffered, undefined)), Effect.forkChild);

        yield* Effect.yieldNow;
        assert.isFalse(yield* Deferred.isDone(blockedOffered));

        // Even while regular capacity is saturated, approval and terminal events enter immediately
        // via their independent reserved control capacity.
        assert.isTrue(yield* queue.offer(approvalEvent("req-urgent")));
        assert.isTrue(yield* queue.offer(terminalEvent()));

        const usageAtPeak = yield* queue.usage;
        assert.isAtMost(usageAtPeak.regularItems, 2);
        assert.equal(usageAtPeak.controlItems, 2);

        // Drain the first two regular entries -> unblocks m3, and take MUST deliver m3 BEFORE
        // the approval and terminal events that arrived after m3 was offered.
        const first = yield* queue.take;
        assert.equal(first.type, "message.updated");
        const second = yield* queue.take;
        assert.equal(second.type, "message.updated");
        const third = yield* queue.take;
        yield* Deferred.await(blockedOffered);
        yield* Fiber.join(blockedFiber);
        yield* queue.end;

        const rest = yield* Stream.runCollect(queue.stream);
        const all = [first, second, third, ...rest];
        assert.deepEqual(
          all.map((ev) =>
            ev.type === "message.updated"
              ? `msg:${ev.message.id}`
              : ev.type === "runtime_request.updated"
                ? `approval:${ev.runtimeRequest.id}`
                : ev.type,
          ),
          ["msg:m1", "msg:m2", "msg:m3", "approval:req-urgent", "turn.terminal"],
        );
      }),
  );

  it.effect(
    "preserves ProviderCommitBatch snapshot coalescing order for alternating entities",
    () =>
      Effect.gen(function* () {
        const runSequence = (keys: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const queue = yield* makeProviderEventQueue();
            for (const [index, key] of keys.entries()) {
              assert.isTrue(yield* queue.offer(messageEvent(key, `${key}:${index}`)));
            }
            yield* queue.end;
            const drained = yield* Stream.runCollect(queue.stream);
            return drained.map((ev) => (ev.type === "message.updated" ? ev.message.text : ev.type));
          });

        assert.deepEqual(yield* runSequence(["a", "b", "a", "b", "a", "b"]), ["a:0", "a:4", "b:5"]);
        assert.deepEqual(yield* runSequence(["a", "b", "a", "b", "c", "a", "b"]), [
          "a:0",
          "a:2",
          "b:3",
          "c:4",
          "a:5",
          "b:6",
        ]);
      }),
  );

  it.effect(
    "chunks oversized command_output.delta within maxRegularBytes without losing UTF-8 characters",
    () =>
      Effect.gen(function* () {
        const maxRegularBytes = 320;
        const queue = yield* makeProviderEventQueue({
          maxRegularItems: 4,
          maxRegularBytes,
        });
        const largeChunk = "输出🚀line\n".repeat(120);
        const producer = yield* queue.offer(deltaEvent("cmd-huge", largeChunk)).pipe(
          Effect.tap(() => queue.end),
          Effect.forkChild,
        );

        const drained = yield* Stream.runCollect(queue.stream);
        assert.isTrue(yield* Fiber.join(producer));
        assert.isAbove(drained.length, 1);
        const reassembled = drained
          .map((ev) => (ev.type === "command_output.delta" ? ev.chunk : ""))
          .join("");
        assert.equal(reassembled, largeChunk);
        const finalUsage = yield* queue.usage;
        assert.isAtMost(finalUsage.peakRegularBytes, maxRegularBytes);
      }),
  );

  it.effect(
    "keeps all chunks of an oversized delta strictly ahead of a concurrent turn.terminal",
    () =>
      Effect.gen(function* () {
        const maxRegularBytes = 280;
        const queue = yield* makeProviderEventQueue({
          maxRegularItems: 2,
          maxRegularBytes,
          maxControlItems: 4,
          maxControlBytes: 4_096,
        });
        const largeChunk = "chunk-data-".repeat(40);
        const producer = yield* queue
          .offer(deltaEvent("cmd-order", largeChunk))
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        // Offer terminal while trailing delta chunks are waiting on regular backpressure.
        assert.isTrue(yield* queue.offer(terminalEvent()));

        const received: Array<ProviderAdapter.ProviderAdapterEvent> = [];
        while (true) {
          const ev = yield* queue.take;
          received.push(ev);
          if (ev.type === "turn.terminal") {
            break;
          }
        }
        assert.isTrue(yield* Fiber.join(producer));
        yield* queue.end;
        // Every delta chunk must arrive strictly BEFORE turn.terminal.
        assert.equal(received.at(-1)?.type, "turn.terminal");
        const deltaText = received
          .slice(0, -1)
          .map((ev) => (ev.type === "command_output.delta" ? ev.chunk : ""))
          .join("");
        assert.equal(deltaText, largeChunk);
      }),
  );

  it.effect(
    "does not pollute snapshot first-seen ordering when a blocked offer is interrupted",
    () =>
      Effect.gen(function* () {
        const queue = yield* makeProviderEventQueue({
          maxRegularItems: 3,
          maxRegularBytes: 8_192,
        });
        assert.isTrue(yield* queue.offer(messageEvent("a", "a:0")));
        assert.isTrue(yield* queue.offer(messageEvent("x", "x:1")));
        assert.isTrue(yield* queue.offer(messageEvent("y", "y:1")));

        // Blocked offer for "b" gets interrupted before ever entering the queue.
        const cancelledB = yield* queue
          .offer(messageEvent("b", "b:cancelled"))
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(cancelledB);

        // Drain the 3 filler items, then offer A2, B3, A4: B3 is the true first appearance of "b",
        // so A2 MUST NOT be dropped ahead of B3.
        assert.equal((yield* queue.take).type, "message.updated");
        assert.equal((yield* queue.take).type, "message.updated");
        assert.equal((yield* queue.take).type, "message.updated");
        assert.isTrue(yield* queue.offer(messageEvent("a", "a:2")));
        assert.isTrue(yield* queue.offer(messageEvent("b", "b:3")));
        assert.isTrue(yield* queue.offer(messageEvent("a", "a:4")));
        yield* queue.end;

        const drained = yield* Stream.runCollect(queue.stream);
        assert.deepEqual(
          drained.map((ev) => (ev.type === "message.updated" ? ev.message.text : ev.type)),
          ["a:2", "b:3", "a:4"],
        );
      }),
  );

  it.effect(
    "drains buffered events before surfacing stream failure and wakes blocked producers",
    () =>
      Effect.gen(function* () {
        const queue = yield* makeProviderEventQueue<string>({
          maxRegularItems: 1,
          maxRegularBytes: 1_000,
        });
        assert.isTrue(yield* queue.offer(messageEvent("m1", "kept")));
        const producerFiber = yield* queue
          .offer(messageEvent("m2", "blocked"))
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;

        yield* queue.fail("upstream-crash");
        assert.isFalse(yield* Fiber.join(producerFiber));

        const first = yield* queue.take;
        assert.equal(first.type, "message.updated");
        const secondExit = yield* queue.take.pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(secondExit));
      }),
  );
});
