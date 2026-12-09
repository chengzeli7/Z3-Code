import { type OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import * as PreviewManager from "../preview/Manager.ts";
import { forkParked } from "../serverActivation.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

export const UNVIEWED_THREAD_RESOURCE_TIMEOUT = Duration.minutes(30);
const SWEEP_INTERVAL = Duration.minutes(1);

const BUSY_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const isBusy = (shell: OrchestrationV2ThreadShell) =>
  (shell.activityRunStatus ?? null) !== null ||
  BUSY_STATUSES.has(shell.status) ||
  shell.pendingRuntimeRequest !== null;

/**
 * Closes the browser tabs and idle shells of threads no client has viewed for
 * a while, so finished side work stops holding memory. Shells running a
 * command and threads with a live run are left alone.
 */
export const make = Effect.gen(function* () {
  const viewers = yield* ThreadViewers.ThreadViewers;
  const previews = yield* PreviewManager.PreviewManager;
  const terminals = yield* TerminalManager.TerminalManager;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const sweep = Effect.fn("UnviewedThreadResources.sweep")(function* () {
    const cutoff =
      (yield* Clock.currentTimeMillis) - Duration.toMillis(UNVIEWED_THREAD_RESOURCE_TIMEOUT);
    const isStale = (threadId: string) => {
      const since = viewers.unviewedSince(threadId);
      return since !== null && since <= cutoff;
    };
    const previewThreads = new Set((yield* previews.threadIds).filter(isStale));
    const terminalThreads = new Set(
      (yield* terminals.threadIdsWithRunningSessions).filter(isStale),
    );
    for (const threadId of new Set([...previewThreads, ...terminalThreads])) {
      const shell = yield* projections.getThreadShell(ThreadId.make(threadId)).pipe(
        Effect.map((found) => ({ found })),
        Effect.catch((cause) =>
          Effect.logWarning("idle thread resources skipped an unreadable thread", {
            threadId,
            cause,
          }).pipe(Effect.as(null)),
        ),
      );
      if (shell === null || (shell.found !== null && isBusy(shell.found))) continue;
      if (previewThreads.has(threadId)) {
        yield* previews.close({ threadId: ThreadId.make(threadId) }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("could not close an unviewed thread's browser tabs", {
              threadId,
              cause,
            }),
          ),
        );
      }
      if (terminalThreads.has(threadId)) yield* terminals.closeIdle({ threadId });
    }
  });

  const start = Effect.fn("UnviewedThreadResources.start")(function* () {
    yield* forkParked(
      sweep().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("idle thread resource sweep failed", { cause }),
        ),
        Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
      ),
    );
  });

  return { sweep, start };
});
