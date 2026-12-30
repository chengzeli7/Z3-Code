import { managerLedgerMarker, managerTaskTitle, parseTodoFields } from "@t3tools/shared/guaguaTodo";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isProviderNativeSubagentThread,
  ThreadId,
  type EnvironmentId,
  type ManagerTodo,
} from "@t3tools/contracts";
import {
  activitySummary,
  needsAttention,
  splitTodoTitle,
  workLinkLabels,
  type ManagerActivity,
} from "./guaguaActivity.logic";
import {
  isRadarOnly,
  type GuaguaRelayViewModel,
  type GuaguaOrphanChildItem,
  type GuaguaWorkingItem,
} from "./guaguaRelayAdapter";

type WorkPhase = "decision" | "running" | "queued" | "waiting" | "memo" | "done";
export type WorkStep = ManagerActivity | GuaguaWorkingItem;
export interface WorkGoal {
  key: string;
  title: string;
  phase: WorkPhase;
  status: string | null;
  todos: ManagerTodo[];
  rounds: ManagerTodo[];
  steps: WorkStep[];
  threads: EnvironmentThreadShell[];
  /** Requests and failures nobody has dealt with, newest first. */
  attention: ManagerActivity[];
  orphans: GuaguaOrphanChildItem[];
}

/** The ledger row a goal was built from, when there is a ledger. */
export function ledgerOf(goal: WorkGoal) {
  return goal.phase === "done" ? undefined : goal.todos[0]?.ledger;
}

/** Dismissals are kept per result, so a later failure of the same task shows again. */
export function receiptDismissKey(task: ManagerActivity) {
  return "receipt:" + task.id;
}

// DONE_LOG stores calendar dates, not UTC instants. Construct both Mondays locally
// so a daylight-saving change cannot move the boundary by an hour.
export function localWorkWeek(now: Date) {
  const monday = now.getDate() - ((now.getDay() + 6) % 7);
  const start = new Date(now.getFullYear(), now.getMonth(), monday).getTime();
  const end = new Date(now.getFullYear(), now.getMonth(), monday + 7).getTime();
  return (time: number) => time >= start && time < end;
}

export function readCompletedGoals(
  text: string,
  inWeek?: (time: number) => boolean,
): ManagerTodo[] {
  const entries: ManagerTodo[] = [];
  for (const line of text.split(/\r?\n/).reverse()) {
    const body = /^-\s+\[[xX]\]\s+(.+)$/.exec(line)?.[1];
    if (!body) continue;
    const { fields, target } = parseTodoFields(body);
    if (inWeek) {
      const date = /^(\d{4}-\d{2}-\d{2})(?:\s|$)/.exec(fields[0] ?? "")?.[1] ?? fields[1];
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !inWeek(Date.parse(date + "T00:00:00")))
        continue;
    }
    // Historical ledgers used both "date T123 | category" and "date | T123".
    const id = fields[0]?.replace(/^\d{4}-\d{2}-\d{2}\s+/, "") ?? "";
    const key = /^\d{4}-\d{2}-\d{2}$/.test(id) ? fields[1] : id;
    if (!key || !/^T\d+(?:\+T\d+)*(?:-R\d+)?$/.test(key)) continue;
    if (!fields[2]) continue;
    const status = fields.length > 3 ? fields.pop()! : null;
    entries.push({
      group: "working",
      id: key,
      title: fields.slice(2).join(" | "),
      status,
      threadId: target ? ThreadId.make(target) : null,
    });
  }
  return entries;
}

export function shortWorkTitle(raw: string) {
  // The ledger keeps the brief after a colon and prompts after the first line.
  const { heading: label } = splitTodoTitle(workLinkLabels(raw));
  const heading = managerTaskTitle(label.replace(/[：:]$/, ""));
  if (!heading) return "";
  const characters = Array.from(heading);
  if (characters.length <= 48) return heading;
  const prefix = characters.slice(0, 47).join("");
  const boundary = prefix.search(/[。；，;,]|\.\s/);
  return boundary > 0 ? prefix.slice(0, boundary).trimEnd() : prefix.trimEnd() + "…";
}

export function stepTime(item: WorkStep) {
  return typeof item.updatedAt === "number" ? item.updatedAt : Date.parse(item.updatedAt);
}

function todoPhase(todo: ManagerTodo): WorkPhase {
  if (todo.ledger && todo.group === "working") {
    return todo.ledger.phase === "running" ? "running" : "queued";
  }
  if (todo.group !== "working") return todo.group;
  return /^(?:排队|待执行|等待调度|已入队|queued\b|in queue\b)/i.test(todo.status?.trim() ?? "")
    ? "queued"
    : "running";
}

function newGoal(key: string, title: string, phase: WorkPhase, status: string | null): WorkGoal {
  return {
    key,
    title,
    phase,
    status,
    todos: [],
    rounds: [],
    steps: [],
    threads: [],
    attention: [],
    orphans: [],
  };
}

function settled(shell: EnvironmentThreadShell) {
  return (
    shell.archivedAt != null ||
    shell.settledOverride === "settled" ||
    (shell.settledAt != null && shell.settledOverride !== "active")
  );
}

function hasRequest(shell: EnvironmentThreadShell) {
  return (
    shell.hasPendingApprovals || shell.hasPendingUserInput || shell.pendingSubagentRequest != null
  );
}

// A workflow pause is not a request. A live child or nested reviewer takes priority
// even if a settle event or the parent's receipt arrived out of order.
function currentApproval(
  task: Pick<ManagerActivity, "receipt" | "updatedAt">,
  shell: EnvironmentThreadShell | undefined,
) {
  const { receipt, updatedAt } = task;
  if (shell && hasRequest(shell)) return true;
  if (
    receipt.followUpOwnership &&
    !receipt.requestId &&
    (receipt.followUpOwnership.pausedRunId || shell?.latestRun?.status === "completed")
  )
    return false;
  if (!shell) return true;
  if (settled(shell)) return false;
  // A request can arrive before its shell update.
  return Date.parse(shell.updatedAt) < updatedAt;
}

export function reconcileManagerActivity(
  tasks: readonly ManagerActivity[],
  environmentId: EnvironmentId,
  shells: readonly EnvironmentThreadShell[],
): ManagerActivity[] {
  const local = new Map(
    shells.filter((s) => s.environmentId === environmentId).map((s) => [s.id, s]),
  );
  return tasks.map((task) => {
    const { receipt } = task;
    if (
      receipt.status !== "approval_pending" ||
      !receipt.childThreadId ||
      (receipt.environmentId && receipt.environmentId !== environmentId) ||
      currentApproval(task, local.get(receipt.childThreadId))
    )
      return task;
    return { ...task, receipt: { ...receipt, status: "updated", requestId: undefined } };
  });
}

// The ledger owns goal identity. A subscription is a step, never proof of goal completion.
export function projectWork(input: {
  environmentId: EnvironmentId;
  todos: readonly ManagerTodo[];
  archive: readonly ManagerTodo[];
  tasks: readonly ManagerActivity[];
  working: readonly GuaguaWorkingItem[];
  orphans?: readonly GuaguaOrphanChildItem[];
  shells: readonly EnvironmentThreadShell[];
  dismissed?: Readonly<Record<string, string>>;
}) {
  const goals = new Map<string, WorkGoal>();
  const bindings = new Map<string, WorkGoal | null>();
  const bind = (id: string, goal: WorkGoal) => {
    if (!bindings.has(id)) bindings.set(id, goal);
    else if (bindings.get(id) !== goal) bindings.set(id, null);
  };
  // Numbering restarted in several legacy projects. An explicit project mismatch
  // rules out a match, even if the two entries use the same ledger number.
  function keyFor(todo: ManagerTodo) {
    if (!todo.id) return "untracked:" + goals.size;
    const previous = goals.get(todo.id);
    if (!previous) return todo.id;
    const project = splitTodoTitle(todo.title).project;
    const priorProject = splitTodoTitle(previous.title).project;
    return project && priorProject && project !== priorProject
      ? JSON.stringify([todo.id, project])
      : todo.id;
  }
  // Open bindings own attention even when a previous run also appears in the archive.
  // Keep the stricter run matching below for historical steps.
  const destinations = new Map<string, WorkGoal>();
  const destination = (id: ThreadId, env = input.environmentId) => JSON.stringify([env, id]);
  const decisionKeys = new Map<ThreadId, string>();
  const shells = new Map(
    input.shells.filter((s) => s.environmentId === input.environmentId).map((s) => [s.id, s]),
  );
  // Thread facts can lag the live shell until the next ledger sync. Only correct an
  // approval when every requesting binding has a newer, completed snapshot.
  function currentTodo(todo: ManagerTodo): ManagerTodo {
    const { ledger } = todo;
    if (ledger?.phase !== "approval" || ledger.question) return todo;
    const approvals = ledger.facts.filter((f) => f.kind === "thread" && f.state === "approval");
    if (
      !approvals.length ||
      !approvals.every((fact) => {
        const shell = shells.get(ThreadId.make(fact.ref));
        return (
          shell &&
          !hasRequest(shell) &&
          shell.latestRun?.status === "completed" &&
          fact.observedAt &&
          Date.parse(shell.updatedAt) > Date.parse(fact.observedAt)
        );
      })
    )
      return todo;
    return { ...todo, group: "working", ledger: { ...ledger, phase: "collect" } };
  }
  for (const row of input.todos) {
    const todo = currentTodo(row);
    const review = todo.group === "decision" && todo.threadId;
    const key = (review && decisionKeys.get(review)) || keyFor(todo);
    if (review) decisionKeys.set(review, key);
    const goal = goals.get(key) ?? newGoal(key, todo.title, todoPhase(todo), todo.status);
    goal.todos.push(todo);
    if (todo.group === "decision") goal.phase = "decision";
    goals.set(key, goal);
    if (todo.threadId) bind(todo.threadId, goal);
    const claim = (id: ThreadId) => {
      const key = destination(id);
      if (!destinations.has(key) || goal.phase === "decision") destinations.set(key, goal);
    };
    if (todo.threadId) claim(todo.threadId);
    for (const fact of todo.ledger?.facts ?? []) {
      if (fact.kind !== "thread" || !fact.ref) continue;
      bind(fact.ref, goal);
      claim(ThreadId.make(fact.ref));
    }
  }
  for (const todo of input.archive) {
    if (!todo.id || /-R\d+$/.test(todo.id)) continue;
    const key = keyFor(todo);
    const existing = goals.get(key);
    if (existing) {
      if (
        existing.phase === "done" &&
        !existing.todos.some(
          (entry) => entry.title === todo.title && entry.threadId === todo.threadId,
        )
      ) {
        existing.todos.push(todo);
        if (todo.threadId) bind(todo.threadId, existing);
      }
      continue;
    }
    const goal = newGoal(key, todo.title, "done", todo.status);
    goal.todos.push(todo);
    goals.set(key, goal);
    if (todo.threadId) bind(todo.threadId, goal);
  }

  // A round is evidence for its parent, never an independent outcome.
  for (const entry of input.archive) {
    const id = /^(T\d+)-R\d+$/.exec(entry.id ?? "")?.[1];
    if (!id) continue;
    const parent = goals.get(keyFor({ ...entry, id }));
    if (!parent || parent.rounds.some((round) => round.id === entry.id)) continue;
    parent.rounds.push(entry);
    if (entry.threadId) bind(entry.threadId, parent);
  }

  // Only follow explicit delegation edges. A fork, a common manager or a shared title is insufficient.
  function owner(id: ThreadId) {
    const seen = new Set<ThreadId>();
    let cursor: ThreadId | null = id;
    while (cursor && !seen.has(cursor)) {
      if (bindings.has(cursor)) return bindings.get(cursor);
      seen.add(cursor);
      const lineage: EnvironmentThreadShell["lineage"] | undefined = shells.get(cursor)?.lineage;
      cursor = lineage?.relationshipToParent === "subagent" ? lineage.parentThreadId : null;
    }
    return undefined;
  }
  // Approval subscriptions can outlive the request. Failures belong to one run.
  function expired({ id, receipt, updatedAt }: ManagerActivity) {
    const approval = receipt.status === "approval_pending";
    if (!approval && input.dismissed?.["receipt:" + id] === String(updatedAt)) return true;
    const child = receipt.childThreadId;
    if (!child) return approval;
    if (receipt.environmentId && receipt.environmentId !== input.environmentId) return false;
    const shell = shells.get(child);
    if (approval) {
      return !currentApproval({ receipt, updatedAt }, shell);
    }
    if (!shell) return shells.size > 0;
    if (settled(shell)) return true;
    const failedRun = receipt.resultRunId ?? receipt.requestedRunId;
    const run = shell.latestRun;
    if (!run) return false;
    return failedRun
      ? run.runId !== failedRun
      : (run.status === "running" || run.status === "completed") &&
          Date.parse(shell.updatedAt) > updatedAt;
  }
  const outstanding = new Set(
    input.tasks.filter((task) => needsAttention(task.receipt) && !expired(task)),
  );
  const orphansByThread = new Map<string, GuaguaOrphanChildItem>();
  for (const item of input.orphans ?? []) {
    if (input.dismissed?.[item.environmentId + ":" + item.threadId] !== item.updatedAt)
      orphansByThread.set(destination(item.threadId, item.environmentId), item);
  }
  const actionable = new Set(orphansByThread.keys());
  for (const { receipt } of outstanding) {
    if (receipt.childThreadId)
      actionable.add(destination(receipt.childThreadId, receipt.environmentId));
  }
  const represented = new Set<string>();
  // Several subscriptions can point to the same review destination.
  const localApprovals = new Set<ThreadId>();
  const liveSubscriptions = new Map<ThreadId, number>();
  for (const task of input.tasks) {
    const { receipt } = task;
    const id = receipt.childThreadId;
    if (
      id &&
      (!receipt.environmentId || receipt.environmentId === input.environmentId) &&
      (receipt.status === "running" || outstanding.has(task))
    ) {
      if (receipt.status === "approval_pending") {
        if (localApprovals.has(id)) continue;
        localApprovals.add(id);
      }
      liveSubscriptions.set(id, (liveSubscriptions.get(id) ?? 0) + 1);
    }
  }
  const tasks = [...input.tasks].sort((a, b) => b.updatedAt - a.updatedAt);
  // A pending subscription can anchor its earlier steps even when the ledger is not yet mounted.
  const markerOf = (task: ManagerActivity) => {
    if (task.receipt.environmentId && task.receipt.environmentId !== input.environmentId)
      return null;
    const item = task.row.item;
    return (
      (item.type === "subagent" && managerLedgerMarker(item.prompt)?.id) ||
      task.ledgerId ||
      managerLedgerMarker(task.title)?.id ||
      null
    );
  };
  for (const task of tasks) {
    if (task.receipt.status !== "running" && !outstanding.has(task)) continue;
    const id = markerOf(task);
    if (id && !goals.has(id)) {
      const child = task.receipt.childThreadId;
      if (child && actionable.has(destination(child)) && destinations.has(destination(child)))
        continue;
      goals.set(id, newGoal(id, task.title, "running", null));
    }
  }

  for (const task of tasks) {
    const { childThreadId, environmentId, status, requestedRunId, resultRunId } = task.receipt;
    const local =
      childThreadId && (!environmentId || environmentId === input.environmentId)
        ? childThreadId
        : null;
    const run = local && shells.get(local)?.latestRun?.runId;
    const single = local && (liveSubscriptions.get(local) ?? 0) <= 1;
    const matchesRun = run && run === (resultRunId ?? requestedRunId);
    // A lone live subscription follows its thread across continuation runs.
    // Competing subscriptions and historical results still need their own run.
    const current =
      !run || (!requestedRunId && !resultRunId) || matchesRun || (status === "running" && single);
    const active = outstanding.has(task) || status === "running";
    const unambiguous = current && (single || matchesRun);
    const explicit = markerOf(task);
    const bound = local && unambiguous ? owner(local) : undefined;
    let goal = explicit ? (bound?.todos[0]?.id === explicit ? bound : goals.get(explicit)) : bound;
    const target = childThreadId && destination(childThreadId, environmentId);
    if (active && target && actionable.has(target)) goal = destinations.get(target) ?? goal;
    if (goal?.phase === "done" && active) goal = undefined;
    if (!goal && active) {
      goal = newGoal(task.id, task.title, "running", null);
      goals.set(goal.key, goal);
      // The thread names the project even when another subscription also follows it.
      const child = local && shells.get(local);
      if (child) goal.threads.push(child);
    }
    if (!goal) continue;
    if (target && active && actionable.has(target)) destinations.set(target, goal);
    if (local && current && active) {
      represented.add(local);
      if (unambiguous && !bindings.has(local)) bind(local, goal);
    }
    goal.steps.push(task);
    if (outstanding.has(task)) {
      const index = target
        ? goal.attention.findIndex(
            ({ receipt }) =>
              receipt.childThreadId === childThreadId &&
              (receipt.environmentId ?? input.environmentId) ===
                (environmentId ?? input.environmentId),
          )
        : -1;
      if (index === -1) goal.attention.push(task);
      else if (status === "approval_pending" && goal.attention[index]?.receipt.status === "failed")
        goal.attention[index] = task;
      // The ledger already weighs its own threads, including how long a failure may wait.
      if (!ledgerOf(goal) || status === "approval_pending") goal.phase = "decision";
    }
  }

  for (const shell of shells.values()) {
    const goal = owner(shell.id);
    if (!goal) continue;
    if (!goal.threads.includes(shell)) goal.threads.push(shell);
    if (
      !ledgerOf(goal) &&
      goal.phase === "running" &&
      (goal.todos.some((todo) => todo.threadId === shell.id) ||
        (!goal.todos.length && represented.has(shell.id)))
    ) {
      if (shell.latestRun?.status === "queued") goal.phase = "queued";
      else if (shell.blockedOnThreadWait) goal.phase = "waiting";
    }
  }
  const prOwners = new Map<string, WorkGoal | null>();
  for (const goal of goals.values()) {
    if (goal.phase === "done") continue;
    for (const shell of goal.threads)
      for (const pr of shell.pullRequests) {
        if (!prOwners.has(pr.url)) prOwners.set(pr.url, goal);
        else if (prOwners.get(pr.url) !== goal) prOwners.set(pr.url, null);
      }
  }
  for (const item of input.working) {
    if (item.kind === "workflow-run" && item.workflowKind === "feishu") continue;
    let goal;
    let phase: WorkPhase = "running";
    if (item.kind === "child-thread") {
      if (
        item.completed ||
        item.environmentId !== input.environmentId ||
        represented.has(item.threadId)
      )
        continue;
      represented.add(item.threadId);
      goal = owner(item.threadId);
      const shell = shells.get(item.threadId);
      if (shell?.blockedOnThreadWait) phase = "waiting";
      else if (shell?.latestRun?.status === "queued") phase = "queued";
    } else {
      if (item.subjectUrl) goal = prOwners.get(item.subjectUrl);
      if (item.stepKind !== "running" && item.workflowKind !== "pr_watch") phase = "waiting";
    }
    if (!goal || goal.phase === "done") {
      goal = newGoal(item.key, item.title ?? "", phase, null);
      goals.set(item.key, goal);
    }
    goal.steps.push(item);
  }
  const orphans: GuaguaOrphanChildItem[] = [];
  for (const [key, item] of orphansByThread) {
    const goal = destinations.get(key);
    if (!goal) orphans.push(item);
    else {
      goal.orphans.push(item);
      goal.phase = "decision";
    }
  }
  const all = [...goals.values()].filter((goal) => goal.todos.length || goal.steps.length);
  for (const goal of all) goal.steps.sort((a, b) => stepTime(b) - stepTime(a));
  const open = all.filter((g) => g.phase !== "decision" && g.phase !== "done");
  return {
    orphans,
    decisions: all.filter((g) => g.phase === "decision"),
    active: open.filter((g) => g.phase === "running" || g.phase === "queued"),
    waiting: open.filter((g) => g.phase === "waiting"),
    memos: open.filter((g) => g.phase === "memo"),
    done: all.filter((g) => g.phase === "done"),
  };
}

/** The new full order after one task moves, or null when nothing would change. */
export function movedOrder(ids: readonly string[], id: string, to: number) {
  const from = ids.indexOf(id);
  const target = Math.max(0, Math.min(ids.length - 1, to));
  if (from === -1 || from === target) return null;
  const next = ids.filter((other) => other !== id);
  next.splice(target, 0, id);
  return next;
}

// Share the same actionable groups between the toolbar and the collapsed panel.
// Ordinary Feishu messages belong in the radar section and do not light the icon.
export function managerAttention(
  relay: GuaguaRelayViewModel,
  input?: Pick<
    Parameters<typeof projectWork>[0],
    "environmentId" | "todos" | "tasks" | "shells" | "dismissed"
  >,
) {
  const needs = relay.needs.filter((item) => !isRadarOnly(item) && item.kind !== "orphan-child");
  const pending = Math.max(
    needs.length + relay.alerts.length,
    relay.counts.unlistedOpenQuestions - relay.needs.filter(isRadarOnly).length,
  );
  const groups =
    input &&
    projectWork({
      ...input,
      archive: [],
      working: [],
      orphans: relay.needs.filter((item) => item.kind === "orphan-child"),
    });
  const questionTodo = groups?.decisions
    .flatMap((goal) => goal.todos)
    .find((entry) => entry.ledger?.question);
  return {
    pending,
    questionTodo,
    outstanding: pending + (groups?.decisions.length ?? 0) + (groups?.orphans.length ?? 0),
    firstDecision:
      questionTodo ?? needs[0] ?? relay.alerts[0] ?? groups?.orphans[0] ?? groups?.decisions[0],
  };
}

/** Never infer task ownership from a thread title or a thread ID in another environment. */
export function sidebarTaskIndex(input: Parameters<typeof projectWork>[0], outstanding: number) {
  const groups = projectWork(input);
  const bindings = new Map<string, { id: string; phase: WorkPhase }>();
  for (const goal of [...groups.decisions, ...groups.active, ...groups.waiting, ...groups.memos]) {
    for (const todo of goal.todos) {
      if (!todo.id || !/^T\d+/.test(todo.id)) continue;
      const targets = [
        todo.threadId,
        ...(todo.ledger?.facts ?? []).flatMap((fact) => (fact.kind === "thread" ? [fact.ref] : [])),
      ];
      for (const target of targets) {
        if (!target) continue;
        const key = input.environmentId + ":" + target;
        if (!bindings.has(key)) bindings.set(key, { id: todo.id, phase: goal.phase });
      }
    }
  }
  return {
    bindings,
    running: groups.active.filter((goal) => goal.phase === "running").length,
    outstanding,
  };
}

/** The requesting run wins over the most recently linked ledger thread. */
export function workDestination(
  goal: WorkGoal,
  environmentId: EnvironmentId,
  shells: ReadonlyMap<string, EnvironmentThreadShell>,
) {
  const step =
    goal.attention[0] ??
    goal.steps.find((item) =>
      "receipt" in item
        ? item.receipt.status === "running" && item.receipt.childThreadId
        : item.kind === "child-thread" && !item.completed,
    );
  const target = step && "receipt" in step ? step.receipt : undefined;
  const child = step && "kind" in step && step.kind === "child-thread" ? step : undefined;
  const orphan = goal.orphans[0];
  const todo = goal.todos[0];
  const fact = todo?.ledger?.facts.find(
    (item) => item.kind === "thread" && !item.stale && item.ref,
  );
  const id =
    target?.childThreadId ??
    orphan?.threadId ??
    child?.threadId ??
    todo?.threadId ??
    (fact && ThreadId.make(fact.ref)) ??
    goal.threads[0]?.id;
  if (!id) return null;
  const env = target?.childThreadId
    ? (target.environmentId ?? environmentId)
    : (orphan?.environmentId ?? child?.environmentId ?? environmentId);
  const lookup = (threadId: ThreadId) => shells.get(JSON.stringify([env, threadId]));
  let shell = lookup(id);
  if (shell?.deletedAt) return null;
  let threadId = id;
  const seen = new Set<ThreadId>();
  // The provider's own subagents take no input. Their closest writable ancestor does.
  while (shell && isProviderNativeSubagentThread(shell.source)) {
    if (!shell.lineage.parentThreadId || seen.has(threadId)) return null;
    seen.add(threadId);
    threadId = shell.lineage.parentThreadId;
    shell = lookup(threadId);
    if (shell?.deletedAt) return null;
  }
  if (
    !shell &&
    threadId === id &&
    step &&
    "receipt" in step &&
    step.row.item.type === "subagent" &&
    step.row.item.origin === "provider_native"
  ) {
    threadId = step.row.item.threadId;
  }
  return { threadId, environmentId: env, parent: threadId !== id, title: shell?.title };
}

export function workBlocker(goal: WorkGoal) {
  const ledger = ledgerOf(goal);
  const task = goal.attention[0];
  const evidence =
    task &&
    (task.row.item.type === "subagent"
      ? task.row.item.progress || task.row.item.result
      : task.evidence.split("\n").slice(1).join(" "));
  // Only the ledger status renders waitFor, which can outlive the waiting phase.
  const waitingStatus =
    goal.phase === "waiting" &&
    (ledger?.waitFor || ledger?.facts.some((fact) => !fact.stale && fact.state));
  const showNote =
    !waitingStatus &&
    (goal.phase === "waiting" || goal.phase === "decision" || goal.phase === "queued");
  const reason =
    ledger?.question?.text || evidence || (showNote ? ledger?.note || goal.status : null);
  return reason ? activitySummary(reason) : "";
}
