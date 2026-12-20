import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import {
  estimateSerializedBytes,
  makeLiveStreamBudget,
  replayAndBufferProjectedLiveEvents,
  type RetainedLiveItem,
} from "./LiveStreamBudget.ts";

describe("LiveStreamBudget", () => {
  it.effect("closes the source without releasing a batch still waiting for an ACK", () =>
    Effect.gen(function* () {
      const budget = yield* makeLiveStreamBudget({ maxItems: 3 });
      const queue = yield* Queue.unbounded<RetainedLiveItem<{ text: string }>>();
      const sourceClosed = yield* Deferred.make<void>();
      const first = yield* budget.retain({ text: "first" });
      const second = yield* budget.retain({ text: "second" });
      const third = yield* budget.retain({ text: "third" });
      yield* Queue.offerAll(queue, [first, second, third]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const pull = yield* Stream.toPull(
            budget.deliver(
              Stream.fromQueue(queue).pipe(
                Stream.rechunk(1),
                Stream.ensuring(Deferred.succeed(sourceClosed, undefined)),
              ),
            ),
          );
          expect(yield* pull).toEqual([{ text: "first" }]);
          expect(yield* Queue.size(queue)).toBe(0);
          expect((yield* budget.usage).retainedItems).toBe(3);
          const overflow = yield* budget.retain({ text: "fourth" }).pipe(Effect.result);
          expect(overflow._tag).toBe("Failure");
          yield* Deferred.await(sourceClosed);
          yield* budget.closed;
          expect((yield* budget.usage).retainedItems).toBe(1);
        }),
      );
      expect(yield* budget.usage).toEqual({ retainedItems: 0, retainedSerializedBytes: 0 });
    }),
  );
});

type Event = { readonly sequence: number; readonly text: string; readonly threadId?: string };

describe("estimateSerializedBytes", () => {
  it("matches JSON for escaped, ill-formed, toJSON, and deeply nested values", () => {
    let nested: object = { leaf: "\u001b[31m" };
    for (let depth = 0; depth < 40; depth++) nested = { child: nested };
    const values = [
      { output: "line\n".repeat(1_000) + '\u001b[0m"quoted"\\', "key\n": "é漢😀" },
      { at: { toJSON: () => ({ text: "\t".repeat(100) }) }, list: [1, -2.5, null, undefined] },
      nested,
      { text: "a".repeat(10) + "\ud83d", tail: "\ude00" },
    ];
    for (const value of values) {
      expect(estimateSerializedBytes(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
    }
  });
});

describe("replayAndBufferProjectedLiveEvents", () => {
  it.effect.each(["items", "bytes"] as const)(
    "replays the undelivered tail after a %s overflow without losing or duplicating events",
    (limit) =>
      Effect.gen(function* () {
        const pubsub = yield* PubSub.unbounded<Event>();
        const subscribed = yield* Deferred.make<PubSub.Subscription<Event>>();
        const events = [
          { sequence: 1, text: "one" },
          { sequence: 2, text: "two" },
          { sequence: 3, text: "three" },
        ];
        const limits = limit === "items" ? { maxItems: 1 } : { maxSerializedBytes: 40 };
        const pull = yield* Stream.toPull(
          replayAndBufferProjectedLiveEvents(
            {
              project: (event: Event) => event,
              subscribe: PubSub.subscribe(pubsub).pipe(
                Effect.tap((subscription) => Deferred.succeed(subscribed, subscription)),
              ),
              latestSequence: Effect.succeed(1),
              replay: () => Stream.succeed(events[0]!),
            },
            limits,
          ),
        );
        const received = [...(yield* pull)];
        // Hold the ACK while more durable events arrive.
        yield* PubSub.publishAll(pubsub, events.slice(1));
        yield* (yield* Deferred.await(subscribed)).shutdownHook.await;
        const overflow = yield* pull.pipe(Effect.result);
        expect(overflow._tag).toBe("Failure");
        if (overflow._tag === "Failure")
          expect(overflow.failure._tag).toBe("LiveStreamBufferError");

        const afterSequence = received.at(-1)!.sequence;
        const resumed = yield* replayAndBufferProjectedLiveEvents(
          {
            project: (event: Event) => event,
            subscribe: PubSub.subscribe(pubsub),
            afterSequence,
            latestSequence: Effect.succeed(3),
            replay: (throughSequence) =>
              Stream.fromIterable(
                events.filter(
                  (event) => event.sequence > afterSequence && event.sequence <= throughSequence,
                ),
              ),
          },
          limits,
        ).pipe(Stream.take(2), Stream.runCollect);
        expect([...received, ...resumed]).toEqual(events);
        expect(yield* PubSub.size(pubsub)).toBe(0);
      }),
  );

  it.effect("lets a fast reader replay a database page larger than both buffer limits", () =>
    Effect.gen(function* () {
      const pubsub = yield* PubSub.unbounded<Event>();
      const events = Array.from({ length: 20 }, (_, index) => ({
        sequence: index + 1,
        text: "historical event",
      }));
      const replayed = yield* replayAndBufferProjectedLiveEvents(
        {
          project: (event: Event) => event,
          subscribe: PubSub.subscribe(pubsub),
          latestSequence: Effect.succeed(20),
          replay: () => Stream.fromIterable(events),
        },
        { maxItems: 2, maxSerializedBytes: 100 },
      ).pipe(Stream.take(20), Stream.runCollect);
      expect(replayed).toEqual(events);
      expect(yield* PubSub.size(pubsub)).toBe(0);
    }),
  );

  it.effect(
    "filters unrelated events before buffering and deduplicates the replay/live overlap",
    () =>
      Effect.gen(function* () {
        const pubsub = yield* PubSub.unbounded<Event>();
        const highWaterStarted = yield* Deferred.make<void>();
        const highWater = yield* Deferred.make<number>();
        const first = { sequence: 1, text: "first", threadId: "selected" };
        const unrelatedReplay = { sequence: 0, text: "unrelated replay", threadId: "other" };
        const overlap = { sequence: 2, text: "overlap", threadId: "selected" };
        const last = { sequence: 10, text: "last", threadId: "selected" };
        const reader = yield* replayAndBufferProjectedLiveEvents(
          {
            project: (event: Event) => event,
            subscribe: PubSub.subscribe(pubsub),
            latestSequence: Deferred.succeed(highWaterStarted, undefined).pipe(
              Effect.andThen(Deferred.await(highWater)),
            ),
            replay: () => Stream.make(unrelatedReplay, first, overlap),
            filter: (event) => event.threadId === "selected",
          },
          { maxItems: 4 },
        ).pipe(Stream.take(3), Stream.runCollect, Effect.forkScoped);
        yield* Deferred.await(highWaterStarted);
        yield* PubSub.publishAll(pubsub, [
          overlap,
          ...Array.from({ length: 6 }, (_, index) => ({
            sequence: index + 3,
            text: "unrelated",
            threadId: "other",
          })),
          last,
        ]);
        yield* Deferred.succeed(highWater, 2);
        expect(yield* Fiber.join(reader)).toEqual([first, overlap, last]);
        expect(yield* PubSub.size(pubsub)).toBe(0);
      }),
  );

  it.effect(
    "releases budget on disconnect after burst overflow and catches up to steady state on reconnect",
    () =>
      Effect.gen(function* () {
        const pubsub = yield* PubSub.unbounded<Event>();
        const stored: Array<Event> = [{ sequence: 1, text: "seed-1" }];
        const subscribed = yield* Deferred.make<PubSub.Subscription<Event>>();

        const pull = yield* Stream.toPull(
          replayAndBufferProjectedLiveEvents(
            {
              project: (event: Event) => event,
              subscribe: PubSub.subscribe(pubsub).pipe(
                Effect.tap((sub) => Deferred.succeed(subscribed, sub)),
              ),
              latestSequence: Effect.sync(() => stored.at(-1)!.sequence),
              replay: (highWater) =>
                Stream.fromIterable(stored.filter((event) => event.sequence <= highWater)),
              afterSequence: 0,
            },
            { maxItems: 2, maxSerializedBytes: 128 },
          ),
        );

        const initial = [...(yield* pull)];
        expect(initial.map((event) => event.sequence)).toEqual([1]);

        // Sustained burst while consumer is stalled triggers LiveStreamBufferError and disconnects.
        const burst = Array.from({ length: 10 }, (_, idx) => ({
          sequence: idx + 2,
          text: `burst-${idx + 2}`,
        }));
        stored.push(...burst);
        yield* PubSub.publishAll(pubsub, burst);
        yield* (yield* Deferred.await(subscribed)).shutdownHook.await;

        const failed = yield* pull.pipe(Effect.result);
        expect(failed._tag).toBe("Failure");
        if (failed._tag === "Failure") {
          expect(failed.failure._tag).toBe("LiveStreamBufferError");
        }

        // Reconnect from last acknowledged sequence and verify catch-up + live steady state.
        const resumeAfter = initial.at(-1)!.sequence;
        const reconnectedSub = yield* Deferred.make<PubSub.Subscription<Event>>();
        const steadyReader = yield* replayAndBufferProjectedLiveEvents(
          {
            project: (event: Event) => event,
            subscribe: PubSub.subscribe(pubsub).pipe(
              Effect.tap((sub) => Deferred.succeed(reconnectedSub, sub)),
            ),
            latestSequence: Effect.sync(() => stored.at(-1)!.sequence),
            replay: (highWater) =>
              Stream.fromIterable(
                stored.filter(
                  (event) => event.sequence > resumeAfter && event.sequence <= highWater,
                ),
              ),
            afterSequence: resumeAfter,
          },
          { maxItems: 16, maxSerializedBytes: 4_096 },
        ).pipe(Stream.take(burst.length + 1), Stream.runCollect, Effect.forkScoped);

        yield* Deferred.await(reconnectedSub);
        const liveAfterReconnect = { sequence: 12, text: "steady-12" };
        stored.push(liveAfterReconnect);
        yield* PubSub.publish(pubsub, liveAfterReconnect);

        const recovered = yield* Fiber.join(steadyReader);
        expect(recovered.map((event) => event.sequence)).toEqual([
          ...burst.map((event) => event.sequence),
          12,
        ]);
        expect(yield* PubSub.size(pubsub)).toBe(0);
      }),
  );
});
