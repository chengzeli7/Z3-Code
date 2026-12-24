import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import { useAtomValue } from "@effect/atom-react";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { GUAGUA_EXIT_COLLAPSE_MS } from "./guaguaCardExit.logic";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  useProject,
  useProjects,
  useQuietThreadShells,
  useThreadWorkspace,
} from "../../state/entities";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import {
  projectWork,
  shortWorkTitle,
  readCompletedGoals,
  stepTime,
  type WorkGoal,
  type WorkStep,
} from "./guaguaWork";
import type { ManagerCompletionReceipt, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  ChevronRightIcon,
  CheckIcon,
  CircleAlertIcon,
  Clock3Icon,
  XIcon,
  ArrowUpRightIcon,
} from "lucide-react";
import { useRef, useState, useEffect, type ReactNode } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ManagerStatusPill } from "./ManagerStatusPill";
import {
  activitySummary,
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

function OpenTask({ task, open }: { task: ManagerActivity; open: OpenThread }) {
  const gt = useGT();
  const { childThreadId, environmentId, status } = task.receipt;
  if (!childThreadId) return null;
  return (
    <Button size="xs" variant="outline" onClick={() => open(childThreadId, environmentId)}>
      {status === "approval_pending" ? gt`Review request` : gt`Open thread`}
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

export function ManagerReceipt({ task, open }: { task: ManagerActivity; open: OpenThread }) {
  const { status } = task.receipt;
  const label = useStatusLabel(status);
  const [expanded, setExpanded] = useState(false);
  const decision = needsAttention(task.receipt);
  const title = activitySummary(task.title);
  return (
    <ManagerStatusPill
      data-manager-receipt={status}
      tone={
        decision ? "warning" : status === "completed" || status === "running" ? "success" : "muted"
      }
      summary={!decision && title ? label + " · " + title : label}
      expanded={expanded}
      onToggle={() => setExpanded(!expanded)}
    >
      {decision && <p className="leading-relaxed wrap-anywhere">{title || task.evidence}</p>}
      {expanded && <Evidence task={task} />}
      {(decision || expanded) && <OpenTask task={task} open={open} />}
    </ManagerStatusPill>
  );
}

function ActivityItem({ task, open }: { task: ManagerActivity; open: OpenThread }) {
  const gt = useGT();
  const label = useStatusLabel(task.receipt.status);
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
      {childThreadId ? (
        <button
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-foreground/12"
          type="button"
          aria-label={gt`Open thread` + " · " + task.title}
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
            <span className="block truncate text-xs leading-4.5 font-medium">
              {activitySummary(task.title) || gt`Background task`}
            </span>
            <span className="mt-0.5 line-clamp-2 text-2xs text-muted-foreground wrap-anywhere">
              <span
                className={cn(
                  attention ? "text-warning-foreground" : running && "text-success-foreground",
                )}
              >
                {label}
              </span>
              {task.row.item.type === "subagent" && task.evidence && task.title !== task.evidence
                ? " · " + activitySummary(task.evidence.slice(0, 240))
                : ""}
            </span>
          </summary>
          {expanded && <Evidence task={task} />}
          {expanded && !attention && <OpenTask task={task} open={open} />}
        </details>
        {attention && task.receipt.childThreadId && (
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
          {workLinkLabels(item.title ?? "") || gt`Background task`}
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
type GoalActions = Pick<WorkProps, "relay" | "open" | "onBringToChat"> & {
  archiveTodo: ArchiveTodo | null;
};

function ArchiveTodoButton({
  input,
  archive,
  compact,
}: {
  input: ArchiveInput;
  archive: ArchiveTodo;
  compact: boolean;
}) {
  const gt = useGT();
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = armed ? gt`Confirm removal` : gt`Remove from to-dos`;
  return (
    <Button
      type="button"
      variant={armed ? "outline" : "ghost-muted"}
      size={compact && !armed ? "icon-xs" : "micro"}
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
      {compact && !armed ? <ArchiveIcon aria-hidden /> : label}
    </Button>
  );
}

function GoalList({
  items,
  decision,
  ...actions
}: GoalActions & {
  items: WorkGoal[];
  decision?: { count: number; inbox: ReactNode };
}) {
  const gt = useGT();
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [snapshot, setSnapshot] = useState({ items, displayed: items });
  const live = new Set(items.map((item) => item.key));
  // Keep removed keys in their previous slots until their own animation finishes.
  // Reappearing keys immediately reclaim their mounted row and its disclosure state.
  if (items !== snapshot.items || (reduced && snapshot.displayed.length !== items.length)) {
    const displayed = items.slice();
    if (!reduced) {
      snapshot.displayed.forEach((item, index) => {
        if (!live.has(item.key)) displayed.splice(index, 0, item);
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
  const list = (
    <ul>
      {snapshot.displayed.map((goal) => (
        <GoalRow
          key={goal.key}
          goal={goal}
          {...actions}
          onExit={live.has(goal.key) ? null : finish}
        />
      ))}
    </ul>
  );
  if (!decision) return list;
  if (!decision.count && !snapshot.displayed.length) return decision.inbox;
  return (
    <section data-manager-todos="decision">
      <h3
        className={cn(
          "flex items-center justify-between overflow-hidden px-2 text-2xs font-medium text-warning-foreground tabular-nums transition-[height,margin,opacity] duration-200 ease-out motion-reduce:transition-none",
          decision.count ? "mt-2 h-7" : "h-0 opacity-0",
        )}
      >
        {gt({ context: "work panel" })`Needs your attention`}
        <span>{decision.count}</span>
      </h3>
      {decision.inbox}
      {list}
    </section>
  );
}

function GoalRow({
  goal,
  open,
  onBringToChat,
  archiveTodo,
  relay,
  onExit,
}: GoalActions & {
  goal: WorkGoal;
  onExit: ((key: string) => void) | null;
}) {
  const gt = useGT();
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
  const shell = goal.threads[0];
  const project =
    splitTodoTitle(goal.title).project ??
    (shell &&
      projects.find((p) => p.environmentId === shell.environmentId && p.id === shell.projectId)
        ?.title);
  const request = goal.steps.find((step) => "receipt" in step && needsAttention(step.receipt));
  const latest =
    request ?? goal.steps.find((step) => !("receipt" in step) || step.receipt.status === "running");
  const label = {
    decision: gt({ context: "work panel" })`Needs your attention`,
    running: gt`Executing`,
    queued: gt`Queued`,
    waiting: gt`Waiting externally`,
    done: gt`Completed`,
  }[goal.phase];
  const progress =
    latest && "receipt" in latest && latest.row.item.type === "subagent"
      ? latest.row.item.progress
      : null;
  const workflow = latest && "kind" in latest && latest.kind === "workflow-run" ? latest : null;
  const status =
    request && "receipt" in request
      ? request.receipt.status === "failed"
        ? gt`Failed`
        : gt`Needs approval or an answer`
      : (goal.phase === "running" ? progress : null) ||
        goal.status ||
        (workflow?.workflowKind === "pr_watch"
          ? gt`Watching CI & reviews…`
          : workflow?.subtitle || workflow?.detail);
  const title =
    shortWorkTitle(goal.title) ||
    shortWorkTitle(goal.threads[0]?.title ?? "") ||
    gt`Background task`;
  const prs = new Set(goal.threads.flatMap((thread) => thread.pullRequests.map((pr) => pr.url)));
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
  const archiveAction = (entry: WorkGoal["todos"][number], compact: boolean) =>
    archiveTodo && entry.id && entry.revision !== undefined && goal.phase !== "done" ? (
      <ArchiveTodoButton
        key={JSON.stringify([entry.id, entry.revision])}
        input={{ id: entry.id, revision: entry.revision }}
        archive={archiveTodo}
        compact={compact}
      />
    ) : null;
  const todo = goal.todos[0];
  const direct = goal.phase === "decision";
  const framed = direct || expanded;
  const innerDividerClass = direct ? "border-warning/20" : "border-border/70";
  return (
    <li
      ref={onExit ? animateExit : undefined}
      inert={!!onExit}
      data-work-phase={goal.phase}
      data-work-card={framed ? "" : undefined}
      className={cn(
        "min-w-0",
        onExit && "overflow-hidden",
        direct
          ? "manager-decision my-1.5 rounded-xl"
          : expanded
            ? "my-1.5 rounded-xl border border-border bg-card dark:border-input dark:bg-message"
            : "border-b border-border/50 last:border-b-0 has-[+[data-work-card]]:border-b-0",
      )}
    >
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start focus-visible:outline-ring",
            expanded
              ? cn(
                  "px-3 py-2.5 hover:bg-foreground/4",
                  direct && todo ? "rounded-ss-xl" : "rounded-t-xl",
                )
              : "rounded-lg px-2 py-2 hover:bg-foreground/5",
          )}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-1 text-2xs leading-4 wrap-anywhere text-muted-foreground">
            <span data-work-project="">{project || gt`No project`}</span>
            <span data-work-title="" className="text-xs leading-4.5 font-semibold text-foreground">
              {title}
            </span>
            <span className="mt-0.5 flex items-start gap-1.5">
              <span
                aria-hidden
                className={cn(
                  "mt-1.25 size-1.5 shrink-0 rounded-full",
                  direct
                    ? "bg-warning"
                    : goal.phase === "done"
                      ? "bg-success"
                      : goal.phase === "running"
                        ? "bg-info"
                        : "bg-muted-foreground",
                )}
              />
              <span data-work-status="" className="min-w-0 whitespace-pre-line">
                {label}
                {status && status !== label ? " · " + status : ""}
              </span>
            </span>
          </span>
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
        </button>
        {direct && todo && (
          <div className={cn(expanded ? "pe-2" : "pe-1")}>
            <Button
              size="micro"
              variant="ghost-muted"
              onClick={() => onBringToChat(buildManagerTodoQuote(todo))}
            >{gt`Quote`}</Button>
          </div>
        )}
        {!expanded && goal.todos.length === 1 && todo && archiveAction(todo, true)}
      </div>
      {direct &&
        goal.steps.map((step) =>
          "receipt" in step && needsAttention(step.receipt) && step.receipt.childThreadId ? (
            <div key={step.id} className={cn(expanded ? "px-3 pb-2.5" : "px-2 pb-2")}>
              <OpenTask task={step} open={open} />
            </div>
          ) : null,
        )}
      {expanded && (
        <div
          className={cn(
            "space-y-2.5 border-t px-3 py-2.5 text-2xs leading-relaxed wrap-anywhere select-text",
            innerDividerClass,
          )}
        >
          <h4 className="font-medium text-muted-foreground">{gt`Original goal`}</h4>
          <p className="whitespace-pre-wrap text-foreground">{goal.title}</p>
          {goal.todos.slice(1).map((entry) => (
            <p
              key={entry.threadId ?? entry.title}
              className="whitespace-pre-wrap text-muted-foreground"
            >
              {entry.title} · {entry.status}
            </p>
          ))}
          {goal.status && <p className="text-muted-foreground">{goal.status}</p>}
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
            const showQuote = !direct && goal.phase !== "done";
            const remove = archiveAction(entry, false);
            if (!showQuote && !entry.threadId && !remove) return null;
            return (
              <div
                key={JSON.stringify([entry.id, index])}
                className="flex flex-wrap items-center gap-1.5"
              >
                {showQuote && (
                  <Button
                    variant="ghost-muted"
                    size="micro"
                    onClick={() => onBringToChat(buildManagerTodoQuote(entry))}
                  >{gt`Quote`}</Button>
                )}
                {entry.threadId && (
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
            <h4
              className={cn("border-t pt-2.5 font-medium text-muted-foreground", innerDividerClass)}
            >
              {gt`Steps and evidence`}
            </h4>
          )}
          {goal.rounds.map((round) => (
            <div key={round.id} className="space-y-1">
              <p className="whitespace-pre-wrap text-foreground">
                {workLinkLabels(round.title)} {round.status}
              </p>
              {round.threadId && (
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
                  <ActivityItem task={step} open={open} />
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
  hint,
  secondary,
}: {
  label: string;
  count: number;
  expanded: boolean;
  toggle: () => void;
  hint?: string | undefined;
  secondary?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn(
        "mt-2 flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-2 text-start text-2xs hover:bg-foreground/8 focus-visible:outline-ring",
        secondary ? "text-muted-foreground" : "bg-foreground/4",
      )}
      aria-expanded={expanded}
      onClick={toggle}
    >
      <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0", expanded && "rotate-90")} />
      <span className="shrink-0 font-medium">{label}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{!expanded && hint}</span>
      <span className="tabular-nums">{count}</span>
    </button>
  );
}

type WorkRelay = GuaguaRelayViewModel & {
  stop?: (id: string) => void;
  stopping?: ReadonlySet<string>;
};
type WorkProps = {
  tasks: readonly ManagerActivity[];
  onBringToChat: BringToChat;
  open: OpenThread;
  threadRef: ScopedThreadRef;
  inbox: ReactNode;
  relay: WorkRelay;
  toggle: () => void;
};

function WorkPanel({
  tasks,
  open,
  onBringToChat,
  threadRef,
  inbox,
  relay,
  pending,
}: WorkProps & { pending: number }) {
  const gt = useGT();
  const key = scopedThreadKey(threadRef);
  const [waiting, setWaiting] = useLocalStorage(
    "t3code:work-waiting:" + key,
    false,
    Schema.Boolean,
  );
  const [recent, setRecent] = useLocalStorage("t3code:work-recent:" + key, false, Schema.Boolean);
  const [history, setHistory] = useState(false);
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
  const completed = readCompletedGoals(
    enabled && !archive.error ? (archive.data?.contents ?? "") : "",
  );
  const groups = projectWork({
    environmentId: threadRef.environmentId,
    todos: query.data?.items?.filter((item) => !removed.has(item)) ?? [],
    archive: completed,
    tasks,
    working: relay.working,
    shells,
  });
  const decisionCount = pending + groups.decisions.length;
  const outcomes = groups.done.slice(0, 5);
  const past = groups.done.slice(recent ? outcomes.length : 0);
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
  const actions = {
    relay,
    open,
    onBringToChat,
    archiveTodo: canArchive && !query.error ? archiveTodo : null,
  };
  const rows = (items: WorkGoal[]) => <GoalList items={items} {...actions} />;
  const today = new Date(useNowMinute(log) + "Z").toDateString();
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
  const entries: WorkStep[] = log
    ? [...tasks, ...auditItems].sort((a, b) => stepTime(b) - stepTime(a))
    : [];
  const page = entries.slice(0, limit);
  const reasons = [
    ...new Set(
      groups.waiting.map(
        (goal) =>
          goal.status?.split("\n", 1)[0]?.trim() ||
          (goal.steps.some(
            (step) =>
              "kind" in step && step.kind === "workflow-run" && step.workflowKind === "pr_watch",
          )
            ? gt`Watching CI & reviews…`
            : gt`Waiting for an update`),
      ),
    ),
  ].join(" · ");
  return (
    <aside
      data-manager-activity=""
      aria-label={gt`Work`}
      className="glass-backdrop flex min-h-0 min-w-0 flex-col overflow-hidden bg-sidebar/60"
    >
      <div
        ref={contentRef}
        className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-6 wrap-anywhere"
      >
        <GoalList
          items={groups.decisions}
          decision={{ count: decisionCount, inbox }}
          {...actions}
        />
        {query.error || query.data?.items === null ? (
          <div className="flex items-center justify-between py-2 text-2xs text-muted-foreground">
            {gt`To-do list unavailable`}
            <Button size="xs" variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
          </div>
        ) : (
          !query.data && <p className="py-2 text-xs text-muted-foreground">{gt`Loading…`}</p>
        )}
        <section data-manager-todos="working">
          <h3 className="mt-2 flex min-h-7 items-center justify-between px-2 text-2xs font-medium tabular-nums">
            {gt`In progress`}
            <span>{groups.active.length}</span>
          </h3>
          {rows(groups.active)}
        </section>
        <section data-manager-todos="waiting">
          <Disclosure
            label={gt`Waiting externally`}
            count={groups.waiting.length}
            hint={reasons}
            expanded={waiting}
            toggle={() => setWaiting(!waiting)}
          />
          {waiting && rows(groups.waiting)}
        </section>
        <section data-work-results="">
          <Disclosure
            label={gt`Recent outcomes`}
            count={outcomes.length}
            expanded={recent}
            toggle={() => setRecent(!recent)}
          />
          {enabled && (archive.error || archive.data?.truncated) && (
            <div className="flex items-center justify-between py-2 text-2xs">
              {gt`History incomplete`}
              <Button size="xs" variant="outline" onClick={archive.refresh}>{gt`Retry`}</Button>
            </div>
          )}
          {recent && rows(outcomes)}
        </section>
        <section data-work-history="">
          <Disclosure
            secondary
            label={gt`Completed history`}
            count={past.length}
            expanded={history}
            toggle={() => setHistory(!history)}
          />
          {history && rows(past)}
        </section>
        <section data-work-log="">
          <Disclosure
            secondary
            label={gt`Activity log`}
            count={tasks.length + auditItems.length}
            expanded={log}
            toggle={() => setLog(!log)}
          />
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
                            review={() => contentRef.current?.scrollTo(0, 0)}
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
        </section>
      </div>
    </aside>
  );
}

export function GuaguaActivity(props: WorkProps & { visible: boolean }) {
  const gt = useGT();
  const { relay, toggle, visible: shown } = props;
  const pending = Math.max(
    relay.needs.length + relay.alerts.length,
    relay.counts.unlistedOpenQuestions,
  );
  const firstDecision = relay.needs[0] ?? relay.alerts[0];
  return (
    <>
      {!shown && pending > 0 && (
        <button
          type="button"
          data-manager-pending=""
          className="manager-decision order-first mx-auto my-2 flex w-[calc(100%-1.5rem)] max-w-(--chat-content-max-width) shrink-0 cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-start text-xs focus-visible:outline-ring"
          onClick={toggle}
        >
          <CircleAlertIcon className="size-4 shrink-0 text-warning-foreground" aria-hidden />
          <span className="shrink-0 font-medium text-warning-foreground">
            {gt({ context: "manager activity status" })`Needs attention`} · {pending}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {workLinkLabels(firstDecision?.title ?? "") || gt`Background task`}
          </span>
          <span className="shrink-0">{gt`Review request`}</span>
        </button>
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
    </>
  );
}
