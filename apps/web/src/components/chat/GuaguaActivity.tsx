import { GuaguaOpsGroup } from "./GuaguaOpsGroup";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import { useAtomValue } from "@effect/atom-react";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { GUAGUA_EXIT_COLLAPSE_MS } from "./guaguaCardExit.logic";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  readThreadShell,
  readEnvironmentThreadsWithFamily,
  useProject,
  useProjects,
  useQuietThreadShells,
  useThreadWorkspace,
} from "../../state/entities";
import { readEnvironment } from "../../state/environments";
import { useRightPanelStore } from "../../rightPanelStore";
import { isThreadPoppedOut } from "../../threadPopoutStore";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import { OrphanChildRow } from "./BackgroundRelayRail";
import { guaguaOrphanKey, useGuaguaRailStore } from "../../backgroundRelayStore";
import {
  FeishuNotes,
  LedgerActions,
  LedgerAnswers,
  LinearRow,
  PromiseDetails,
  QuestionOptions,
  useLedgerStatus,
  type UpdateLedger,
} from "./GuaguaLedger";
import {
  orderedWork,
  workBlocker,
  workDestination,
  ledgerOf,
  managerAttention,
  movedOrder,
  projectWork,
  receiptDismissKey,
  shortWorkTitle,
  readCompletedGoals,
  localWorkWeek,
  stepTime,
  type WorkGoal,
  type WorkStep,
} from "./guaguaWork";
import type { ManagerCompletionReceipt, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { managerTaskTitle } from "@t3tools/shared/guaguaTodo";
import {
  ChevronRightIcon,
  CheckIcon,
  CircleAlertIcon,
  Clock3Icon,
  XIcon,
  ArrowUpRightIcon,
  ArrowUpToLineIcon,
  GripVerticalIcon,
} from "lucide-react";
import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useRef, useState, useEffect, type CSSProperties, type ReactNode } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ManagerStatusPill } from "./ManagerStatusPill";
import {
  activitySummary,
  groupOps,
  opsState,
  opsSource,
  needsAttention,
  splitTodoTitle,
  workLinkLabels,
  type ManagerActivity,
} from "./guaguaActivity.logic";
import { buildManagerTodoQuote, type GuaguaBringToChatInput } from "./guaguaCardQuote";
import type { GuaguaRelayViewModel, GuaguaWorkingItem } from "./guaguaRelayAdapter";
import type { TimelineRowSharedState } from "./timelineRowContext";

type BringToChat = (card: GuaguaBringToChatInput) => void;

type OpenThread = TimelineRowSharedState["onOpenThread"];

function useStatusLabel(status: ManagerCompletionReceipt["status"]) {
  const gt = useGT();
  switch (status) {
    case "approval_pending":
      return gt`Needs approval or an answer`;
    case "failed":
      return gt`Failed`;
    case "cancelled":
      return gt`Cancelled`;
    case "completed":
      return gt`Completed`;
    case "updated":
      return gt`Updated`;
    case "running":
      return gt`In progress`;
  }
}

function OpenTask({
  task,
  open,
  destination,
  decision = false,
}: {
  task: ManagerActivity;
  open: OpenThread;
  destination?: string | undefined;
  decision?: boolean;
}) {
  const gt = useGT();
  const { childThreadId, environmentId, status } = task.receipt;
  if (!childThreadId) return null;
  return (
    <Button
      size={destination ? "xs-multiline" : "xs"}
      variant={decision ? "decision" : "outline"}
      className="min-w-0 max-w-full text-start wrap-anywhere"
      onClick={() => open(childThreadId, environmentId)}
    >
      <span>
        {status === "approval_pending" ? gt`Review request` : gt`Open thread`}
        {destination && " · " + destination}
      </span>
      <ArrowUpRightIcon />
    </Button>
  );
}

function Evidence({ task }: { task: ManagerActivity }) {
  const { receipt, evidence } = task;
  return (
    <div className="space-y-1 p-2 text-xs leading-relaxed wrap-anywhere select-text in-data-[manager-activity]:text-2xs in-data-[manager-activity]:leading-4">
      <p className="whitespace-pre-wrap">{evidence}</p>
      <p className="text-muted-foreground">
        {[
          new Date(task.updatedAt).toLocaleString(),
          receipt.childThreadId,
          receipt.resultRunId ?? receipt.requestedRunId,
          receipt.requestId,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </div>
  );
}

// One outstanding family lookup per manager, shared by its independently rendered rows.
const pendingReceiptLookups = new Map<string, symbol>();

// A receipt must never replace the manager route, even when ordinary side clicks open in main.
async function openReceiptPanel(
  panelRef: ScopedThreadRef | null,
  task: ManagerActivity,
): Promise<boolean> {
  const { childThreadId, environmentId } = task.receipt;
  if (!panelRef || isThreadPoppedOut(panelRef)) return false;
  const key = scopedThreadKey(panelRef);
  pendingReceiptLookups.delete(key);
  if (!childThreadId) return false;
  const panels = useRightPanelStore.getState();
  if (environmentId && environmentId !== panelRef.environmentId) {
    const remote = task.row.item.type === "subagent" ? task.row.item.remoteChild : undefined;
    panels.openLinkedThread(panelRef, {
      viaEnvironmentId: panelRef.environmentId,
      environmentId,
      threadId: childThreadId,
      label: remote?.label ?? readEnvironment(environmentId)?.label ?? environmentId,
      title: task.title,
    });
    return true;
  }
  if (childThreadId === panelRef.threadId) return false;
  const child = readThreadShell(scopeThreadRef(panelRef.environmentId, childThreadId));
  if (child?.deletedAt != null) return false;
  if (!child) {
    // Finished children can be absent from the initial shell. Verify the target before opening.
    if (!readEnvironment(panelRef.environmentId)?.serverConfig?.shellThreadFamilies) return false;
    const lookup = Symbol();
    pendingReceiptLookups.set(key, lookup);
    const threads = await readEnvironmentThreadsWithFamily(
      panelRef.environmentId,
      childThreadId,
    ).catch(() => []);
    if (pendingReceiptLookups.get(key) !== lookup) return true;
    pendingReceiptLookups.delete(key);
    if (useRightPanelStore.getState().byThreadKey[key] !== panels.byThreadKey[key]) return true;
    if (!threads.some((thread) => thread.id === childThreadId && thread.deletedAt == null)) {
      return false;
    }
  }
  panels.openThread(panelRef, childThreadId);
  return true;
}

export function ManagerReceipt({
  task,
  open,
  panelRef,
}: {
  task: ManagerActivity;
  open: OpenThread;
  panelRef: ScopedThreadRef | null;
}) {
  const { status } = task.receipt;
  const label = useStatusLabel(status);
  const [expanded, setExpanded] = useState(false);
  const decision = needsAttention(task.receipt);
  const gt = useGT();
  const title = activitySummary(task.title) || gt`Background task`;
  return (
    <ManagerStatusPill
      data-manager-receipt={status}
      tone={
        decision ? "warning" : status === "completed" || status === "running" ? "success" : "muted"
      }
      summary={decision ? label : label + " · " + title}
      expanded={expanded}
      onToggle={async () => {
        if (expanded) setExpanded(false);
        else if (!(await openReceiptPanel(panelRef, task))) setExpanded(true);
      }}
    >
      {decision && <p className="leading-relaxed wrap-anywhere">{title}</p>}
      {expanded && <Evidence task={task} />}
      {(decision || expanded) && <OpenTask task={task} open={open} />}
    </ManagerStatusPill>
  );
}

function ActivityItem({
  task,
  open,
  hideAction = false,
  hasShortcut = false,
}: {
  task: ManagerActivity;
  open: OpenThread;
  hideAction?: boolean;
  hasShortcut?: boolean;
}) {
  const gt = useGT();
  const label = useStatusLabel(task.receipt.status);
  const title = activitySummary(task.title) || gt`Background task`;
  const [expanded, setExpanded] = useState(false);
  const attention = needsAttention(task.receipt);
  const running = task.receipt.status === "running";
  const { childThreadId } = task.receipt;
  const Icon = attention
    ? CircleAlertIcon
    : running
      ? Clock3Icon
      : task.receipt.status === "completed"
        ? CheckIcon
        : task.receipt.status === "cancelled"
          ? XIcon
          : Clock3Icon;
  return (
    <div className="flex items-start gap-2 py-1.5">
      {childThreadId && !hasShortcut ? (
        <button
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-foreground/12"
          type="button"
          aria-label={gt`Open thread` + " · " + title}
          onClick={() => open(childThreadId, task.receipt.environmentId)}
        >
          <Icon className="size-4" />
        </button>
      ) : (
        <span className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground">
          <Icon className="size-4" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary className="cursor-pointer list-none rounded-md hover:underline focus-visible:outline-ring">
            <span className="block truncate text-xs leading-4.5 font-medium">{title}</span>
            <span className="mt-0.5 line-clamp-2 text-2xs text-muted-foreground wrap-anywhere">
              <span
                className={cn(
                  attention ? "text-warning-foreground" : running && "text-success-foreground",
                )}
              >
                {label}
              </span>
              {task.row.item.type === "subagent" &&
              task.evidence &&
              task.evidence !== task.row.item.title &&
              task.title !== task.evidence
                ? " · " + activitySummary(task.evidence.slice(0, 240))
                : ""}
            </span>
          </summary>
          {expanded && <Evidence task={task} />}
          {expanded && !attention && !hasShortcut && <OpenTask task={task} open={open} />}
        </details>
        {!hideAction && attention && task.receipt.childThreadId && (
          <div className="mt-1">
            <OpenTask task={task} open={open} />
          </div>
        )}
      </div>
    </div>
  );
}

function RelayItem({
  item,
  open,
  review,
}: {
  item: GuaguaWorkingItem;
  open: OpenThread;
  review: () => void;
}) {
  const gt = useGT();
  const completed = item.kind === "child-thread" && item.completed;
  const Icon = completed ? CheckIcon : Clock3Icon;
  const body = (
    <>
      <span className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs leading-4.5 font-medium">
          {workLinkLabels(managerTaskTitle(item.title) ?? "") || gt`Background task`}
        </span>
        <span className="mt-0.5 line-clamp-2 text-2xs text-muted-foreground wrap-anywhere">
          {completed ? (
            gt`Completed`
          ) : (
            <span className="text-success-foreground">{gt`In progress`}</span>
          )}
          {item.kind === "workflow-run" && (item.subtitle || item.detail)
            ? " · " + (item.subtitle || item.detail)
            : ""}
        </span>
      </span>
    </>
  );
  if (item.kind === "workflow-run" && item.workflowKind !== "feishu")
    return (
      <details>
        <summary className="flex cursor-pointer items-start gap-2 py-1.5">{body}</summary>
        <p className="pb-3 text-2xs wrap-anywhere">{item.detail || item.title}</p>
      </details>
    );
  return (
    <button
      type="button"
      className="flex w-full cursor-pointer items-start gap-2 py-1.5 text-start"
      onClick={() =>
        item.kind === "child-thread" ? open(item.threadId, item.environmentId) : review()
      }
    >
      {body}
    </button>
  );
}

type ArchiveInput = { id: string; revision: number };
type ArchiveTodo = (input: ArchiveInput) => Promise<void>;
type GoalActions = Pick<WorkProps, "relay" | "open" | "onBringToChat" | "threadRef"> & {
  shellByKey: Parameters<typeof workDestination>[2];
  focusManager?: (() => void) | undefined;
  archiveTodo: ArchiveTodo | null;
  updateLedger: UpdateLedger;
};
type GoalRowProps = GoalActions & {
  goal: WorkGoal;
  onExit: ((key: string) => void) | null;
  position?: number;
  /** Present on rows whose place in the list can change. */
  order?: {
    position: number;
    style: CSSProperties;
    dragging: boolean;
    ref: (node: HTMLElement | null) => void;
    handle: ReactNode;
    toTop: (() => void) | null;
  };
};

function ArchiveTodoButton({ input, archive }: { input: ArchiveInput; archive: ArchiveTodo }) {
  const gt = useGT();
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = armed ? gt`Confirm removal` : gt`Remove from to-dos`;
  return (
    <Button
      type="button"
      variant={armed ? "outline" : "ghost-muted"}
      size="micro"
      data-archive-todo={input.id}
      aria-label={label}
      title={label}
      disabled={busy}
      onBlur={() => setArmed(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setArmed(false);
      }}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        setBusy(true);
        void archive(input).finally(() => setBusy(false));
      }}
    >
      {label}
    </Button>
  );
}

function SortableGoalRow({
  position,
  move,
  ...props
}: GoalRowProps & { position: number; move: (key: string, to: number) => void }) {
  const gt = useGT();
  const { goal } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: goal.key });
  const name = shortWorkTitle(goal.title);
  return (
    <GoalRow
      {...props}
      order={{
        position,
        dragging: isDragging,
        ref: setNodeRef,
        style: { transform: CSS.Translate.toString(transform), transition },
        toTop: position > 1 ? () => move(goal.key, 0) : null,
        handle: (
          <button
            ref={setActivatorNodeRef}
            {...listeners}
            type="button"
            data-work-order={position}
            aria-label={gt`Reorder ${{ name }}, position ${{ position }}`}
            aria-keyshortcuts="ArrowUp ArrowDown"
            className="group/order flex w-6 shrink-0 cursor-grab touch-none items-start justify-end self-stretch pt-2 text-2xs leading-4 font-medium text-muted-foreground tabular-nums hover:text-foreground focus-visible:outline-ring active:cursor-grabbing"
            onKeyDown={(event) => {
              const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
              if (!step) return;
              event.preventDefault();
              move(goal.key, position - 1 + step);
            }}
          >
            <span className="group-hover/order:hidden group-focus-visible/order:hidden">
              {position}
            </span>
            <GripVerticalIcon
              aria-hidden
              className="hidden size-3.5 group-hover/order:block group-focus-visible/order:block"
            />
          </button>
        ),
      }}
    />
  );
}

function stepKey(step: WorkStep, local: ScopedThreadRef["environmentId"]) {
  if ("receipt" in step) {
    const { childThreadId, environmentId } = step.receipt;
    return childThreadId ? JSON.stringify([environmentId ?? local, childThreadId]) : step.id;
  }
  return step.kind === "child-thread"
    ? JSON.stringify([step.environmentId, step.threadId])
    : step.key;
}

function GoalList({
  items,
  listed,
  numbered = false,
  reorder,
  ...actions
}: GoalActions & {
  items: WorkGoal[];
  listed: ReadonlySet<string>;
  numbered?: boolean;
  reorder?: (key: string, to: number) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [snapshot, setSnapshot] = useState({ items, displayed: items });
  const live = new Set(items.map((item) => item.key));
  // Keep removed keys in their previous slots until their own animation finishes.
  // Reappearing keys immediately reclaim their mounted row and its disclosure state.
  if (items !== snapshot.items || (reduced && snapshot.displayed.length !== items.length)) {
    const displayed = items.slice();
    if (!reduced) {
      // A row that moved sections or was absorbed by a ledger task is still
      // visible. Only animate actual removals.
      snapshot.displayed.forEach((item, index) => {
        if (
          !listed.has(item.key) &&
          !item.steps.some((step) => listed.has(stepKey(step, actions.threadRef.environmentId)))
        )
          displayed.splice(index, 0, item);
      });
    }
    setSnapshot({ items, displayed });
  }
  const finish = useStableCallback((key: string) => {
    setSnapshot((current) => ({
      ...current,
      displayed: current.displayed.filter((item) => item.key !== key),
    }));
  });
  const keys = items.map((item) => item.key);
  const list = (
    <ul>
      {snapshot.displayed.map((goal) =>
        reorder && live.has(goal.key) ? (
          <SortableGoalRow
            key={goal.key}
            goal={goal}
            {...actions}
            onExit={null}
            position={keys.indexOf(goal.key) + 1}
            move={reorder}
          />
        ) : (
          <GoalRow
            key={goal.key}
            goal={goal}
            {...actions}
            {...(numbered && live.has(goal.key) ? { position: keys.indexOf(goal.key) + 1 } : {})}
            onExit={live.has(goal.key) ? null : finish}
          />
        ),
      )}
    </ul>
  );
  if (reorder) {
    return (
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragEnd={(event: DragEndEvent) => {
          if (event.over) reorder(String(event.active.id), keys.indexOf(String(event.over.id)));
        }}
      >
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          {list}
        </SortableContext>
      </DndContext>
    );
  }
  return list;
}

function GoalRow({
  position,
  goal,
  open,
  onBringToChat,
  archiveTodo,
  shellByKey,
  focusManager,
  threadRef,
  updateLedger,
  relay,
  onExit,
  order,
}: GoalRowProps) {
  const gt = useGT();
  const ledgerStatus = useLedgerStatus();
  const dismiss = useGuaguaRailStore((state) => state.dismissOrphans);
  const [expanded, setExpanded] = useState(false);
  const animateExit = useStableCallback((node: HTMLLIElement | null) => {
    if (!node || !onExit) return;
    const animation = node.animate(
      [
        { height: node.getBoundingClientRect().height + "px", opacity: 1 },
        { height: "0px", opacity: 0, marginBlock: "0px", borderBottomWidth: "0px" },
      ],
      {
        duration: GUAGUA_EXIT_COLLAPSE_MS,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      },
    );
    animation.onfinish = () => onExit(goal.key);
    return () => {
      animation.onfinish = null;
      animation.cancel();
    };
  });
  const projects = useProjects();
  const shell =
    goal.threads.find((thread) => thread.id === goal.todos[0]?.threadId) ?? goal.threads[0];
  const project =
    splitTodoTitle(goal.title).project ??
    (shell &&
      projects.find((p) => p.environmentId === shell.environmentId && p.id === shell.projectId)
        ?.title);
  const ledger = ledgerOf(goal);
  const request = goal.attention[0];
  const latest =
    request ?? goal.steps.find((step) => !("receipt" in step) || step.receipt.status === "running");
  const label = {
    decision: gt({ context: "work panel" })`Needs your attention`,
    running: gt`Executing`,
    queued: gt`Queued`,
    waiting: gt`Waiting externally`,
    memo: gt({ context: "work panel" })`Memo`,
    done: gt`Completed`,
  }[goal.phase];
  const progress =
    latest && "receipt" in latest && latest.row.item.type === "subagent"
      ? latest.row.item.progress
      : null;
  const workflow = latest && "kind" in latest && latest.kind === "workflow-run" ? latest : null;
  const status = request
    ? request.receipt.status === "failed"
      ? gt`Failed`
      : gt`Needs approval or an answer`
    : (goal.orphans.length ? gt`Stuck` : null) ||
      (goal.phase === "running" ? progress : null) ||
      goal.status ||
      (workflow?.workflowKind === "pr_watch"
        ? gt`Watching CI & reviews…`
        : workflow?.subtitle || workflow?.detail);
  const title =
    shortWorkTitle(goal.title) ||
    shortWorkTitle(goal.threads[0]?.title ?? "") ||
    gt`Background task`;
  const prs = new Set(goal.threads.flatMap((thread) => thread.pullRequests.map((pr) => pr.url)));
  for (const fact of ledger?.facts ?? []) {
    if (fact.kind === "pr" && fact.url) prs.add(fact.url);
  }
  for (const text of [
    goal.title,
    ...goal.steps.map((step) =>
      "receipt" in step
        ? step.evidence
        : step.kind === "workflow-run"
          ? (step.subjectUrl ?? "")
          : "",
    ),
  ]) {
    for (const match of text.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/gi))
      prs.add(match[0]);
  }
  const archiveAction = (entry: WorkGoal["todos"][number]) =>
    archiveTodo && entry.id && entry.revision !== undefined && goal.phase !== "done" ? (
      <ArchiveTodoButton
        key={JSON.stringify([entry.id, entry.revision])}
        input={{ id: entry.id, revision: entry.revision }}
        archive={archiveTodo}
      />
    ) : null;
  const todo = goal.todos[0];
  const direct = goal.phase === "decision";
  const localEnvironment = threadRef.environmentId;
  const shortcutKey = (id: ThreadId, env = localEnvironment) =>
    scopedThreadKey(scopeThreadRef(env, id));
  const shortcuts = new Set<string>();
  const hasShortcut = (id: ThreadId, env = localEnvironment) => shortcuts.has(shortcutKey(id, env));
  for (const { receipt } of direct ? goal.attention : []) {
    if (receipt.childThreadId)
      shortcuts.add(shortcutKey(receipt.childThreadId, receipt.environmentId));
  }
  const fallback = goal.orphans.filter((item) => !hasShortcut(item.threadId, item.environmentId));
  for (const item of fallback) shortcuts.add(shortcutKey(item.threadId, item.environmentId));
  // The latest ledger binding need not be the thread that actually requested approval.
  const approvalThread =
    direct && !goal.attention.some((task) => task.receipt.status === "approval_pending")
      ? goal.todos.find((entry) => entry.ledger?.phase === "approval")?.threadId
      : null;
  const reviewLedger = approvalThread && !hasShortcut(approvalThread);
  if (approvalThread) shortcuts.add(shortcutKey(approvalThread));
  const failures = !ledger ? goal.attention.filter((task) => task.receipt.status === "failed") : [];
  const canIgnore = goal.orphans.length > 0 || failures.length > 0;
  const liveStatus =
    request?.receipt.status === "approval_pending" || goal.orphans.length ? status : null;
  const troubled =
    ledger?.phase === "failed" ||
    ledger?.phase === "bounced" ||
    (ledger?.phase === "promise" && ledger.overdue);
  const framed = direct || expanded;
  const projectLabel = project || gt`No project`;
  const statusLabel = ledger
    ? ledgerStatus(
        ledger,
        liveStatus && ledger.phase !== "question" && ledger.phase !== "approval"
          ? liveStatus
          : undefined,
      )
    : label + (status && status !== label ? " · " + status : "");
  const reason = workBlocker(goal);
  const destination =
    goal.phase !== "done" ? workDestination(goal, localEnvironment, shellByKey) : null;
  const here =
    destination?.threadId === threadRef.threadId && destination.environmentId === localEnvironment;
  const shortcut =
    destination &&
    (!here || (destination.parent && focusManager)) &&
    (destination.parent || !hasShortcut(destination.threadId, destination.environmentId)) ? (
      <Button
        size="micro"
        variant="ghost-muted"
        type="button"
        data-work-destination={destination.threadId}
        onClick={() => {
          if (here) focusManager?.();
          else if (destination.environmentId !== localEnvironment) {
            useRightPanelStore.getState().openLinkedThread(threadRef, {
              viaEnvironmentId: localEnvironment,
              environmentId: destination.environmentId,
              threadId: destination.threadId,
              label: readEnvironment(destination.environmentId)?.label ?? destination.environmentId,
              title: destination.title ?? title,
            });
          } else open(destination.threadId, destination.environmentId, "panel");
        }}
      >
        {destination.parent ? gt`Direct the parent thread` : gt`View execution`}
        <ArrowUpRightIcon />
      </Button>
    ) : null;
  const statusText =
    reason && !statusLabel.includes(reason) && !ledger?.question
      ? statusLabel + " · " + reason
      : statusLabel;
  const chevron = (
    <ChevronRightIcon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
        expanded && "rotate-90",
      )}
    />
  );
  return (
    <li
      ref={onExit ? animateExit : order?.ref}
      style={order?.style}
      inert={!!onExit}
      data-ledger-phase={ledger?.phase}
      data-work-phase={goal.phase}
      data-work-card={framed ? "" : undefined}
      className={cn(
        "min-w-0",
        onExit && "overflow-hidden",
        order?.dragging && "relative z-10 rounded-xl bg-card shadow-md",
        direct
          ? "manager-decision my-1.5 rounded-xl border border-warning/35 bg-card"
          : expanded
            ? "my-1.5 rounded-xl border border-border bg-card dark:border-input dark:bg-message"
            : "border-b border-border/50 last:border-b-0 has-[+[data-work-card]]:border-b-0",
      )}
    >
      <div className="flex">
        {order?.handle ??
          (position && (
            <span
              data-work-order={position}
              className="w-6 shrink-0 pt-2 text-end text-2xs leading-4 font-medium text-muted-foreground tabular-nums"
            >
              {position}
            </span>
          ))}
        <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_auto] gap-y-1">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className={cn(
              "col-span-full row-span-full grid min-w-0 cursor-pointer grid-cols-subgrid grid-rows-subgrid py-2 text-start text-2xs leading-4 wrap-anywhere text-muted-foreground transition-colors focus-visible:outline-ring",
              framed ? "rounded-t-xl hover:bg-foreground/4" : "rounded-lg hover:bg-foreground/5",
            )}
          >
            <span className="col-span-full flex min-w-0 items-start gap-1.5 px-2.5">
              <span
                data-work-title=""
                className="min-w-0 flex-1 text-xs leading-4.5 font-semibold text-foreground"
              >
                {title}
              </span>
              <SharedTooltipTrigger
                label={projectLabel}
                render={
                  <span
                    data-work-project=""
                    className="max-w-1/3 truncate rounded bg-foreground/6 px-1.5 font-medium leading-4.5"
                  />
                }
              >
                {projectLabel}
              </SharedTooltipTrigger>
              <span className="flex h-4.5 items-center">{chevron}</span>
            </span>
            <span className="flex min-w-0 items-start gap-1.5 self-center ps-2.5 pe-1.5">
              <span
                aria-hidden
                className={cn(
                  "mt-1.25 size-1.5 shrink-0 rounded-full",
                  direct || troubled
                    ? "bg-warning"
                    : goal.phase === "done"
                      ? "bg-success"
                      : goal.phase === "running"
                        ? "bg-info"
                        : "bg-muted-foreground",
                )}
              />
              <SharedTooltipTrigger
                label={statusText}
                render={
                  <span data-work-status="" className="line-clamp-2 min-w-0 whitespace-pre-line" />
                }
              >
                {statusText}
              </SharedTooltipTrigger>
            </span>
          </button>
          {(shortcut || order?.toTop || (direct && todo)) && (
            <div className="col-start-2 row-start-2 mb-2 me-1.5 flex items-center self-center">
              {shortcut}
              {order?.toTop && (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  data-work-to-top=""
                  aria-label={gt`Move to top`}
                  title={gt`Move to top`}
                  onClick={order.toTop}
                >
                  <ArrowUpToLineIcon />
                </Button>
              )}
              {direct && todo && (
                <Button
                  size="micro"
                  variant="ghost-muted"
                  onClick={() => onBringToChat(buildManagerTodoQuote(todo))}
                >{gt`Quote`}</Button>
              )}
            </div>
          )}
        </div>
      </div>
      {direct &&
        goal.todos.map(
          (entry) =>
            entry.ledger?.question && (
              <QuestionOptions key={entry.id} todo={entry} update={updateLedger} />
            ),
        )}
      {goal.todos.map(
        (entry) =>
          entry.ledger?.promise &&
          (direct || expanded || entry.ledger.phase === "promise") && (
            <PromiseDetails key={entry.id} todo={entry} update={updateLedger} />
          ),
      )}
      {direct && (goal.attention.length > 0 || fallback.length > 0 || reviewLedger) && (
        <div className={cn("flex flex-wrap gap-1.5 px-2.5", expanded ? "pb-2.5" : "pb-2")}>
          {goal.attention.map((task, index) => (
            <OpenTask
              key={task.id}
              task={task}
              open={open}
              decision
              destination={
                goal.attention.length > 1
                  ? [index + 1, shortWorkTitle(task.title)].filter(Boolean).join(". ")
                  : undefined
              }
            />
          ))}
          {fallback.map((item) => (
            <Button
              key={item.key}
              size="xs"
              variant="decision"
              onClick={() => open(item.threadId, item.environmentId)}
            >
              {item.threadId === approvalThread ? gt`Review request` : gt`Open thread`}
              <ArrowUpRightIcon />
            </Button>
          ))}
          {reviewLedger && (
            <Button size="xs" variant="decision" onClick={() => open(approvalThread)}>
              {gt`Review request`}
              <ArrowUpRightIcon />
            </Button>
          )}
          {canIgnore && (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              data-dismiss-failure={failures[0]?.id}
              onClick={() =>
                dismiss([
                  ...goal.orphans.map((item) => ({
                    key: guaguaOrphanKey(item.environmentId, item.threadId),
                    updatedAt: item.updatedAt,
                  })),
                  ...goal.steps.flatMap((step) =>
                    !ledger && "receipt" in step && step.receipt.status === "failed"
                      ? [{ key: receiptDismissKey(step), updatedAt: String(step.updatedAt) }]
                      : [],
                  ),
                ])
              }
            >{gt`Ignore`}</Button>
          )}
        </div>
      )}
      {expanded && (
        <div className="space-y-2.5 border-t border-border/70 p-2.5 text-2xs leading-relaxed wrap-anywhere select-text">
          <h4 className="font-medium text-muted-foreground">{gt`Original goal`}</h4>
          <p className="whitespace-pre-wrap text-foreground">{goal.title}</p>
          {(ledger?.note ?? goal.status) && (
            <p className="whitespace-pre-wrap text-muted-foreground">
              {ledger?.note ?? goal.status}
            </p>
          )}
          {ledger?.facts.map((fact) =>
            fact.url && fact.kind !== "pr" ? (
              <a
                key={fact.kind + fact.ref}
                className="block text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground"
                target="_blank"
                rel="noreferrer"
                href={fact.url}
              >
                {fact.title || fact.ref}
              </a>
            ) : null,
          )}
          {Array.from(prs).map((url) => (
            <a
              key={url}
              className="block text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground"
              target="_blank"
              rel="noreferrer"
              href={url}
            >
              {url}
            </a>
          ))}
          {goal.todos.map((entry, index) => {
            const showQuote = (!direct || index > 0) && goal.phase !== "done";
            const showOpen =
              entry.threadId &&
              !hasShortcut(entry.threadId) &&
              goal.todos.findIndex((other) => other.threadId === entry.threadId) === index;
            const remove =
              ledger && updateLedger ? (
                <LedgerActions todo={entry} update={updateLedger} />
              ) : ledger ? null : (
                archiveAction(entry)
              );
            if (!showQuote && !showOpen && !remove && goal.todos.length === 1) return null;
            return (
              <div
                key={JSON.stringify([entry.id, index])}
                className="flex flex-wrap items-center gap-1.5"
              >
                {goal.todos.length > 1 && (
                  <p className="w-full whitespace-pre-wrap text-muted-foreground">
                    {[entry.id, entry.title, entry.status].filter(Boolean).join(" · ")}
                  </p>
                )}
                {showQuote && (
                  <Button
                    variant="ghost-muted"
                    size="micro"
                    onClick={() => onBringToChat(buildManagerTodoQuote(entry))}
                  >{gt`Quote`}</Button>
                )}
                {showOpen && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => entry.threadId && open(entry.threadId)}
                  >
                    {gt`Open thread`}
                    <ArrowUpRightIcon />
                  </Button>
                )}
                {remove}
              </div>
            );
          })}
          {goal.threads
            .filter(
              (thread) =>
                thread.lineage.relationshipToParent === "subagent" &&
                !hasShortcut(thread.id) &&
                !goal.steps.some((step) =>
                  "receipt" in step
                    ? step.receipt.childThreadId === thread.id
                    : step.kind === "child-thread" && step.threadId === thread.id,
                ),
            )
            .map((thread) => (
              <button
                key={thread.id}
                type="button"
                className="block w-full cursor-pointer text-start text-muted-foreground hover:text-foreground hover:underline"
                onClick={() => open(thread.id, thread.environmentId)}
              >
                {workLinkLabels(thread.title)} · {thread.latestRun?.status ?? thread.source.status}
              </button>
            ))}
          {(goal.steps.length > 0 || goal.rounds.length > 0) && (
            <h4 className="border-t border-border/70 pt-2.5 font-medium text-muted-foreground">
              {gt`Steps and evidence`}
            </h4>
          )}
          {goal.rounds.map((round) => (
            <div key={round.id} className="space-y-1">
              <p className="whitespace-pre-wrap text-foreground">
                {workLinkLabels(round.title)} {round.status}
              </p>
              {round.threadId && !hasShortcut(round.threadId) && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => round.threadId && open(round.threadId)}
                >{gt`Open thread`}</Button>
              )}
            </div>
          ))}
          {goal.steps.map((step) => {
            if ("receipt" in step) {
              const item = step.row.item;
              return (
                <div key={step.id} className="space-y-1">
                  {item.type === "subagent" && item.prompt && (
                    <p className="whitespace-pre-wrap text-muted-foreground">
                      <strong className="font-medium text-foreground">
                        {gt`Instructions and constraints`}
                      </strong>
                      {"\n"}
                      {item.prompt}
                    </p>
                  )}
                  <ActivityItem
                    task={step}
                    open={open}
                    hideAction={direct || !goal.attention.includes(step)}
                    hasShortcut={
                      !!step.receipt.childThreadId &&
                      hasShortcut(step.receipt.childThreadId, step.receipt.environmentId)
                    }
                  />
                </div>
              );
            }
            return (
              <div key={step.key} className="space-y-1">
                <RelayItem item={step} open={open} review={() => {}} />
                {step.kind === "workflow-run" && relay.stop && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={relay.stopping?.has(step.runId)}
                    onClick={() => relay.stop?.(step.runId)}
                  >{gt`Stop`}</Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </li>
  );
}

function Disclosure({
  label,
  count,
  expanded,
  toggle,
  labelClassName,
  secondary,
  summary,
}: {
  label: string;
  summary?: string;
  count: number | string;
  expanded: boolean;
  toggle: () => void;
  labelClassName?: string;
  secondary?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        "mt-2 flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-start text-2xs hover:bg-foreground/8 focus-visible:outline-ring",
        secondary ? "text-muted-foreground" : "bg-foreground/4",
      )}
      aria-expanded={expanded}
      onClick={toggle}
    >
      <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0", expanded && "rotate-90")} />
      <span
        className={cn(
          "shrink-0 text-(length:--manager-section-label-size) leading-4.5 font-semibold",
          labelClassName,
        )}
      >
        {label}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary}</span>
      <span className="shrink-0 rounded-full bg-foreground/6 px-1.5 font-medium tabular-nums">
        {count}
      </span>
    </button>
  );
}

type WorkRelay = GuaguaRelayViewModel & {
  stop?: (id: string) => void;
  stopping?: ReadonlySet<string>;
};
type WorkProps = {
  focusManager?: (() => void) | undefined;
  tasks: readonly ManagerActivity[];
  onBringToChat: BringToChat;
  open: OpenThread;
  threadRef: ScopedThreadRef;
  inbox: ReactNode;
  radar?: { count: number; list: ReactNode };
  relay: WorkRelay;
  toggle: () => void;
};

const WorkOrder = Schema.Array(Schema.String);

function WorkPanel({
  tasks,
  focusManager,
  open,
  onBringToChat,
  threadRef,
  inbox,
  radar,
  relay,
  pending,
}: WorkProps & { pending: number }) {
  const gt = useGT();
  const key = scopedThreadKey(threadRef);
  const [feishu, setFeishu] = useLocalStorage("t3code:work-feishu:" + key, true, Schema.Boolean);
  const [working, setWorking] = useLocalStorage("t3code:work-working:" + key, true, Schema.Boolean);
  const [waiting, setWaiting] = useLocalStorage("t3code:work-waiting:" + key, true, Schema.Boolean);
  const [linearOpen, setLinearOpen] = useLocalStorage(
    "t3code:work-linear:" + key,
    true,
    Schema.Boolean,
  );
  const [memos, setMemos] = useLocalStorage("t3code:work-memos:" + key, false, Schema.Boolean);
  const [recent, setRecent] = useLocalStorage("t3code:work-recent:" + key, true, Schema.Boolean);
  const [seenAt, setSeenAt] = useLocalStorage("t3code:work-waiting-seen:" + key, "", Schema.String);
  const [log, setLog] = useState(false);
  const [limit, setLimit] = useState(20);
  const contentRef = useRef<HTMLDivElement>(null);
  const query = useEnvironmentQuery(
    serverEnvironment.managerTodos({ environmentId: threadRef.environmentId, input: {} }),
  );
  const canArchive = useAtomValue(
    serverEnvironment.archiveManagerTodo.permissionAtom(threadRef.environmentId),
  );
  const archiveCommand = useAtomCommand(serverEnvironment.archiveManagerTodo, {
    reportFailure: false,
  });
  const canUpdate = useAtomValue(
    serverEnvironment.updateManagerLedger.permissionAtom(threadRef.environmentId),
  );
  const ledgerCommand = useAtomCommand(serverEnvironment.updateManagerLedger, {
    reportFailure: false,
  });
  // Shows the order just asked for until the feed reaches the revision that contains it.
  const [moved, setMoved] = useState<{
    ids: readonly string[];
    settledAt: number | null;
  } | null>(null);
  const orderWrites = useRef({ next: null as readonly string[] | null, busy: false, revision: 0 });
  const dismissed = useGuaguaRailStore((state) => state.dismissedOrphansByKey);
  const [removed, setRemoved] = useState<ReadonlySet<WorkGoal["todos"][number]>>(new Set());
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(
    workspace ? scopeProjectRef(threadRef.environmentId, workspace.projectId) : null,
  );
  const root = project?.workspaceRoot ?? "";
  const enabled =
    /[/\\]\.z3-code-dot[/\\]?$/.test(root) && query.data?.items != null && !query.error;
  const archive = useProjectFileQuery(threadRef.environmentId, root, "memory/DONE_LOG.md", enabled);
  const refreshArchive = useStableCallback(archive.refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidate the separate host archive query when the live ledger emits, including reconnects
  useEffect(() => {
    if (enabled && query.dataUpdatedAt > 0) refreshArchive();
  }, [enabled, query.dataUpdatedAt, refreshArchive]);
  const shells = useQuietThreadShells();
  const now = new Date(useNowMinute() + ":00Z");
  const completed = readCompletedGoals(
    enabled && !archive.error ? (archive.data?.contents ?? "") : "",
    localWorkWeek(now),
  );
  const dismissOrphan = useGuaguaRailStore((state) => state.dismissOrphan);
  const groups = projectWork({
    managerThreadId: threadRef.threadId,
    environmentId: threadRef.environmentId,
    todos: query.data?.items?.filter((item) => !removed.has(item)) ?? [],
    archive: completed,
    tasks,
    working: relay.working,
    orphans: relay.needs.filter((item) => item.kind === "orphan-child"),
    shells,
    dismissed,
  });
  const orderRevision = query.data?.orderRevision;
  if (moved && moved.settledAt !== null && (orderRevision ?? 0) >= moved.settledAt) setMoved(null);
  // The server orders ledger IDs only. Keep manually placed standalone rows
  // in local slots, and append newly observed work after the existing tail.
  const [slots, setSlots] = useLocalStorage("t3code:work-order:" + key, [], WorkOrder);
  const [tail, setTail] = useState<readonly string[]>([]);
  const active = orderedWork(
    groups.active.map((goal) => (goal.executionKey ? { ...goal, key: goal.executionKey } : goal)),
    slots,
    tail,
    moved?.ids,
  );
  const nextTail = active.filter((goal) => !ledgerOf(goal)).map((goal) => goal.key);
  if (nextTail.length !== tail.length || nextTail.some((id, index) => id !== tail[index]))
    setTail(nextTail);
  const linear = query.data?.linear ?? [];
  const notes = query.data?.feishuNotes ?? [];
  const urgentLinear = linear.filter((item) => item.urgent);
  const feishuCount = (radar?.count ?? 0) + notes.length;
  const changed = groups.waiting.filter(
    (goal) => (ledgerOf(goal)?.changedAt ?? "") > seenAt,
  ).length;
  const request = useGuaguaRailStore((state) =>
    state.sectionRequest?.threadKey === key ? state.sectionRequest : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the sidebar navigation only after the requested panel has mounted
  useEffect(() => {
    if (!request || !contentRef.current) return;
    // Route entry restores the composer in a passive effect. Focus the section after that
    // restoration, and cancel the jump if the route changes in the meantime.
    const frame = requestAnimationFrame(() => {
      const container = contentRef.current;
      if (!container || useGuaguaRailStore.getState().sectionRequest !== request) return;
      const section = container.querySelector<HTMLElement>(
        `[data-manager-todos="${request.section === "decision" ? "waiting" : request.section}"]`,
      );
      if (section) {
        section.tabIndex = -1;
        section.focus({ preventScroll: true });
        section.scrollIntoView({ block: "start", inline: "nearest" });
      } else container.scrollTop = 0;
      useGuaguaRailStore.setState({ sectionRequest: null });
    });
    return () => cancelAnimationFrame(frame);
  }, [request]);
  const archiveTodo: ArchiveTodo = async (input) => {
    const entry = query.data?.items?.find(
      (item) => item.id === input.id && item.revision === input.revision,
    );
    if (!entry) return;
    const result = await archiveCommand({ environmentId: threadRef.environmentId, input });
    if (result._tag === "Success" && result.value === "archived") {
      // Only hide the exact acknowledged snapshot until the filesystem subscription catches up.
      setRemoved(
        (previous) =>
          new Set([...previous, entry].filter((item) => query.data?.items?.includes(item))),
      );
      if (enabled) refreshArchive();
    } else {
      toastManager.add({
        type: "error",
        title:
          result._tag === "Success" && result.value === "stale"
            ? gt`To-do changed. Check the refreshed list.`
            : gt`Could not archive this to-do`,
      });
    }
    query.refresh();
  };
  const writeLedger = async (input: Parameters<NonNullable<UpdateLedger>>[0]) => {
    const result = await ledgerCommand({ environmentId: threadRef.environmentId, input });
    const status = result._tag === "Success" ? result.value.status : "unavailable";
    // Answer feedback and retry live with the question on both surfaces.
    if (input.action === "answer") {
      if (status === "stale") query.refresh();
    } else if (status !== "ok") {
      toastManager.add({
        type: "error",
        title:
          status === "stale"
            ? gt`This changed meanwhile. Check the refreshed list.`
            : status === "blocked"
              ? gt`Answer the open question first`
              : gt`Could not update the task list`,
      });
      query.refresh();
    }
    if (enabled) refreshArchive();
    return result._tag === "Success" ? result.value : null;
  };
  // Quick moves in a row each build on the one before, so they go out one after another.
  const writeOrder = useStableCallback(async (ids: readonly string[], feedRevision: number) => {
    const writes = orderWrites.current;
    writes.next = ids;
    if (writes.busy) return;
    writes.busy = true;
    while (writes.next) {
      const wanted = writes.next;
      writes.next = null;
      const revision = Math.max(writes.revision, feedRevision);
      const result = await writeLedger({ action: "reorder", ids: wanted, orderRevision: revision });
      if (result?.status !== "ok") {
        writes.next = null;
        setMoved(null);
      } else {
        const settledAt = result.orderRevision ?? revision + 1;
        writes.revision = settledAt;
        if (!writes.next) setMoved((current) => current && { ...current, settledAt });
      }
    }
    writes.busy = false;
  });
  const updateLedger: UpdateLedger =
    canUpdate && !query.error && orderRevision !== undefined ? writeLedger : null;
  const reorder =
    updateLedger && orderRevision !== undefined
      ? (id: string, to: number) => {
          const order = movedOrder(
            active.map((goal) => goal.key),
            id,
            to,
          );
          if (!order) return;
          const ledgerIds = active.filter(ledgerOf).map((goal) => goal.key);
          const tracked = new Set(ledgerIds);
          const ids = order.filter((key) => tracked.has(key));
          if (order.length !== ids.length) {
            // Leave the untouched tail free to follow future ledger additions.
            const lastPlaced = order.findLastIndex(
              (key) => tracked.has(key) || key === id || slots.includes(key),
            );
            setSlots(order.slice(0, lastPlaced + 1).map((key) => (tracked.has(key) ? "" : key)));
          }
          if (ids.every((key, index) => key === ledgerIds[index])) return;
          setMoved({ ids, settledAt: null });
          void writeOrder(ids, orderRevision);
        }
      : undefined;
  const toggleWaiting = () => {
    setSeenAt(new Date().toISOString());
    setWaiting(!waiting);
  };
  const listed = new Set<string>();
  for (const goal of [
    ...active,
    ...groups.decisions,
    ...groups.waiting,
    ...groups.memos,
    ...groups.done,
  ]) {
    listed.add(goal.key);
    if (goal.executionKey) listed.add(goal.executionKey);
    for (const step of goal.steps) listed.add(stepKey(step, threadRef.environmentId));
  }
  const actions = {
    listed,
    shellByKey: new Map(
      shells.map((shell) => [JSON.stringify([shell.environmentId, shell.id]), shell]),
    ),
    focusManager,
    threadRef,
    relay,
    open,
    onBringToChat,
    archiveTodo: canArchive && !query.error ? archiveTodo : null,
    updateLedger,
  };
  const rows = (items: WorkGoal[]) => <GoalList items={items} {...actions} />;
  const today = now.toDateString();
  const auditItems = [...relay.working, ...(relay.results ?? [])].filter((item) => {
    if (item.kind !== "child-thread") return true;
    const run = shells.find(
      (shell) => shell.id === item.threadId && shell.environmentId === item.environmentId,
    )?.latestRun;
    return !tasks.some(
      ({ receipt }) =>
        receipt.childThreadId === item.threadId &&
        (receipt.environmentId ?? threadRef.environmentId) === item.environmentId &&
        run &&
        (receipt.resultRunId ?? receipt.requestedRunId) === run.runId,
    );
  });
  const ops = groupOps(tasks, today, (task) => ({
    source: opsSource(task.receipt, task.title),
    state: opsState(task.receipt),
    timestamp: task.updatedAt,
    environmentId: task.receipt.environmentId ?? threadRef.environmentId,
  }));
  const entries: WorkStep[] = log
    ? [...ops.pinned, ...ops.other, ...auditItems].sort((a, b) => stepTime(b) - stepTime(a))
    : [];
  const page = entries.slice(0, limit);
  // Some internal failures have no shell. Show them once, even when their task is folded.
  const represented = new Set(
    [...groups.decisions, ...active, ...groups.waiting, ...groups.memos].flatMap((goal) => [
      ...goal.attention,
      ...goal.steps.filter((step) => "receipt" in step && step.receipt.status === "running"),
    ]),
  );
  const standaloneOps = ops.pinned.filter(
    (task) =>
      opsSource(task.receipt, task.title) !== null &&
      !represented.has(task) &&
      dismissed[receiptDismissKey(task)] !== String(task.updatedAt),
  );

  const requests = standaloneOps.filter((task) => needsAttention(task.receipt));
  const decisionCount = pending + groups.decisions.length + groups.orphans.length + requests.length;
  const waitingCount = decisionCount + groups.waiting.length;
  const receiptRow = (task: ManagerActivity) => (
    <li key={task.id}>
      <ActivityItem task={task} open={open} />
    </li>
  );
  return (
    <aside
      data-manager-activity=""
      aria-label={gt`Work`}
      className="glass-backdrop flex min-h-0 min-w-0 flex-col overflow-hidden bg-sidebar/60"
    >
      <div
        ref={contentRef}
        className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-6 wrap-anywhere [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {feishuCount > 0 && (
          <section data-manager-radar="">
            <Disclosure
              label={gt`Feishu messages`}
              labelClassName="text-info-foreground"
              count={feishuCount}
              expanded={feishu}
              toggle={() => setFeishu(!feishu)}
            />
            {feishu && (
              <>
                {radar?.list}
                {notes.length > 0 && <FeishuNotes notes={notes} update={updateLedger} />}
              </>
            )}
          </section>
        )}
        <section data-manager-todos="working">
          <Disclosure
            label={gt`In progress`}
            labelClassName="text-success-foreground"
            count={active.length}
            expanded={working}
            toggle={() => setWorking(!working)}
          />
          {working && (
            <>
              {query.error || query.data?.items === null ? (
                <div className="flex items-center justify-between py-2 text-2xs text-muted-foreground">
                  {gt`To-do list unavailable`}
                  <Button size="xs" variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
                </div>
              ) : (
                !query.data && <p className="py-2 text-xs text-muted-foreground">{gt`Loading…`}</p>
              )}
              <GoalList numbered items={active} {...actions} {...(reorder ? { reorder } : {})} />
              {(tasks.length > 0 || auditItems.length > 0) && (
                <div data-work-log="" className="mt-1.5 grid min-w-0 grid-cols-1">
                  <button
                    type="button"
                    className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-foreground/6 bg-foreground/3 px-2.5 py-1.5 text-start text-xs leading-4 font-medium text-muted-foreground transition-colors hover:border-foreground/10 hover:bg-foreground/6 hover:text-foreground focus-visible:outline-ring active:bg-foreground/8"
                    aria-expanded={log}
                    onClick={() => setLog(!log)}
                  >
                    <Clock3Icon aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">{gt`Activity log`}</span>
                    <span className="shrink-0 tabular-nums">
                      · {tasks.length + auditItems.length}
                    </span>
                    <ChevronRightIcon
                      aria-hidden
                      className={cn("ms-auto size-3.5 shrink-0", log && "rotate-90")}
                    />
                  </button>
                  {log &&
                    ops.groups.map((group) => (
                      <GuaguaOpsGroup
                        key={JSON.stringify([group.environmentId, group.source])}
                        group={group}
                        render={receiptRow}
                      />
                    ))}
                  {log &&
                    [true, false].map((current) => {
                      const group = page.filter(
                        (step) => (new Date(stepTime(step)).toDateString() === today) === current,
                      );
                      return group.length ? (
                        <div key={String(current)}>
                          <h3 className="mt-4 mb-1 text-2xs font-medium text-muted-foreground">
                            {current ? gt`Today` : gt`Earlier`}
                          </h3>
                          <ul className="divide-y divide-border/50">
                            {group.map((step) => (
                              <li key={"receipt" in step ? step.id : step.key}>
                                {"receipt" in step ? (
                                  <ActivityItem task={step} open={open} />
                                ) : (
                                  <RelayItem
                                    item={step}
                                    open={open}
                                    review={() =>
                                      contentRef.current
                                        ?.querySelector("[data-manager-radar]")
                                        ?.scrollIntoView({ block: "start" })
                                    }
                                  />
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null;
                    })}
                  {entries.length > limit && (
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => setLimit(limit + 20)}
                    >{gt`Show more`}</Button>
                  )}
                </div>
              )}
            </>
          )}
        </section>
        <section data-manager-todos="waiting">
          <Disclosure
            label={gt({ context: "work panel section" })`Waiting`}
            labelClassName="text-(--manager-waiting-foreground)"
            summary={decisionCount ? gt`${{ count: decisionCount }} need your input` : ""}
            count={changed ? gt`${{ count: waitingCount }} · ${{ changed }} updated` : waitingCount}
            expanded={waiting}
            toggle={toggleWaiting}
          />
          {waiting && (
            <>
              {inbox}
              {groups.orphans.map((item) => (
                <OrphanChildRow
                  key={item.key}
                  item={item}
                  leaving={false}
                  onOpenThread={open}
                  onDismiss={(entry) =>
                    dismissOrphan(
                      guaguaOrphanKey(entry.environmentId, entry.threadId),
                      entry.updatedAt,
                    )
                  }
                />
              ))}
              {requests.length > 0 && <ul>{requests.map(receiptRow)}</ul>}
              {rows(groups.decisions)}
              {decisionCount > 0 && groups.waiting.length > 0 && (
                <div className="mx-2.5 mt-2 flex items-center gap-2 border-t border-border/60 pt-2 text-2xs text-muted-foreground">
                  {gt`Waiting on others`}
                  <span className="tabular-nums">{groups.waiting.length}</span>
                </div>
              )}
              {rows(groups.waiting)}
            </>
          )}
        </section>
        <section data-manager-linear="">
          <Disclosure
            label={gt`Linear updates`}
            count={
              urgentLinear.length
                ? gt`${{ count: linear.length }} · ${{ urgent: urgentLinear.length }} urgent`
                : linear.length
            }
            expanded={linearOpen}
            toggle={() => setLinearOpen(!linearOpen)}
          />
          {linearOpen && linear.length > 0 && (
            <ul>
              {linear.map((item) => (
                <LinearRow
                  key={item.key}
                  item={item}
                  update={updateLedger}
                  onBringToChat={onBringToChat}
                />
              ))}
            </ul>
          )}
        </section>
        <section data-manager-todos="memo">
          <Disclosure
            secondary
            label={gt({ context: "work panel section" })`Memos`}
            count={groups.memos.length}
            expanded={memos}
            toggle={() => setMemos(!memos)}
          />
          {memos && rows(groups.memos)}
        </section>
        <section data-work-results="">
          <Disclosure
            secondary
            label={gt`Completed`}
            labelClassName="text-(--manager-outcomes-foreground)"
            count={groups.done.length}
            expanded={recent}
            toggle={() => setRecent(!recent)}
          />
          {recent && (
            <>
              {enabled && (archive.error || archive.data?.truncated) && (
                <div className="flex items-center justify-between py-2 text-2xs">
                  {gt`History incomplete`}
                  <Button size="xs" variant="outline" onClick={archive.refresh}>{gt`Retry`}</Button>
                </div>
              )}
              {rows(groups.done)}
            </>
          )}
        </section>
      </div>
    </aside>
  );
}

export function GuaguaActivity(
  props: WorkProps &
    (
      | { visible: true; attention?: never }
      | { visible: boolean; attention: ReturnType<typeof managerAttention> }
    ),
) {
  const gt = useGT();
  const { relay, toggle, visible: shown } = props;
  // The same subscription the panel uses. A question must stay visible while the panel is closed.
  const todos = useEnvironmentQuery(
    serverEnvironment.managerTodos({ environmentId: props.threadRef.environmentId, input: {} }),
  );
  const canAnswer = useAtomValue(
    serverEnvironment.updateManagerLedger.permissionAtom(props.threadRef.environmentId),
  );
  const answer = useAtomCommand(serverEnvironment.updateManagerLedger, { reportFailure: false });
  const update: UpdateLedger =
    canAnswer && !todos.error && todos.data?.orderRevision !== undefined
      ? async (input) => {
          const result = await answer({ environmentId: props.threadRef.environmentId, input });
          if (result._tag === "Success" && result.value.status === "stale") todos.refresh();
          return result._tag === "Success" ? result.value : null;
        }
      : null;
  const { pending, outstanding, firstDecision, questionTodo } =
    props.attention ?? managerAttention(relay);
  return (
    <LedgerAnswers
      key={props.threadRef.environmentId}
      items={todos.data?.items ?? undefined}
      // Live streams stay pending even after a successful emission.
      updatedAt={todos.isSuccess ? todos.dataUpdatedAt : 0}
      refresh={todos.refresh}
    >
      {!shown && outstanding > 0 && (
        <button
          type="button"
          data-manager-pending=""
          className="manager-decision order-first mx-auto my-2 flex w-[calc(100%-1.5rem)] max-w-(--chat-content-max-width) shrink-0 cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-start text-xs focus-visible:outline-ring"
          onClick={toggle}
        >
          <CircleAlertIcon className="size-4 shrink-0 text-warning-foreground" aria-hidden />
          <span className="shrink-0 font-medium text-warning-foreground">
            {gt({ context: "manager activity status" })`Needs attention`} · {outstanding}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {workLinkLabels(firstDecision?.title ?? "") || gt`Background task`}
          </span>
          <span className="shrink-0">{gt`Review request`}</span>
        </button>
      )}
      {!shown && questionTodo && (
        <div
          data-manager-question=""
          className="order-first mx-auto mb-2 max-h-[40dvh] w-[calc(100%-1.5rem)] max-w-(--chat-content-max-width) shrink-0 overflow-y-auto rounded-xl border border-border bg-card"
        >
          <p className="mx-2.5 pt-2 text-xs font-medium wrap-anywhere">
            {questionTodo.id} · {questionTodo.title}
          </p>
          <QuestionOptions standalone todo={questionTodo} update={update} />
        </div>
      )}
      {shown && (
        <button
          type="button"
          data-manager-backdrop=""
          aria-label={gt`Collapse background activity`}
          tabIndex={-1}
          onClick={toggle}
          className="bg-background/60"
        />
      )}
      {shown && <WorkPanel key={scopedThreadKey(props.threadRef)} {...props} pending={pending} />}
    </LedgerAnswers>
  );
}
