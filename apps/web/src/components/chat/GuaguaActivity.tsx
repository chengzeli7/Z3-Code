import type { ManagerCompletionReceipt, ScopedThreadRef, ManagerTodo } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, CircleAlertIcon, Clock3Icon, XIcon, ArrowUpRightIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  activitySummary,
  needsAttention,
  splitTodoTitle,
  type ManagerActivity,
} from "./guaguaActivity.logic";
import type { GuaguaRelayViewModel, GuaguaWorkingItem } from "./guaguaRelayAdapter";
import type { TimelineRowSharedState } from "./timelineRowContext";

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
  const gt = useGT();
  const label = useStatusLabel(task.receipt.status);
  const [expanded, setExpanded] = useState(false);
  const decision = needsAttention(task.receipt);
  const title = activitySummary(task.title);
  return (
    <div
      data-manager-receipt={task.receipt.status}
      className={cn(
        "my-1 rounded-xl px-3 text-xs",
        decision ? "manager-decision space-y-2 py-3" : "bg-foreground/4 py-1 text-muted-foreground",
      )}
    >
      <div className="flex items-center gap-2">
        {decision ? (
          <CircleAlertIcon className="size-4 shrink-0 text-warning-foreground" />
        ) : (
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              task.receipt.status === "completed" || task.receipt.status === "running"
                ? "bg-success"
                : "bg-muted-foreground",
            )}
          />
        )}
        <span
          className={cn(
            "min-w-0 flex-1",
            decision ? "font-medium text-warning-foreground" : "truncate",
          )}
        >
          {label}
          {!decision && title ? " · " + title : ""}
        </span>
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Collapse` : gt`Details`}
        </Button>
      </div>
      {decision && <p className="leading-relaxed wrap-anywhere">{title || task.evidence}</p>}
      {expanded && <Evidence task={task} />}
      {(decision || expanded) && <OpenTask task={task} open={open} />}
    </div>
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
          {item.title || gt`Background task`}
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

function TodoList({ threadRef, open }: { threadRef: ScopedThreadRef; open: OpenThread }) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.managerTodos({
      environmentId: threadRef.environmentId,
      input: {},
    }),
  );
  if (query.error || query.data?.items === null)
    return (
      <div className="flex items-center justify-between gap-2 py-4 text-2xs text-muted-foreground">
        {gt`To-do list unavailable`}
        <Button size="xs" variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
      </div>
    );
  if (!query.data) return <p className="py-4 text-xs text-muted-foreground">{gt`Loading…`}</p>;
  const items = query.data.items;
  const groups = [
    ["decision", gt`Awaiting your decision`],
    ["working", gt`Delegated work`],
    ["waiting", gt`Waiting on others`],
  ] as const;
  return groups.map(([group, label]) => {
    const rows = items.filter((item) => item.group === group);
    return (
      <section key={group} data-manager-todos={group} className="mt-4 first:mt-3">
        <h3
          className={cn(
            "flex items-center justify-between px-1 text-2xs font-medium text-foreground/75",
            group === "decision" && rows.length > 0 && "text-warning-foreground",
            group === "working" && rows.length > 0 && "text-info-foreground",
          )}
        >
          {label}
          <span className="tabular-nums">{rows.length}</span>
        </h3>
        <ul className="mt-1.5 space-y-1.5">
          {rows.map((item) => (
            <TodoItem key={item.id ?? item.title} item={item} open={open} threadRef={threadRef} />
          ))}
        </ul>
      </section>
    );
  });
}

function TodoItem({
  item,
  open,
  threadRef,
}: {
  item: ManagerTodo;
  open: OpenThread;
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const { id, status, threadId } = item;
  const { project, heading, detail } = splitTodoTitle(item.title);
  const target = threadId !== threadRef.threadId ? threadId : null;
  return (
    <li className="space-y-1.5 rounded-xl border border-foreground/10 bg-card/80 px-2.5 py-2 wrap-anywhere select-text hover:border-foreground/20 hover:bg-card focus-within:border-ring dark:bg-foreground/5 dark:hover:bg-foreground/9">
      {(id || project || target) && (
        <header className="flex items-center gap-1.5 text-2xs text-foreground/75">
          {id && <span className="shrink-0 font-mono tabular-nums">{id}</span>}
          {project && (
            <span className="min-w-0 rounded-xl bg-foreground/7 px-1.5 py-0.5">{project}</span>
          )}
          {target && (
            <div className="ms-auto shrink-0">
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Open thread` + " · " + (id ?? item.title)}
                onClick={() => open(target, threadRef.environmentId)}
              >
                <ArrowUpRightIcon />
              </Button>
            </div>
          )}
        </header>
      )}
      <p className="text-xs leading-4.5">
        <span className="font-medium">{heading}</span>
        {detail && <span className="text-2xs text-foreground/75">{detail}</span>}
      </p>
      {status && (
        <footer className="flex items-start gap-1.5 border-t border-border/70 pt-1 text-2xs text-foreground/70">
          <span
            aria-hidden
            className={cn(
              "mt-1.25 size-1.5 shrink-0 rounded-full",
              item.group === "decision"
                ? "bg-warning"
                : item.group === "working"
                  ? "bg-info"
                  : "bg-muted-foreground",
            )}
          />
          <span>{status}</span>
        </footer>
      )}
    </li>
  );
}

export function GuaguaActivity({
  tasks,
  open,
  threadRef,
  inbox,
  relay,
  toggle,
  visible: shown,
}: {
  tasks: readonly ManagerActivity[];
  open: OpenThread;
  threadRef: ScopedThreadRef;
  inbox: ReactNode;
  relay: GuaguaRelayViewModel;
  toggle: () => void;
  visible: boolean;
}) {
  const gt = useGT();
  const contentRef = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(20);
  const [tab, setTab] = useState<"activity" | "todo">("todo");
  // Unlisted questions are also classified into the model's card lists.
  const pending = Math.max(
    relay.needs.length + relay.alerts.length,
    relay.counts.unlistedOpenQuestions,
  );
  const firstDecision = relay.needs[0] ?? relay.alerts[0];
  const showHistory = shown && tab === "activity";
  const date = new Date(useNowMinute(showHistory) + "Z").toDateString();
  const visible: { key: string; updatedAt: number; item: ManagerActivity | GuaguaWorkingItem }[] =
    [];
  if (showHistory) {
    const children = new Set<string>();
    for (const task of tasks) {
      const { childThreadId, environmentId } = task.receipt;
      if (childThreadId && (environmentId ?? threadRef.environmentId) === threadRef.environmentId)
        children.add(childThreadId);
      visible.push({ key: task.id, updatedAt: task.updatedAt, item: task });
    }
    for (const item of [...relay.working, ...(relay.results ?? [])]) {
      if (
        item.kind === "child-thread"
          ? children.has(item.threadId) && item.environmentId === threadRef.environmentId
          : item.workflowKind === "pr_watch"
      )
        continue;
      visible.push({ key: item.key, updatedAt: Date.parse(item.updatedAt), item });
    }
    visible.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  const page = visible.slice(0, limit);
  const requests =
    shown && tab === "todo" ? tasks.filter((task) => needsAttention(task.receipt)) : [];
  const panel = shown && (
    <aside
      data-manager-activity=""
      aria-label={gt`Background activity`}
      className="glass-backdrop flex min-h-0 flex-col overflow-hidden bg-sidebar/60"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
        {(
          [
            ["todo", gt`To do`],
            ["activity", gt`Activity`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            className="cursor-pointer rounded-full px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-foreground/8 aria-pressed:text-foreground"
            onClick={() => {
              contentRef.current?.scrollTo(0, 0);
              setTab(id);
            }}
          >
            {label}
            {id === "todo" && pending > 0 ? " · " + pending : ""}
          </button>
        ))}
        <div className="ms-auto">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Collapse background activity`}
            onClick={toggle}
          >
            <XIcon />
          </Button>
        </div>
      </div>
      <div ref={contentRef} className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-6">
        <div hidden={tab !== "todo"}>
          {inbox}
          {tab === "todo" && (
            <>
              {requests.length > 0 && (
                <section className="border-b border-border/60 py-2">
                  <h3 className="text-2xs font-medium text-muted-foreground">{gt`Background activity`}</h3>
                  {requests.map((task) => (
                    <ActivityItem key={task.id} task={task} open={open} />
                  ))}
                </section>
              )}
              <TodoList threadRef={threadRef} open={open} />
            </>
          )}
        </div>
        {showHistory && (
          <>
            {pending > 0 && (
              <button
                type="button"
                onClick={() => setTab("todo")}
                className="manager-decision w-full cursor-pointer rounded-xl p-2.5 text-start text-xs"
              >
                {gt({ context: "manager activity status" })`Needs attention`} · {pending} ·{" "}
                {gt`Review request`}
              </button>
            )}
            {!visible.length && !pending && (
              <p className="py-4 text-xs text-muted-foreground">{gt`No recent activity`}</p>
            )}
            {[true, false].map((today) => {
              const group = page.filter(
                (task) => (new Date(task.updatedAt).toDateString() === date) === today,
              );
              return group.length ? (
                <section key={String(today)}>
                  <h3 className="mt-4 mb-1 text-2xs font-medium text-muted-foreground">
                    {today ? gt`Today` : gt`Earlier`}
                  </h3>
                  <ul className="divide-y divide-border/50">
                    {group.map((task) => (
                      <li key={task.key}>
                        {"receipt" in task.item ? (
                          <ActivityItem task={task.item} open={open} />
                        ) : (
                          <RelayItem item={task.item} open={open} review={() => setTab("todo")} />
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null;
            })}
            {visible.length > limit && (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => setLimit(limit + 20)}
              >{gt`Show more`}</Button>
            )}
          </>
        )}
      </div>
    </aside>
  );
  return (
    <>
      {!shown && pending > 0 && (
        <button
          type="button"
          data-manager-pending=""
          className="manager-decision order-first mx-auto my-2 flex w-[calc(100%-1.5rem)] max-w-(--chat-content-max-width) shrink-0 cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-start text-xs focus-visible:outline-ring"
          onClick={() => {
            setTab("todo");
            toggle();
          }}
        >
          <CircleAlertIcon className="size-4 shrink-0 text-warning-foreground" aria-hidden />
          <span className="shrink-0 font-medium text-warning-foreground">
            {gt({ context: "manager activity status" })`Needs attention`} · {pending}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {firstDecision?.title || gt`Background task`}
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
      {panel}
    </>
  );
}
