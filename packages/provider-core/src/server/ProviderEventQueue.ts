import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import type { ProviderAdapterV2Event } from "./ProviderAdapter.ts";

export interface ProviderEventQueueLimits {
  readonly maxRegularItems?: number | undefined;
  readonly maxRegularBytes?: number | undefined;
  readonly maxControlItems?: number | undefined;
  readonly maxControlBytes?: number | undefined;
}

export const DEFAULT_PROVIDER_EVENT_QUEUE_LIMITS = {
  maxRegularItems: 256,
  maxRegularBytes: 4 * 1024 * 1024,
  maxControlItems: 256,
  maxControlBytes: 2 * 1024 * 1024,
} as const;

export interface ProviderEventQueueUsage {
  readonly regularItems: number;
  readonly regularBytes: number;
  readonly controlItems: number;
  readonly controlBytes: number;
  readonly totalItems: number;
  readonly totalBytes: number;
  readonly coalescedSnapshots: number;
  readonly coalescedDeltas: number;
  readonly peakRegularBytes: number;
  readonly peakTotalBytes: number;
}

export interface ProviderEventQueue<E = never> {
  readonly offer: (event: ProviderAdapterV2Event) => Effect.Effect<boolean>;
  readonly tryOffer: (
    event: ProviderAdapterV2Event,
  ) => Effect.Effect<"accepted" | "full" | "closed">;
  readonly awaitSpace: (event: ProviderAdapterV2Event) => Effect.Effect<void>;
  readonly take: Effect.Effect<ProviderAdapterV2Event, E | Cause.Done>;
  readonly stream: Stream.Stream<ProviderAdapterV2Event, E>;
  readonly fail: (error: E) => Effect.Effect<void>;
  readonly failCause: (cause: Cause.Cause<E>) => Effect.Effect<void>;
  readonly end: Effect.Effect<void>;
  readonly clearAndEnd: Effect.Effect<void>;
  readonly clearAndInterrupt: Effect.Effect<void>;
  readonly usage: Effect.Effect<ProviderEventQueueUsage>;
}

type EventKind = "snapshot" | "delta" | "control";
type EventLane = "regular" | "control";

interface ClassifiedEvent {
  readonly lane: EventLane;
  readonly kind: EventKind;
  readonly key: string | null;
  readonly itemId: string | null;
  readonly bytes: number;
}

interface QueueEntry {
  readonly lane: EventLane;
  readonly kind: EventKind;
  readonly key: string | null;
  readonly itemId: string | null;
  readonly segmentId: number;
  readonly offerSeq: number;
  event: ProviderAdapterV2Event;
  bytes: number;
}

const serializedBytesCache = new WeakMap<object, number>();

export function estimateProviderEventBytes(event: ProviderAdapterV2Event): number {
  const cached = serializedBytesCache.get(event);
  if (cached !== undefined) {
    return cached;
  }
  let bytes: number;
  try {
    const encoded = JSON.stringify(event);
    bytes = encoded === undefined ? 64 : Buffer.byteLength(encoded);
  } catch {
    bytes = 256;
  }
  serializedBytesCache.set(event, bytes);
  return bytes;
}

function jsonStringPayloadBytes(value: string): number {
  const encoded = JSON.stringify(value);
  return Math.max(0, Buffer.byteLength(encoded) - 2);
}

function splitStringByJsonBytes(input: string, maxJsonBytes: number): ReadonlyArray<string> {
  if (input.length === 0) {
    return [""];
  }
  const budget = Math.max(1, maxJsonBytes);
  const chunks: Array<string> = [];
  let current = "";
  let currentBytes = 0;
  for (const char of input) {
    const charBytes = jsonStringPayloadBytes(char);
    if (current.length > 0 && currentBytes + charBytes > budget) {
      chunks.push(current);
      current = char;
      currentBytes = charBytes;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function expandOversizedEvent(
  event: ProviderAdapterV2Event,
  maxRegularBytes: number,
): ReadonlyArray<ProviderAdapterV2Event> {
  if (event.type !== "command_output.delta") {
    return [event];
  }
  if (estimateProviderEventBytes(event) <= maxRegularBytes) {
    return [event];
  }
  const envelopeBytes = estimateProviderEventBytes({ ...event, chunk: "" });
  const maxChunkJsonBytes = Math.max(1, maxRegularBytes - envelopeBytes);
  const parts = splitStringByJsonBytes(event.chunk, maxChunkJsonBytes);
  return parts.map((chunk) => ({ ...event, chunk }));
}

function classifyProviderEvent(event: ProviderAdapterV2Event): ClassifiedEvent {
  const bytes = estimateProviderEventBytes(event);
  switch (event.type) {
    case "message.updated":
      return {
        lane: "regular",
        kind: "snapshot",
        key: `message.updated:${event.message.id}`,
        itemId: null,
        bytes,
      };
    case "node.updated":
      return {
        lane: "regular",
        kind: "snapshot",
        key: `node.updated:${event.node.id}`,
        itemId: null,
        bytes,
      };
    case "plan.updated":
      return {
        lane: "regular",
        kind: "snapshot",
        key: `plan.updated:${event.plan.id}`,
        itemId: null,
        bytes,
      };
    case "prompt_suggestion.updated":
      return {
        lane: "regular",
        kind: "snapshot",
        key: `prompt_suggestion.updated:${event.threadId}:${event.runId}`,
        itemId: null,
        bytes,
      };
    case "turn_item.updated":
      if (event.sessionScoped === true) {
        return {
          lane: "control",
          kind: "control",
          key: null,
          itemId: event.turnItem.id,
          bytes,
        };
      }
      return {
        lane: "regular",
        kind: "snapshot",
        key: `turn_item.updated:${event.turnItem.id}`,
        itemId: event.turnItem.id,
        bytes,
      };
    case "command_output.delta":
      return {
        lane: "regular",
        kind: "delta",
        key: `command_output.delta:${event.threadId}:${event.itemId}`,
        itemId: event.itemId,
        bytes,
      };
    default:
      // Control, approval (runtime_request.updated), terminal, steer, session/thread/turn
      // lifecycle events receive dedicated reserved capacity and establish causal barriers.
      return {
        lane: "control",
        kind: "control",
        key: null,
        itemId: null,
        bytes,
      };
  }
}

function removeWaiter(
  waiters: Array<Deferred.Deferred<void>>,
  target: Deferred.Deferred<void>,
): void {
  const index = waiters.indexOf(target);
  if (index !== -1) {
    waiters.splice(index, 1);
  }
}

function wakeOne(waiters: Array<Deferred.Deferred<void>>): void {
  const next = waiters.shift();
  if (next !== undefined) {
    Deferred.doneUnsafe(next, Exit.void);
  }
}

function wakeAll(waiters: Array<Deferred.Deferred<void>>): void {
  if (waiters.length === 0) {
    return;
  }
  const pending = waiters.splice(0, waiters.length);
  for (const waiter of pending) {
    Deferred.doneUnsafe(waiter, Exit.void);
  }
}

/**
 * Mirrors ProviderCommitBatch's order-preserving coalescing invariant:
 * an earlier snapshot at `index` can be dropped in favor of a newly arriving snapshot at
 * `insertIndex` only if no entity first appeared after `entries[index].offerSeq` in between
 * and no command_output.delta for the same item sits between them.
 */
function canCoalesceSnapshot(
  entries: ReadonlyArray<QueueEntry>,
  index: number,
  insertIndex: number,
  segmentId: number,
  itemId: string | null,
  segmentFirstSeen: ReadonlyMap<string, number> | undefined,
): boolean {
  const candidateSeq = entries[index]!.offerSeq;
  for (let i = index + 1; i < insertIndex; i += 1) {
    const later = entries[i]!;
    if (later.segmentId !== segmentId) {
      return false;
    }
    if (later.kind === "delta" && itemId !== null && later.itemId === itemId) {
      return false;
    }
    if (later.key === null) {
      return false;
    }
    const firstSeenSeq = segmentFirstSeen?.get(later.key) ?? later.offerSeq;
    if (firstSeenSeq > candidateSeq) {
      return false;
    }
  }
  return true;
}

export const makeProviderEventQueue = <E = never>(
  limits?: ProviderEventQueueLimits,
): Effect.Effect<ProviderEventQueue<E>> =>
  Effect.sync(() => {
    const maxRegularItems = Math.max(
      1,
      limits?.maxRegularItems ?? DEFAULT_PROVIDER_EVENT_QUEUE_LIMITS.maxRegularItems,
    );
    const maxRegularBytes = Math.max(
      1,
      limits?.maxRegularBytes ?? DEFAULT_PROVIDER_EVENT_QUEUE_LIMITS.maxRegularBytes,
    );
    const maxControlItems = Math.max(
      1,
      limits?.maxControlItems ?? DEFAULT_PROVIDER_EVENT_QUEUE_LIMITS.maxControlItems,
    );
    const maxControlBytes = Math.max(
      1,
      limits?.maxControlBytes ?? DEFAULT_PROVIDER_EVENT_QUEUE_LIMITS.maxControlBytes,
    );

    const entries: Array<QueueEntry> = [];
    const takeWaiters: Array<Deferred.Deferred<void>> = [];
    const regularWaiters: Array<Deferred.Deferred<void>> = [];
    const controlWaiters: Array<Deferred.Deferred<void>> = [];
    const pendingRegularSeqs = new Set<number>();
    const pendingControlSeqs = new Set<number>();
    const segmentFirstSeenSeq = new Map<number, Map<string, number>>();

    let regularItems = 0;
    let regularBytes = 0;
    let controlItems = 0;
    let controlBytes = 0;
    let coalescedSnapshots = 0;
    let coalescedDeltas = 0;
    let peakRegularBytes = 0;
    let peakTotalBytes = 0;
    let nextOfferSeq = 0;
    let nextSegmentId = 0;
    let ended = false;
    let interrupted = false;
    let terminalFailure: Cause.Cause<E> | undefined = undefined;

    const getMinSet = (set: ReadonlySet<number>): number => {
      let min = Number.POSITIVE_INFINITY;
      for (const seq of set) {
        if (seq < min) {
          min = seq;
        }
      }
      return min;
    };

    const getMinPendingRegularSeq = (): number => getMinSet(pendingRegularSeqs);
    const getMinPendingControlSeq = (): number => getMinSet(pendingControlSeqs);
    const getMinPendingSeq = (): number =>
      Math.min(getMinPendingRegularSeq(), getMinPendingControlSeq());

    const recordFirstSeen = (segmentId: number, key: string | null, offerSeq: number) => {
      if (key === null) {
        return;
      }
      let map = segmentFirstSeenSeq.get(segmentId);
      if (map === undefined) {
        map = new Map<string, number>();
        segmentFirstSeenSeq.set(segmentId, map);
      }
      const existing = map.get(key);
      if (existing === undefined || offerSeq < existing) {
        map.set(key, offerSeq);
      }
    };

    const pruneSegmentsBefore = (thresholdSegmentId: number) => {
      for (const segId of segmentFirstSeenSeq.keys()) {
        if (segId < thresholdSegmentId) {
          segmentFirstSeenSeq.delete(segId);
        }
      }
    };

    const updatePeaks = () => {
      if (regularBytes > peakRegularBytes) {
        peakRegularBytes = regularBytes;
      }
      const total = regularBytes + controlBytes;
      if (total > peakTotalBytes) {
        peakTotalBytes = total;
      }
    };

    const findInsertIndex = (offerSeq: number): number => {
      let idx = entries.length;
      while (idx > 0 && entries[idx - 1]!.offerSeq > offerSeq) {
        idx -= 1;
      }
      return idx;
    };

    const tryOfferWithTicket = (
      event: ProviderAdapterV2Event,
      classified: ClassifiedEvent,
      offerSeq: number,
      segmentId: number,
    ): "accepted" | "closed" | "wait-regular" | "wait-control" => {
      if (ended || interrupted || terminalFailure !== undefined) {
        return "closed";
      }

      if (classified.lane === "regular" && offerSeq > getMinPendingRegularSeq()) {
        // Strict FIFO regular admission prevents a later regular event from occupying capacity
        // needed by an earlier blocked regular offer, guaranteeing deadlock-free causal ordering.
        return "wait-regular";
      }
      if (classified.lane === "control" && offerSeq > getMinPendingControlSeq()) {
        return "wait-control";
      }

      const insertIndex = findInsertIndex(offerSeq);

      if (classified.kind === "snapshot" && classified.key !== null) {
        const firstSeen = segmentFirstSeenSeq.get(segmentId);
        for (let i = insertIndex - 1; i >= 0; i -= 1) {
          const existing = entries[i]!;
          if (existing.segmentId !== segmentId) {
            break;
          }
          if (existing.kind === "snapshot" && existing.key === classified.key) {
            if (
              canCoalesceSnapshot(entries, i, insertIndex, segmentId, classified.itemId, firstSeen)
            ) {
              const nextRegularBytes = regularBytes - existing.bytes + classified.bytes;
              if (nextRegularBytes <= maxRegularBytes) {
                entries.splice(i, 1);
                entries.splice(insertIndex - 1, 0, {
                  lane: "regular",
                  kind: "snapshot",
                  key: classified.key,
                  itemId: classified.itemId,
                  segmentId,
                  offerSeq,
                  event,
                  bytes: classified.bytes,
                });
                regularBytes = nextRegularBytes;
                coalescedSnapshots += 1;
                updatePeaks();
                wakeOne(takeWaiters);
                return "accepted";
              }
              return "wait-regular";
            }
            break;
          }
        }
      } else if (
        classified.kind === "delta" &&
        classified.key !== null &&
        event.type === "command_output.delta"
      ) {
        for (let i = insertIndex - 1; i >= 0; i -= 1) {
          const existing = entries[i]!;
          if (existing.segmentId !== segmentId) {
            break;
          }
          if (
            existing.kind === "snapshot" &&
            existing.itemId !== null &&
            existing.itemId === classified.itemId
          ) {
            break;
          }
          if (
            existing.kind === "delta" &&
            existing.key === classified.key &&
            existing.event.type === "command_output.delta"
          ) {
            const addedBytes = jsonStringPayloadBytes(event.chunk);
            if (regularBytes + addedBytes <= maxRegularBytes) {
              existing.event = {
                ...existing.event,
                chunk: existing.event.chunk + event.chunk,
              };
              existing.bytes += addedBytes;
              regularBytes += addedBytes;
              coalescedDeltas += 1;
              updatePeaks();
              wakeOne(takeWaiters);
              return "accepted";
            }
            return "wait-regular";
          }
        }
      }

      if (classified.lane === "regular") {
        if (
          regularItems < maxRegularItems &&
          (regularItems === 0 || regularBytes + classified.bytes <= maxRegularBytes)
        ) {
          entries.splice(insertIndex, 0, {
            lane: "regular",
            kind: classified.kind,
            key: classified.key,
            itemId: classified.itemId,
            segmentId,
            offerSeq,
            event,
            bytes: classified.bytes,
          });
          regularItems += 1;
          regularBytes += classified.bytes;
          recordFirstSeen(segmentId, classified.key, offerSeq);
          updatePeaks();
          wakeOne(takeWaiters);
          return "accepted";
        }
        return "wait-regular";
      }

      // Control / critical lane has independent guaranteed capacity.
      if (
        controlItems < maxControlItems &&
        (controlItems === 0 || controlBytes + classified.bytes <= maxControlBytes)
      ) {
        entries.splice(insertIndex, 0, {
          lane: "control",
          kind: "control",
          key: null,
          itemId: classified.itemId,
          segmentId,
          offerSeq,
          event,
          bytes: classified.bytes,
        });
        controlItems += 1;
        controlBytes += classified.bytes;
        updatePeaks();
        wakeOne(takeWaiters);
        return "accepted";
      }
      return "wait-control";
    };

    const offerWithTicket = (
      event: ProviderAdapterV2Event,
      classified: ClassifiedEvent,
      offerSeq: number,
      segmentId: number,
    ): Effect.Effect<boolean> => {
      const pendingSet = classified.lane === "regular" ? pendingRegularSeqs : pendingControlSeqs;
      const laneWaiters = classified.lane === "regular" ? regularWaiters : controlWaiters;
      const attempt: Effect.Effect<boolean> = Effect.suspend(() => {
        const outcome = tryOfferWithTicket(event, classified, offerSeq, segmentId);
        if (outcome === "accepted") {
          if (pendingSet.delete(offerSeq)) {
            wakeAll(laneWaiters);
            wakeAll(takeWaiters);
          }
          return Effect.succeed(true);
        }
        if (outcome === "closed") {
          if (pendingSet.delete(offerSeq)) {
            wakeAll(laneWaiters);
            wakeAll(takeWaiters);
          }
          return Effect.succeed(false);
        }
        pendingSet.add(offerSeq);
        const waiter = Deferred.makeUnsafe<void>();
        laneWaiters.push(waiter);
        return Deferred.await(waiter).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              removeWaiter(laneWaiters, waiter);
              if (pendingSet.delete(offerSeq)) {
                wakeAll(laneWaiters);
                wakeAll(takeWaiters);
              }
            }),
          ),
          Effect.andThen(attempt),
        );
      });
      return attempt;
    };

    const offer = (event: ProviderAdapterV2Event): Effect.Effect<boolean> =>
      Effect.suspend(() => {
        if (ended || interrupted || terminalFailure !== undefined) {
          return Effect.succeed(false);
        }
        const expanded = expandOversizedEvent(event, maxRegularBytes);
        if (expanded.length === 1) {
          const single = expanded[0]!;
          const classified = classifyProviderEvent(single);
          const offerSeq = (nextOfferSeq += 1);
          let segmentId: number;
          if (classified.lane === "control") {
            segmentId = nextSegmentId += 1;
            nextSegmentId += 1;
          } else {
            segmentId = nextSegmentId;
          }
          return offerWithTicket(single, classified, offerSeq, segmentId);
        }

        // Pre-reserve contiguous offerSeqs for all chunks so a later control/terminal event
        // cannot overtake trailing chunks while an earlier chunk waits on backpressure.
        const baseSeq = nextOfferSeq + 1;
        nextOfferSeq += expanded.length;
        const segmentId = nextSegmentId;
        const reservedSeqs = expanded.map((_, index) => baseSeq + index);
        for (const seq of reservedSeqs) {
          pendingRegularSeqs.add(seq);
        }
        const releaseRemaining = (fromIndex: number) =>
          Effect.sync(() => {
            let removed = false;
            for (let i = fromIndex; i < reservedSeqs.length; i += 1) {
              if (pendingRegularSeqs.delete(reservedSeqs[i]!)) {
                removed = true;
              }
            }
            if (removed) {
              wakeAll(regularWaiters);
              wakeAll(takeWaiters);
            }
          });
        let nextIndex = 0;
        return Effect.gen(function* () {
          for (let i = 0; i < expanded.length; i += 1) {
            nextIndex = i;
            const part = expanded[i]!;
            const accepted = yield* offerWithTicket(
              part,
              classifyProviderEvent(part),
              reservedSeqs[i]!,
              segmentId,
            );
            nextIndex = i + 1;
            if (!accepted) {
              yield* releaseRemaining(i + 1);
              return false;
            }
          }
          return true;
        }).pipe(Effect.onInterrupt(() => releaseRemaining(nextIndex)));
      });

    const tryOfferSingle = (event: ProviderAdapterV2Event): "accepted" | "full" | "closed" => {
      if (ended || interrupted || terminalFailure !== undefined) {
        return "closed";
      }
      const classified = classifyProviderEvent(event);
      const tentativeSeq = nextOfferSeq + 1;
      const tentativeSegmentId = classified.lane === "control" ? nextSegmentId + 1 : nextSegmentId;
      const outcome = tryOfferWithTicket(event, classified, tentativeSeq, tentativeSegmentId);
      if (outcome === "accepted") {
        nextOfferSeq = tentativeSeq;
        if (classified.lane === "control") {
          nextSegmentId = tentativeSegmentId + 1;
        }
        return "accepted";
      }
      if (outcome === "closed") {
        return "closed";
      }
      return "full";
    };

    const tryOffer = (
      event: ProviderAdapterV2Event,
    ): Effect.Effect<"accepted" | "full" | "closed"> =>
      Effect.sync(() => {
        if (ended || interrupted || terminalFailure !== undefined) {
          return "closed";
        }
        const expanded = expandOversizedEvent(event, maxRegularBytes);
        if (expanded.length > 1) {
          // Atomic all-or-nothing pre-check for multi-chunk deltas so a failed tryOffer never
          // leaves partial chunks behind.
          if (pendingRegularSeqs.size > 0) {
            return "full";
          }
          const totalBytes = expanded.reduce(
            (sum, part) => sum + estimateProviderEventBytes(part),
            0,
          );
          if (
            regularItems + expanded.length > maxRegularItems ||
            regularBytes + totalBytes > maxRegularBytes
          ) {
            return "full";
          }
        }
        for (const part of expanded) {
          const result = tryOfferSingle(part);
          if (result !== "accepted") {
            return result;
          }
        }
        return "accepted";
      });

    const awaitSpace = (event: ProviderAdapterV2Event): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (ended || interrupted || terminalFailure !== undefined) {
          return Effect.void;
        }
        const expanded = expandOversizedEvent(event, maxRegularBytes);
        const firstPart = expanded[0]!;
        const classified = classifyProviderEvent(firstPart);
        const totalBytes =
          expanded.length === 1
            ? classified.bytes
            : expanded.reduce((sum, part) => sum + estimateProviderEventBytes(part), 0);
        const canAcceptNow =
          classified.lane === "regular"
            ? pendingRegularSeqs.size === 0 &&
              regularItems + expanded.length <= maxRegularItems &&
              ((expanded.length === 1 && regularItems === 0) ||
                regularBytes + totalBytes <= maxRegularBytes)
            : pendingControlSeqs.size === 0 &&
              controlItems < maxControlItems &&
              (controlItems === 0 || controlBytes + classified.bytes <= maxControlBytes);
        if (canAcceptNow) {
          return Effect.void;
        }
        const waiters = classified.lane === "regular" ? regularWaiters : controlWaiters;
        const waiter = Deferred.makeUnsafe<void>();
        waiters.push(waiter);
        return Deferred.await(waiter).pipe(
          Effect.onInterrupt(() => Effect.sync(() => removeWaiter(waiters, waiter))),
        );
      });

    const take: Effect.Effect<ProviderAdapterV2Event, E | Cause.Done> = Effect.suspend(() => {
      if (interrupted) {
        return Effect.interrupt;
      }
      const minPendingSeq = getMinPendingSeq();
      if (entries.length > 0 && entries[0]!.offerSeq < minPendingSeq) {
        const entry = entries.shift()!;
        if (entry.lane === "regular") {
          regularItems -= 1;
          regularBytes -= entry.bytes;
          wakeAll(regularWaiters);
        } else {
          controlItems -= 1;
          controlBytes -= entry.bytes;
          pruneSegmentsBefore(entry.segmentId);
          wakeAll(controlWaiters);
        }
        if (
          entries.length === 0 &&
          pendingRegularSeqs.size === 0 &&
          pendingControlSeqs.size === 0
        ) {
          pruneSegmentsBefore(nextSegmentId);
        }
        return Effect.succeed(entry.event);
      }
      if (entries.length === 0 && pendingRegularSeqs.size === 0 && pendingControlSeqs.size === 0) {
        if (terminalFailure !== undefined) {
          return Effect.failCause(terminalFailure);
        }
        if (ended) {
          return Cause.done();
        }
      }
      const waiter = Deferred.makeUnsafe<void>();
      takeWaiters.push(waiter);
      return Deferred.await(waiter).pipe(
        Effect.onInterrupt(() => Effect.sync(() => removeWaiter(takeWaiters, waiter))),
        Effect.andThen(take),
      );
    });

    const failCause = (cause: Cause.Cause<E>): Effect.Effect<void> =>
      Effect.sync(() => {
        if (interrupted || terminalFailure !== undefined) {
          return;
        }
        terminalFailure = cause;
        pendingRegularSeqs.clear();
        pendingControlSeqs.clear();
        wakeAll(takeWaiters);
        wakeAll(regularWaiters);
        wakeAll(controlWaiters);
      });

    const fail = (error: E): Effect.Effect<void> => failCause(Cause.fail(error));

    const end: Effect.Effect<void> = Effect.sync(() => {
      if (ended || interrupted) {
        return;
      }
      ended = true;
      pendingRegularSeqs.clear();
      pendingControlSeqs.clear();
      wakeAll(takeWaiters);
      wakeAll(regularWaiters);
      wakeAll(controlWaiters);
    });

    const clearAndEnd: Effect.Effect<void> = Effect.sync(() => {
      entries.length = 0;
      regularItems = 0;
      regularBytes = 0;
      controlItems = 0;
      controlBytes = 0;
      pendingRegularSeqs.clear();
      pendingControlSeqs.clear();
      segmentFirstSeenSeq.clear();
      ended = true;
      wakeAll(takeWaiters);
      wakeAll(regularWaiters);
      wakeAll(controlWaiters);
    });

    const clearAndInterrupt: Effect.Effect<void> = Effect.sync(() => {
      entries.length = 0;
      regularItems = 0;
      regularBytes = 0;
      controlItems = 0;
      controlBytes = 0;
      pendingRegularSeqs.clear();
      pendingControlSeqs.clear();
      segmentFirstSeenSeq.clear();
      interrupted = true;
      wakeAll(takeWaiters);
      wakeAll(regularWaiters);
      wakeAll(controlWaiters);
    });

    const usage: Effect.Effect<ProviderEventQueueUsage> = Effect.sync(() => ({
      regularItems,
      regularBytes,
      controlItems,
      controlBytes,
      totalItems: regularItems + controlItems,
      totalBytes: regularBytes + controlBytes,
      coalescedSnapshots,
      coalescedDeltas,
      peakRegularBytes,
      peakTotalBytes,
    }));

    return {
      offer,
      tryOffer,
      awaitSpace,
      take,
      stream: Stream.fromPull(Effect.succeed(Effect.map(take, (event) => [event]))),
      fail,
      failCause,
      end,
      clearAndEnd,
      clearAndInterrupt,
      usage,
    } satisfies ProviderEventQueue<E>;
  });
