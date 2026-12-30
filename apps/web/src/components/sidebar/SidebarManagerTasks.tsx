import { createContext, use, type ReactNode } from "react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";
import { useGuaguaRailStore } from "../../backgroundRelayStore";
import { useQuietThreadShells, useQuietThreadVisibleTurnItems } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { collectManagerActivity } from "../chat/guaguaActivity.logic";
import { adaptGuaguaRelayModel } from "../chat/guaguaRelayAdapter";
import { managerAttention, reconcileManagerActivity, sidebarTaskIndex } from "../chat/guaguaWork";
import { cn } from "../../lib/utils";
import { guaguaSidebarThreadKey } from "./guaguaSidebar.logic";

const TaskContext = createContext<ReturnType<typeof sidebarTaskIndex> | null>(null);

/** Subscribe once, independently of the selected chat. Each ordinary row consumes only its binding. */
export function SidebarManagerTasks({
  manager,
  readDetail,
  children,
}: {
  manager: EnvironmentThreadShell | null;
  children: ReactNode;
  readDetail: boolean;
}) {
  const ref = manager && scopeThreadRef(manager.environmentId, manager.id);
  // Do not keep an idle manager's full history subscribed merely to draw sidebar chips.
  const rows = useQuietThreadVisibleTurnItems(readDetail ? ref : null);
  const shells = useQuietThreadShells({ enabled: !!manager });
  const todos = useEnvironmentQuery(
    manager
      ? serverEnvironment.managerTodos({ environmentId: manager.environmentId, input: {} })
      : null,
  );
  const snapshot = useEnvironmentQuery(
    manager
      ? serverEnvironment.workflowsLive({ environmentId: manager.environmentId, input: {} })
      : null,
  );
  const dismissed = useGuaguaRailStore((s) => s.dismissedOrphansByKey);
  const pending = useGuaguaRailStore((s) => manager && s.pendingByEnv[manager.environmentId]);
  if (!manager || !ref) return <TaskContext value={null}>{children}</TaskContext>;
  const { environmentId, id: threadId, projectId } = manager;
  const tasks = reconcileManagerActivity(
    collectManagerActivity(rows, { threadId, projectId }, [], { environmentId, shells }),
    environmentId,
    shells,
  );
  const relay = adaptGuaguaRelayModel({
    snapshot: snapshot.data,
    environmentId,
    activeThreadId: threadId,
    threads: shells,
    dismissedOrphans: dismissed,
    pendingSubmissions: pending ?? [],
  });
  const input = {
    managerThreadId: threadId,
    environmentId,
    todos: todos.data?.items ?? [],
    tasks,
    shells,
    dismissed,
  };
  const { outstanding } = managerAttention(relay, input);
  const value = sidebarTaskIndex(
    {
      ...input,
      working: relay.working,
      orphans: relay.needs.filter((item) => item.kind === "orphan-child"),
      archive: [],
    },
    outstanding,
  );
  return <TaskContext value={value}>{children}</TaskContext>;
}

export function SidebarManagerBadges({
  thread,
  onSelect,
}: {
  thread: EnvironmentThreadShell;
  onSelect: () => void;
}) {
  const tasks = use(TaskContext);
  const gt = useGT();
  if (!tasks || (!tasks.running && !tasks.outstanding)) return null;
  const jump = (section: "decision" | "working") => {
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    useGuaguaRailStore.setState({ sectionRequest: { threadKey, section } });
    onSelect();
  };
  return (
    <div className="relative z-10 flex shrink-0 flex-col items-end text-2xs leading-5 font-medium tabular-nums">
      {tasks.outstanding > 0 && (
        <button
          type="button"
          data-manager-jump="decision"
          className="cursor-pointer rounded px-1 text-warning-foreground hover:bg-warning/10 focus-visible:outline-ring"
          onClick={() => jump("decision")}
        >{gt`${{ count: tasks.outstanding }} to review`}</button>
      )}
      {tasks.running > 0 && (
        <button
          type="button"
          data-manager-jump="working"
          className="cursor-pointer rounded px-1 text-info-foreground hover:bg-info/10 focus-visible:outline-ring"
          onClick={() => jump("working")}
        >{gt({ context: "sidebar tasks" })`${{ count: tasks.running }} running`}</button>
      )}
    </div>
  );
}

export function SidebarTaskChip({
  thread,
}: {
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId">;
}) {
  const tasks = use(TaskContext);
  const gt = useGT();
  const item = tasks?.bindings.get(guaguaSidebarThreadKey(thread));
  if (!item) return null;
  const label = {
    running: gt`Executing`,
    decision: gt`Needs your attention`,
    queued: gt`Queued`,
    waiting: gt`Waiting externally`,
    memo: gt`Memo`,
    done: gt`Completed`,
  }[item.phase];
  return (
    <span
      data-manager-task={item.id}
      data-task-phase={item.phase}
      className={cn(
        "me-1 inline-flex items-center gap-1 rounded bg-muted px-1 align-middle text-3xs leading-4 font-medium text-muted-foreground tabular-nums",
        item.phase === "running" && "bg-info/10 text-info-foreground",
        item.phase === "decision" && "bg-warning/10 text-warning-foreground",
      )}
    >
      {item.phase === "running" && <span aria-hidden className="size-1.5 rounded-full bg-info" />}
      {item.id}
      <span className="sr-only"> · {label}</span>
    </span>
  );
}
