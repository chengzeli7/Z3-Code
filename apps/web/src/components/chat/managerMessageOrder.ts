import type { RunId } from "@t3tools/contracts";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

interface Placement {
  readonly identity: string;
  readonly ids: ReadonlyArray<string>;
  /** Newest row of the first server snapshot. Anything older that shows up later is history. */
  readonly openedAt: string | null;
}

/** The row's place in the thread. A message still in the queue has none yet. */
const projected = (row: MessagesTimelineRow) => {
  if (row.kind !== "message" && row.kind !== "event") return undefined;
  const queued =
    row.projectedItem?.item.type === "user_message" && row.projectedItem.item.status === "pending"
      ? row.projectedItem.item.inputIntent === "queued_turn"
      : false;
  return queued ? undefined : row.projectedItem;
};

/** The server has it, so its time compares with the rest. */
const stored = (row: MessagesTimelineRow) =>
  row.kind !== "message" || row.projectedItem !== undefined;

/** When a row first appeared. An event that never recorded a start stays by its neighbour. */
function appearedAt(rows: ReadonlyArray<MessagesTimelineRow>) {
  let previous = "";
  return new Map(
    rows.map((row) => {
      const recorded = row.kind !== "event" || row.projectedItem.item.startedAt !== null;
      if (recorded) previous = row.createdAt ?? previous;
      return [row.id, previous];
    }),
  );
}

/**
 * The server moves a steer behind the reply that ran when the agent read it. A reader saw the
 * bubble land first, so messages sort by when they appeared, and one on screen keeps its place:
 * whatever arrives later goes below, however its clock compares. Only older history loads above.
 */
export function createManagerMessageOrder() {
  let placed: Placement | null = null;

  return (
    identity: string,
    rows: ReadonlyArray<MessagesTimelineRow>,
    liveRunId: RunId | null,
  ): MessagesTimelineRow[] => {
    const times = appearedAt(rows);
    const time = (row: MessagesTimelineRow) => times.get(row.id)!;
    const byTime = (left: MessagesTimelineRow, right: MessagesTimelineRow) =>
      time(left) < time(right) ? -1 : time(left) > time(right) ? 1 : 0;

    const before = placed?.identity === identity ? placed : null;
    const openedAt = before?.openedAt ?? null;
    const rank = new Map(before?.ids.map((id, index) => [id, index]));
    let lastPosition = -1;
    for (const row of rows) {
      const item = rank.has(row.id) ? projected(row) : undefined;
      if (item !== undefined) lastPosition = Math.max(lastPosition, item.position);
    }
    const known: MessagesTimelineRow[] = [];
    const history: MessagesTimelineRow[] = [];
    const arrived: MessagesTimelineRow[] = [];
    for (const row of rows) {
      const item = projected(row);
      if (rank.has(row.id)) known.push(row);
      // Published pages have a server timestamp but no projected item. Backfill them with their turn.
      else if (
        item === undefined &&
        row.kind !== "html-render" &&
        row.kind !== "manager-unfinished" &&
        (openedAt !== null || !stored(row))
      )
        arrived.push(row);
      else if (
        openedAt === null ||
        time(row) < openedAt ||
        (item !== undefined && item.position < lastPosition && item.item.runId !== liveRunId)
      )
        history.push(row);
      else arrived.push(row);
    }
    known.sort((left, right) => rank.get(left.id)! - rank.get(right.id)!);
    history.sort(byTime);
    arrived.sort(byTime);

    const ordered: MessagesTimelineRow[] = [];
    let next = 0;
    for (const row of known) {
      while (next < history.length && (openedAt === null || time(history[next]!) < time(row))) {
        ordered.push(history[next]!);
        next += 1;
      }
      ordered.push(row);
    }
    ordered.push(...history.slice(next), ...arrived);

    let newest: string | null = null;
    for (const row of rows) {
      if (!stored(row)) continue;
      if (newest === null || time(row) > newest) newest = time(row);
    }
    // Keep the slot of a row that is briefly gone, so it does not come back somewhere else.
    const shown = new Set(ordered.map((row) => row.id));
    const ids = ordered.map((row) => row.id);
    for (const [index, id] of (before?.ids ?? []).entries()) {
      if (shown.has(id)) continue;
      const after = index === 0 ? -1 : ids.indexOf(before!.ids[index - 1]!);
      ids.splice(after + 1, 0, id);
    }
    placed = { identity, ids, openedAt: openedAt ?? newest };
    return ordered;
  };
}
