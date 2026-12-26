import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import type { ProviderAdapterEvent } from "./ProviderAdapter.ts";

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
  readonly truncatedRegularEvents: number;
  readonly oversizedControlEvents: number;
  readonly peakRegularBytes: number;
  readonly peakTotalBytes: number;
}

export interface ProviderEventQueue<E = never> {
  readonly offer: (event: ProviderAdapterEvent) => Effect.Effect<boolean>;
  readonly tryOffer: (event: ProviderAdapterEvent) => Effect.Effect<"accepted" | "full" | "closed">;
  readonly awaitSpace: (event: ProviderAdapterEvent) => Effect.Effect<void>;
  readonly take: Effect.Effect<ProviderAdapterEvent, E | Cause.Done>;
  readonly stream: Stream.Stream<ProviderAdapterEvent, E>;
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
  event: ProviderAdapterEvent;
  bytes: number;
}

const serializedBytesCache = new WeakMap<object, number>();

export function estimateProviderEventBytes(event: ProviderAdapterEvent): number {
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

// Count UTF-8 bytes after JSON escaping without allocating a string per code point.
function jsonCodePointBytes(code: number): number {
  if (code < 0x20) {
    // Backspace, tab, newline, form feed and carriage return have short escapes.
    return code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6;
  }
  if (code < 0x80) return code === 0x22 || code === 0x5c ? 2 : 1;
  if (code < 0x800) return 2;
  // codePointAt combines pairs. A remaining surrogate is escaped as \uXXXX.
  if (code >= 0xd800 && code <= 0xdfff) return 6;
  return code <= 0xffff ? 3 : 4;
}

function jsonPrefixEnd(input: string, start: number, budget: number): number {
  let end = start;
  while (end < input.length) {
    const code = input.codePointAt(end)!;
    budget -= jsonCodePointBytes(code);
    if (budget < 0) break;
    end += code > 0xffff ? 2 : 1;
  }
  return end;
}

function copyRange(input: string, start: number, end: number): string {
  // A V8 slice can pin the entire output. UTF-16 preserves even lone surrogates.
  return Buffer.from(input.slice(start, end), "utf16le").toString("utf16le");
}

function splitStringByJsonBytes(input: string, maxJsonBytes: number): ReadonlyArray<string> {
  if (input.length === 0) return [""];
  const chunks: Array<string> = [];
  let start = 0;
  while (start < input.length) {
    let end = jsonPrefixEnd(input, start, maxJsonBytes);
    // A tiny budget still admits one whole code point so a delta always makes progress.
    if (end === start) end += input.codePointAt(start)! > 0xffff ? 2 : 1;
    chunks.push(copyRange(input, start, end));
    start = end;
  }
  return chunks;
}

const TRUNCATION_MARKER = "\n… [truncated to fit event queue budget]";
const OMITTED_PAYLOAD_MARKER = "[omitted: payload exceeded event queue byte budget]";
const BINARY_OR_REF_KEYS = new Set([
  "data",
  "base64",
  "mimeType",
  "url",
  "uri",
  "viewedImagePath",
  "imageUrl",
  "image_url",
]);
const STRUCTURAL_KEYS = new Set([
  "id",
  "type",
  "threadId",
  "runId",
  "nodeId",
  "itemId",
  "requestId",
  "kind",
  "role",
  "status",
  "ordinal",
  "createdAt",
  "updatedAt",
  "toolName",
  "callId",
  "sessionScoped",
]);

function truncateStringToJsonBytes(value: string, maxJsonBytes: number): string {
  if (jsonStringPayloadBytes(value) <= maxJsonBytes) return value;
  const markerBytes = jsonStringPayloadBytes(TRUNCATION_MARKER);
  const keepBudget = Math.max(0, maxJsonBytes - markerBytes);
  const out = copyRange(value, 0, jsonPrefixEnd(value, 0, keepBudget));
  return maxJsonBytes >= markerBytes ? `${out}${TRUNCATION_MARKER}` : out;
}

function isBinaryOrDataUri(key: string | null, value: string): boolean {
  if (key !== null && BINARY_OR_REF_KEYS.has(key)) return true;
  return value.startsWith("data:") && value.includes(";base64,");
}

function compactValueForBudget(
  value: unknown,
  bytesToTrim: number,
  key: string | null = null,
  depth = 0,
): { readonly value: unknown; readonly trimmedBytes: number } {
  if (bytesToTrim <= 0 || depth > 8 || value === null || value === undefined) {
    return { value, trimmedBytes: 0 };
  }
  if (typeof value === "string") {
    const currentBytes = jsonStringPayloadBytes(value);
    if (isBinaryOrDataUri(key, value)) {
      // Never slice Base64 bytes mid-stream; omit the oversized binary blob cleanly instead.
      if (currentBytes <= 256) return { value, trimmedBytes: 0 };
      const saved = Math.max(0, currentBytes - jsonStringPayloadBytes(OMITTED_PAYLOAD_MARKER));
      return { value: OMITTED_PAYLOAD_MARKER, trimmedBytes: saved };
    }
    if (currentBytes <= 64) return { value, trimmedBytes: 0 };
    const targetBytes = Math.max(32, currentBytes - bytesToTrim);
    const next = truncateStringToJsonBytes(value, targetBytes);
    const saved = Math.max(0, currentBytes - jsonStringPayloadBytes(next));
    return { value: next, trimmedBytes: saved };
  }
  if (Array.isArray(value)) {
    let remaining = bytesToTrim;
    let totalSaved = 0;
    let working = value;
    // Cap massive arrays (e.g., thousands of short strings or structured items) first.
    if (working.length > 32) {
      const beforeBytes = Buffer.byteLength(JSON.stringify(working));
      const kept = [...working.slice(0, 16), OMITTED_PAYLOAD_MARKER, ...working.slice(-8)];
      const afterBytes = Buffer.byteLength(JSON.stringify(kept));
      const saved = Math.max(0, beforeBytes - afterBytes);
      if (saved > 0) {
        working = kept;
        remaining -= saved;
        totalSaved += saved;
      }
    }
    let changed = working !== value;
    const next = working.map((item) => {
      if (remaining <= 0) return item;
      const res = compactValueForBudget(item, remaining, null, depth + 1);
      if (res.trimmedBytes > 0) {
        changed = true;
        remaining -= res.trimmedBytes;
        totalSaved += res.trimmedBytes;
      }
      return res.value;
    });
    return { value: changed ? next : value, trimmedBytes: totalSaved };
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    let remaining = bytesToTrim;
    let totalSaved = 0;
    let changed = false;
    const next: Record<string, unknown> = { ...record };
    const entries = Object.entries(record).toSorted((a, b) => {
      const aBytes =
        typeof a[1] === "string" ? a[1].length : Array.isArray(a[1]) ? a[1].length * 32 : 0;
      const bBytes =
        typeof b[1] === "string" ? b[1].length : Array.isArray(b[1]) ? b[1].length * 32 : 0;
      return bBytes - aBytes;
    });
    for (const [entryKey, fieldValue] of entries) {
      if (remaining <= 0) break;
      if (STRUCTURAL_KEYS.has(entryKey)) continue;
      const res = compactValueForBudget(fieldValue, remaining, entryKey, depth + 1);
      if (res.trimmedBytes > 0) {
        changed = true;
        next[entryKey] = res.value;
        remaining -= res.trimmedBytes;
        totalSaved += res.trimmedBytes;
      }
    }
    return { value: changed ? next : value, trimmedBytes: totalSaved };
  }
  return { value, trimmedBytes: 0 };
}

function minimalBudgetSafeRegularEvent(
  event: ProviderAdapterEvent,
  maxRegularBytes: number,
): ProviderAdapterEvent {
  switch (event.type) {
    case "message.updated": {
      const base = {
        ...event,
        message: {
          ...event.message,
          text: "",
        },
      };
      const remaining = Math.max(0, maxRegularBytes - estimateProviderEventBytes(base));
      return {
        ...base,
        message: {
          ...base.message,
          text: truncateStringToJsonBytes(event.message.text, remaining),
        },
      };
    }
    case "turn_item.updated": {
      const turnItem = event.turnItem as Record<string, unknown>;
      const stripped: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(turnItem)) {
        if (
          STRUCTURAL_KEYS.has(k) ||
          typeof v === "boolean" ||
          typeof v === "number" ||
          v === null
        ) {
          stripped[k] = v;
        }
      }
      if ("text" in turnItem) stripped.text = OMITTED_PAYLOAD_MARKER;
      if ("output" in turnItem) stripped.output = OMITTED_PAYLOAD_MARKER;
      if ("content" in turnItem) stripped.content = OMITTED_PAYLOAD_MARKER;
      if ("detail" in turnItem) stripped.detail = OMITTED_PAYLOAD_MARKER;
      return {
        ...event,
        turnItem: stripped as unknown as typeof event.turnItem,
      };
    }
    case "plan.updated":
      return {
        ...event,
        plan:
          event.plan.kind === "todo_list"
            ? { ...event.plan, steps: [] }
            : { ...event.plan, markdown: OMITTED_PAYLOAD_MARKER },
      };
    default:
      return event;
  }
}

function compactOversizedRegularEvent(
  event: ProviderAdapterEvent,
  maxRegularBytes: number,
): { readonly event: ProviderAdapterEvent; readonly truncated: boolean } {
  const bytes = estimateProviderEventBytes(event);
  if (bytes <= maxRegularBytes) {
    return { event, truncated: false };
  }
  const excess = bytes - maxRegularBytes;
  const trimmed = compactValueForBudget(event, excess + 64);
  let candidate = trimmed.trimmedBytes > 0 ? (trimmed.value as ProviderAdapterEvent) : event;
  let truncated = trimmed.trimmedBytes > 0;
  // Re-verify against maxRegularBytes; if structured/short-string payloads still exceed budget,
  // fall back to a minimal type-safe summary envelope for that regular event type.
  if (estimateProviderEventBytes(candidate) > maxRegularBytes) {
    const minimal = minimalBudgetSafeRegularEvent(event, maxRegularBytes);
    if (estimateProviderEventBytes(minimal) < estimateProviderEventBytes(candidate)) {
      candidate = minimal;
      truncated = true;
    }
  }
  return { event: candidate, truncated };
}

function expandOversizedEvent(
  event: ProviderAdapterEvent,
  maxRegularBytes: number,
): ReadonlyArray<ProviderAdapterEvent> {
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

function classifyProviderEvent(event: ProviderAdapterEvent): ClassifiedEvent {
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
    let truncatedRegularEvents = 0;
    let oversizedControlEvents = 0;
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
      event: ProviderAdapterEvent,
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
      // Never drop approval or terminal events: when the control lane is empty, admit a single
      // irreducible oversized control event and record it in `oversizedControlEvents`.
      if (
        controlItems < maxControlItems &&
        (controlItems === 0 || controlBytes + classified.bytes <= maxControlBytes)
      ) {
        if (classified.bytes > maxControlBytes) {
          oversizedControlEvents += 1;
        }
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
      event: ProviderAdapterEvent,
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

    const offer = (event: ProviderAdapterEvent): Effect.Effect<boolean> =>
      Effect.suspend(() => {
        if (ended || interrupted || terminalFailure !== undefined) {
          return Effect.succeed(false);
        }
        const expanded = expandOversizedEvent(event, maxRegularBytes);
        if (expanded.length === 1) {
          let single = expanded[0]!;
          let classified = classifyProviderEvent(single);
          if (classified.lane === "regular" && classified.bytes > maxRegularBytes) {
            const compacted = compactOversizedRegularEvent(single, maxRegularBytes);
            if (compacted.truncated) {
              single = compacted.event;
              classified = classifyProviderEvent(single);
              truncatedRegularEvents += 1;
            }
          }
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

    const tryOfferSingle = (event: ProviderAdapterEvent): "accepted" | "full" | "closed" => {
      if (ended || interrupted || terminalFailure !== undefined) {
        return "closed";
      }
      let candidate = event;
      let classified = classifyProviderEvent(candidate);
      if (classified.lane === "regular" && classified.bytes > maxRegularBytes) {
        const compacted = compactOversizedRegularEvent(candidate, maxRegularBytes);
        if (compacted.truncated) {
          candidate = compacted.event;
          classified = classifyProviderEvent(candidate);
          truncatedRegularEvents += 1;
        }
      }
      const tentativeSeq = nextOfferSeq + 1;
      const tentativeSegmentId = classified.lane === "control" ? nextSegmentId + 1 : nextSegmentId;
      const outcome = tryOfferWithTicket(candidate, classified, tentativeSeq, tentativeSegmentId);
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

    const tryOffer = (event: ProviderAdapterEvent): Effect.Effect<"accepted" | "full" | "closed"> =>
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

    const awaitSpace = (event: ProviderAdapterEvent): Effect.Effect<void> =>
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

    const take: Effect.Effect<ProviderAdapterEvent, E | Cause.Done> = Effect.suspend(() => {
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
      truncatedRegularEvents,
      oversizedControlEvents,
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
