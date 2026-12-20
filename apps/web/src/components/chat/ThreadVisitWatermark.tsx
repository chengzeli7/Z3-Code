import { threadOpens } from "~/state/threadOpens";
import { useContext } from "react";
import { RegistryContext } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { createThreadVisitTracker } from "@t3tools/client-runtime/state/thread-visits";
import { type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { observeReadEnd } from "./readDwell";
import { type ManagerTask, useUnreadStore } from "../../unreadStore";
import { useUiStateStore } from "../../uiStateStore";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";

// A scheduled wake can take effect without a newer server update, so the
// tracker is told when one does and can clear Woke at once.
const wakeAwareVisitShell = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (shell === null) return null;
    const nowMs = Date.now();
    const wokeAt = threadWokeAt(shell, { now: new Date(nowMs).toISOString() });
    const wakeAtMs = shell.snoozedUntil == null ? NaN : Date.parse(shell.snoozedUntil);
    if (wokeAt === null && wakeAtMs > nowMs) {
      const timer = setTimeout(
        () => get.refreshSelf(),
        Math.min(wakeAtMs - nowMs + 50, 2_147_483_647),
      );
      get.addFinalizer(() => clearTimeout(timer));
    }
    return { ...shell, wokeAt };
  }).pipe(Atom.withLabel(`web-thread-visit-shell:${key}`));
});

function isUnreadResult(task: ManagerTask, key: string) {
  return task.threadKey === key && !task.archived && task.unread && Boolean(task.messageId);
}

// Publish only the snapshot whose end was actually seen. A subsequent shell
// update must qualify again, even if the window never lost focus.
export function ThreadVisitWatermark({
  threadRef,
  runId,
  messageId,
  bottomInset,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId?: string;
  readonly bottomInset?: number;
  readonly runId?: string | null;
}) {
  const registry = useContext(RegistryContext);
  const key = scopedThreadKey(threadRef);
  const blocked = useUnreadStore((state) =>
    state.tasks.some((task) => isUnreadResult(task, key) && task.messageId !== messageId),
  );
  return (
    <span
      aria-hidden="true"
      data-thread-visit-end=""
      className="block h-px w-full -mt-px"
      ref={(node) => {
        if (!node || blocked) return;
        const source = wakeAwareVisitShell(threadKey(threadRef));
        const seen = Atom.make<Atom.Type<typeof source>>(null);
        const tracker = createThreadVisitTracker({
          threadOpens,
          threadShellAtom: () => seen,
          sessionGenerationAtom: environmentCatalog.sessionGenerationAtom,
          visit: threadEnvironment.visit,
          markLocalVisit: (ref, visitedAt) =>
            useUiStateStore.getState().markThreadVisited(scopedThreadKey(ref), visitedAt),
        });
        const unmount = registry.mount(tracker(threadRef));
        let stop: (() => void) | undefined;
        const unsubscribe = registry.subscribe(
          source,
          (shell) => {
            stop?.();
            if (!shell || (runId !== undefined && (shell.latestRun?.runId ?? null) !== runId))
              return;
            stop = observeReadEnd(
              node,
              () => {
                const state = useUnreadStore.getState();
                const current =
                  messageId &&
                  state.tasks.find(
                    (task) => isUnreadResult(task, key) && task.messageId === messageId,
                  );
                if (current) state.read(key, current.id);
                if (!useUnreadStore.getState().tasks.some((task) => isUnreadResult(task, key)))
                  registry.set(seen, shell);
              },
              bottomInset,
            );
          },
          { immediate: true },
        );
        return () => {
          stop?.();
          unsubscribe();
          unmount();
        };
      }}
    />
  );
}
