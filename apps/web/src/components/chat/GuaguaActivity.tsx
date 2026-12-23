import type {
  ManagerCompletionReceipt,
  ScopedThreadRef,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, CircleAlertIcon, Clock3Icon, XIcon, ArrowUpRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { cn } from "../../lib/utils";
import type { TaskListPlan } from "../../session-logic";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { activitySummary, needsAttention, type ManagerActivity } from "./guaguaActivity.logic";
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
    <div className="space-y-1 p-2 text-xs leading-relaxed wrap-anywhere select-text">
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
    <div className="flex items-start gap-3 py-3">
      {childThreadId ? (
        <button
          className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-xl bg-foreground/6 hover:bg-foreground/12"
          type="button"
          aria-label={gt`Open thread` + " · " + task.title}
          onClick={() => open(childThreadId, task.receipt.environmentId)}
        >
          <Icon className="size-4" />
        </button>
      ) : (
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-foreground/6">
          <Icon className="size-4" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary className="cursor-pointer list-none rounded-md hover:underline focus-visible:outline-ring">
            <span className="block truncate text-sm font-medium">
              {activitySummary(task.title) || gt`Background task`}
            </span>
            <span className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
              <span
                className={cn(
                  attention ? "text-warning-foreground" : running && "text-success-foreground",
                )}
              >
                {attention
                  ? gt({ context: "manager activity status" })`Needs attention` + " · "
                  : ""}
                {label}
              </span>
              {task.row.item.type === "subagent" && task.evidence && task.title !== task.evidence
                ? " · " + activitySummary(task.evidence)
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
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-foreground/6">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {item.title || gt`Background task`}
        </span>
        <span className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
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
        <summary className="flex cursor-pointer items-start gap-3 py-3">{body}</summary>
        <p className="pb-3 text-xs wrap-anywhere">{item.detail || item.title}</p>
      </details>
    );
  return (
    <button
      type="button"
      className="flex w-full cursor-pointer items-start gap-3 py-3 text-start"
      onClick={() =>
        item.kind === "child-thread" ? open(item.threadId, item.environmentId) : review()
      }
    >
      {body}
    </button>
  );
}

export function GuaguaActivity({
  tasks,
  open,
  threadRef,
  links,
  plan,
  inbox,
  relay,
  toggle,
  files,
  visible: shown,
}: {
  tasks: readonly ManagerActivity[];
  open: OpenThread;
  threadRef: ScopedThreadRef;
  links: readonly ThreadPullRequestLink[];
  plan: TaskListPlan | null;
  inbox: ReactNode;
  relay: GuaguaRelayViewModel;
  toggle: () => void;
  files: () => void;
  visible: boolean;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(20);
  const openPr = useOpenPrLink(threadRef);
  const [tab, setTab] = useState<"activity" | "todo" | "pr">("activity");
  // Unlisted questions are also classified into the model's card lists.
  const pending = Math.max(
    relay.needs.length + relay.alerts.length,
    relay.counts.unlistedOpenQuestions,
  );
  const firstDecision = relay.needs[0] ?? relay.alerts[0];
  const urls = new Map(links.map((link) => [link.url, link.snapshot?.title ?? link.url]));
  if (shown && tab === "pr") {
    for (const card of relay.needs) {
      if (
        (card.kind === "handoff" || card.kind === "pr") &&
        card.prUrl &&
        /^https?:\/\//i.test(card.prUrl)
      )
        urls.set(card.prUrl, card.title);
    }
    for (const item of relay.working) {
      if (
        item.kind === "workflow-run" &&
        item.workflowKind === "pr_watch" &&
        item.subjectUrl &&
        /^https?:\/\//i.test(item.subjectUrl)
      )
        urls.set(item.subjectUrl, item.title);
    }
    for (const task of tasks) {
      for (const [url] of task.evidence.matchAll(
        /https?:\/\/[\w.-]+\/[\w./-]+\/(?:pull|merge_requests)\/\d+/g,
      )) {
        if (!urls.has(url)) urls.set(url, url);
      }
    }
  }
  const date = new Date(useNowMinute(shown) + "Z").toDateString();
  const visible: { key: string; updatedAt: number; entry: ReactNode }[] = [];
  if (shown && tab !== "pr") {
    const children = new Set(
      tasks.map(({ receipt }) =>
        JSON.stringify([receipt.environmentId ?? threadRef.environmentId, receipt.childThreadId]),
      ),
    );
    for (const task of tasks) {
      if (tab === "activity" || needsAttention(task.receipt) || task.receipt.status === "running")
        visible.push({
          key: task.id,
          updatedAt: task.updatedAt,
          entry: <ActivityItem task={task} open={open} />,
        });
    }
    for (const item of [...relay.working, ...(relay.results ?? [])]) {
      if (
        item.kind === "child-thread" &&
        (children.has(JSON.stringify([item.environmentId, item.threadId])) ||
          (tab === "todo" && item.completed))
      )
        continue;
      if (tab === "todo" && item.kind === "workflow-run" && item.workflowKind === "feishu")
        continue;
      visible.push({
        key: item.key,
        updatedAt: Date.parse(item.updatedAt),
        entry: <RelayItem item={item} open={open} review={() => setTab("todo")} />,
      });
    }
    visible.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  const panel = (
    <aside
      hidden={!shown}
      data-manager-activity={shown ? "" : undefined}
      aria-label={gt`Background activity`}
      className="min-h-0 overflow-y-auto overscroll-contain bg-popover px-4 pb-6"
    >
      <div className="sticky top-0 z-10 flex items-center gap-1 bg-popover py-3">
        {(
          [
            ["activity", gt`Activity`],
            ["todo", gt`To do`],
            ["pr", "PR"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            className="cursor-pointer rounded-full px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
            onClick={() => setTab(id)}
          >
            {label}
            {id === "todo" && pending > 0 ? " · " + pending : ""}
          </button>
        ))}
        <button
          type="button"
          className="cursor-pointer rounded-full px-2 py-1.5 text-sm text-muted-foreground hover:text-foreground"
          onClick={() => {
            toggle();
            files();
          }}
        >{gt`Files`}</button>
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
      <div hidden={tab !== "todo"}>
        {inbox}
        {plan && (
          <ul className="mb-3 space-y-2 text-sm">
            {plan.steps.map((step) => (
              <li key={step.id} className="flex items-center gap-2">
                {step.status === "completed" ? (
                  <CheckIcon className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <Clock3Icon
                    className={cn(
                      "size-4 shrink-0",
                      step.status === "running" && "text-success-foreground",
                    )}
                  />
                )}
                <span className="wrap-anywhere">{step.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!shown ? null : tab === "pr" ? (
        <ul>
          {urls.size === 0 && (
            <li className="py-4 text-sm text-muted-foreground">{gt`No pull requests`}</li>
          )}
          {[...urls].map(([url, title]) => (
            <li key={url}>
              <a
                href={url}
                onClick={(event) => openPr(event, url)}
                className="flex items-start gap-2 py-3 text-sm wrap-anywhere hover:underline"
              >
                <PullRequestGlyph.pullRequest className="mt-1 size-4 shrink-0" />
                {title}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <>
          {tab === "activity" && pending > 0 && (
            <button
              type="button"
              onClick={() => setTab("todo")}
              className="manager-decision w-full cursor-pointer rounded-xl p-3 text-start text-sm"
            >
              {gt({ context: "manager activity status" })`Needs attention`} · {pending} ·{" "}
              {gt`Review request`}
            </button>
          )}
          {!visible.length && !pending && (tab === "activity" || (!plan && !inbox)) && (
            <p className="py-4 text-sm text-muted-foreground">{gt`No recent activity`}</p>
          )}
          {[true, false].map((today) => {
            const group = visible
              .slice(0, limit)
              .filter((task) => (new Date(task.updatedAt).toDateString() === date) === today);
            return group.length ? (
              <section key={String(today)}>
                <h3 className="mt-4 mb-1 text-xs font-medium text-muted-foreground">
                  {today ? gt`Today` : gt`Earlier`}
                </h3>
                <ul className="divide-y divide-border/50">
                  {group.map((task) => (
                    <li key={task.key}>{task.entry}</li>
                  ))}
                </ul>
              </section>
            ) : null;
          })}
          {visible.length > limit && (
            <Button
              size="sm"
              variant="ghost-muted"
              onClick={() => setLimit(limit + 20)}
            >{gt`Show more`}</Button>
          )}
        </>
      )}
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
