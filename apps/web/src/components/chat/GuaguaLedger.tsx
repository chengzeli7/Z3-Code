import type {
  ManagerFeishuNote,
  ManagerLedgerUpdate,
  ManagerLinearItem,
  ManagerTaskFact,
  ManagerTodo,
} from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "lucide-react";
import { createContext, useContext, useId, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import type { GuaguaBringToChatInput } from "./guaguaCardQuote";

type LedgerItem = NonNullable<ManagerTodo["ledger"]>;
/** Resolves once the ledger has taken or refused the change. Null when this client may not write. */
export type UpdateLedger = ((input: ManagerLedgerUpdate) => Promise<unknown>) | null;

function useFactLabel() {
  const gt = useGT();
  return (fact: ManagerTaskFact) => {
    if (fact.kind === "pr") {
      const number = fact.ref.slice(fact.ref.lastIndexOf("#") + 1);
      switch (fact.state) {
        case "failing":
          return gt`PR #${{ number }} checks failed`;
        case "conflict":
          return gt`PR #${{ number }} has conflicts`;
        case "pending":
          return gt`PR #${{ number }} checks running`;
        case "review":
          return gt`PR #${{ number }} awaiting review`;
        case "ready":
          return gt`PR #${{ number }} ready to merge`;
        case "draft":
          return gt`PR #${{ number }} draft`;
        case "merged":
          return gt`PR #${{ number }} merged`;
        case "closed":
          return gt`PR #${{ number }} closed`;
        default:
          return gt`PR #${{ number }}`;
      }
    }
    if (fact.kind === "build") {
      switch (fact.state) {
        case "running":
          return gt`Building`;
        case "success":
          return gt`Build succeeded`;
        case "failed":
          return gt`Build failed`;
        default:
          return null;
      }
    }
    if (fact.kind === "linear") {
      const key = fact.ref;
      switch (fact.state) {
        case "bounced":
          return gt`${{ key }} returned by QA`;
        case "test":
          return gt`${{ key }} in test`;
        case "review":
          return gt`${{ key }} in review`;
        case "doing":
          return gt`${{ key }} in progress`;
        case "done":
          return gt`${{ key }} done`;
        case "canceled":
          return gt`${{ key }} canceled`;
        default:
          return key;
      }
    }
    return null;
  };
}

/** What the systems report comes first. The typed note stays in the details. */
export function useLedgerStatus() {
  const gt = useGT();
  const factLabel = useFactLabel();
  const locale = useLocale();
  function buildSummary(builds: readonly ManagerTaskFact[]) {
    const total = builds.length;
    if (total < 2) return builds[0] ? factLabel(builds[0]) : null;
    const running = builds.filter((build) => build.state === "running").length;
    const success = builds.filter((build) => build.state === "success").length;
    const failed = builds.filter((build) => build.state === "failed").length;
    const unknown = total - running - success - failed;
    const summary = [
      running && gt`${{ running }} running`,
      success && gt`${{ success }} succeeded`,
      failed && gt({ context: "build results" })`${{ failed }} failed`,
      unknown && gt`${{ unknown }} pending lookup`,
    ]
      .filter(Boolean)
      .join(locale === "zh" ? "、" : ", ");
    return gt`${{ total }} builds · ${{ summary }}`;
  }
  return (item: LedgerItem, liveStatus?: string) => {
    const phase = {
      question: gt`Needs your decision`,
      approval: gt`Needs approval or an answer`,
      running: gt`Executing`,
      queued: gt`Queued`,
      dispatch: gt`Status not verified`,
      unknown: gt`Status not verified`,
      collect: gt`Result ready, not wrapped up`,
      failed: gt`Failed, needs handling`,
      bounced: gt`Returned by QA`,
      waiting: gt({ context: "work panel" })`Waiting`,
      memo: gt({ context: "work panel" })`Memo`,
      promise: item.promise?.chased
        ? gt`They are asking again`
        : item.overdue
          ? gt`You promised an answer over an hour ago`
          : gt`You promised an answer and have not given it`,
      asked: gt`Handed over to look into`,
      reply: gt`Looked into, ready to answer`,
    }[item.phase];
    // Keep historical links in the expanded card without displacing current progress.
    const active = [
      "running",
      "approval",
      "question",
      "queued",
      "dispatch",
      "unknown",
      "asked",
    ].includes(item.phase);
    const visible = item.facts.filter(
      (fact) => !(active && fact.kind === "pr" && fact.state === "closed"),
    );
    const builds = buildSummary(visible.filter((fact) => fact.kind === "build"));
    const facts = visible.flatMap((fact) => (fact.kind === "build" ? [] : (factLabel(fact) ?? [])));
    if (builds) facts.unshift(builds);
    // Use the oldest actual observation, not the task edit or the most recent successful source.
    const oldest = Math.min(
      ...visible.flatMap((fact) => {
        if (!fact.observedAt || !fact.state || fact.state === "unknown") return [];
        const time = Date.parse(fact.observedAt);
        return Number.isFinite(time) ? [time] : [];
      }),
    );
    const checked = new Date(oldest);
    const seen = Number.isFinite(oldest)
      ? checked.toLocaleString(locale, {
          ...(checked.toDateString() === new Date().toDateString()
            ? {}
            : { year: "numeric", month: "2-digit", day: "2-digit" }),
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        })
      : "--:--";
    return [
      liveStatus ?? phase,
      ...facts.slice(0, 2),
      visible.some((fact) => fact.stale) && Number.isFinite(oldest) ? gt`Outdated` : null,
      gt`Last checked ${{ seen }}`,
      item.phase === "waiting" ? item.waitFor : null,
    ]
      .filter(Boolean)
      .join(" · ");
  };
}

/** Asks for a second press when `confirm` is set: closing a task, or speaking for the user. */
function ArmedButton({
  label,
  confirm,
  run,
  disabled,
  title,
  variant = "ghost-muted",
  ...data
}: {
  label: string;
  confirm?: string;
  run: () => Promise<unknown>;
  disabled?: boolean;
  title?: string;
  variant?: "ghost-muted" | "outline" | "decision" | "decision-recommended";
  "data-ledger-action"?: string;
  "aria-describedby"?: string | undefined;
}) {
  const gt = useGT();
  const recommended = variant === "decision-recommended";
  const option = variant === "decision" || recommended;
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const text = armed ? confirm : label;
  return (
    <Button
      {...data}
      type="button"
      size={option ? "xs-option" : "xs-multiline"}
      className="min-w-0 max-w-full justify-start text-start wrap-anywhere"
      variant={armed ? (option ? "decision-confirm" : "warning-outline") : variant}
      disabled={disabled || busy}
      title={title}
      aria-label={!armed && recommended ? gt`${{ choice: label }} (recommended)` : undefined}
      onBlur={() => setArmed(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setArmed(false);
      }}
      onClick={() => {
        if (confirm && !armed) return setArmed(true);
        setArmed(false);
        setBusy(true);
        void run().finally(() => setBusy(false));
      }}
    >
      {armed && option && <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
      {option ? (
        <span className="min-w-0 flex-1">
          {!armed && recommended && (
            <span className="me-1.5 inline-block rounded bg-info/10 px-1 text-2xs leading-4 font-medium text-info-foreground">
              {gt`Recommended`}
            </span>
          )}
          {text}
        </span>
      ) : (
        text
      )}
    </Button>
  );
}

type AnswerState = "pending" | "accepted" | "stale" | "failed" | "unknown";
type Answers = ReadonlyMap<string, { state: AnswerState; snapshotAtReply: number }>;
const AnswerContext = createContext<{
  entries: Answers;
  record: (key: string, state: AnswerState) => void;
  refresh: () => void;
} | null>(null);

const answerKey = (todo: ManagerTodo) =>
  JSON.stringify([todo.id, todo.ledger?.question?.id, todo.revision]);

// A successful refresh can unlock a rejected or uncertain answer only after
// the reply. Pending and accepted answers stay locked while the question exists.
function visibleAnswers(
  saved: Answers,
  items: readonly ManagerTodo[] | undefined,
  updatedAt: number,
): Answers {
  if (!items || !updatedAt || !saved.size) return saved;
  const open = new Set(items.filter((item) => item.ledger?.question).map(answerKey));
  const visible = new Map(saved);
  for (const [key, { state, snapshotAtReply }] of saved) {
    if (
      !open.has(key) ||
      ((state === "unknown" || state === "failed") && updatedAt > snapshotAtReply)
    ) {
      visible.delete(key);
    }
  }
  return visible.size === saved.size ? saved : visible;
}

// Mounted once per environment above both surfaces. Never unlock on a cached
// snapshot, a failed refetch or a panel toggle. Only the server can clear success.
export function LedgerAnswers({
  items,
  updatedAt,
  refresh,
  children,
}: {
  items: readonly ManagerTodo[] | undefined;
  updatedAt: number;
  refresh: () => void;
  children: ReactNode;
}) {
  const [saved, setSaved] = useState<Answers>(() => new Map());
  const entries = visibleAnswers(saved, items, updatedAt);
  // A response can outlive the form and span several subscription updates.
  // Read the latest committed snapshot when the response arrives.
  const record = useStableCallback((key: string, state: AnswerState) => {
    setSaved((previous) => {
      const current = visibleAnswers(previous, items, updatedAt);
      const prior = current.get(key);
      if (state !== "pending" && prior?.state !== "pending") return current;
      const snapshotAtReply = Math.max(updatedAt, prior?.snapshotAtReply ?? 0);
      return new Map(current).set(key, { state, snapshotAtReply });
    });
  });
  return (
    <AnswerContext.Provider value={{ entries, record, refresh }}>{children}</AnswerContext.Provider>
  );
}

type QuestionProps = { todo: ManagerTodo; update: UpdateLedger; standalone?: boolean };
export function QuestionOptions(props: QuestionProps) {
  return props.todo.ledger?.question ? (
    <DecisionForm key={answerKey(props.todo)} {...props} />
  ) : null;
}

function DecisionForm({ todo, update, standalone }: QuestionProps) {
  const gt = useGT();
  const heading = useId();
  const answers = useContext(AnswerContext);
  const [local, setLocal] = useState<AnswerState | "idle">("idle");
  const key = answerKey(todo);
  const state = answers ? (answers.entries.get(key)?.state ?? "idle") : local;
  const setState = (next: AnswerState) => (answers ? answers.record(key, next) : setLocal(next));
  const question = todo.ledger?.question;
  const { id, revision } = todo;
  if (!question || !id || revision === undefined) return null;
  const card = question.card;
  const native = card?.scope === "native";
  const incomplete =
    card?.scope === "production" &&
    (!card.current.trim() ||
      !card.impact.trim() ||
      !card.rationale.trim() ||
      card.consequences.length !== question.options.length ||
      card.consequences.some((value) => !value.trim()));
  const submit = async (choice: string) => {
    if (!update || native || incomplete || state !== "idle") return;
    setState("pending");
    try {
      const result = await update({
        action: "answer",
        id,
        revision,
        questionId: question.id,
        choice,
      });
      const status =
        result && typeof result === "object" && "status" in result ? result.status : null;
      setState(
        status === "ok"
          ? "accepted"
          : status === "blocked"
            ? "failed"
            : status === "stale"
              ? "stale"
              : "unknown",
      );
    } catch {
      setState("unknown");
    }
  };
  const feedback = native
    ? gt`Use the original permission request`
    : incomplete
      ? gt`Production decision locked until impacts and rationale are complete`
      : state === "accepted"
        ? gt`Answer received`
        : state === "pending"
          ? gt`Submitting answer`
          : state === "stale"
            ? gt`Already answered or changed. Check the latest question.`
            : state === "unknown"
              ? gt`Result unknown. Refresh before answering again.`
              : state === "failed"
                ? gt`Answer rejected. Check the request.`
                : !update
                  ? gt`Answers unavailable`
                  : null;
  return (
    <div
      role="group"
      aria-labelledby={heading}
      data-ledger-question={question.id}
      className={cn(
        "mx-2.5 min-w-0 space-y-2 pt-2 pb-2.5 text-xs leading-4.5 wrap-anywhere",
        !standalone && "border-t border-border/70",
      )}
    >
      {card?.current && (
        <p>
          <strong>{gt`Current situation`}</strong> {card.current}
        </p>
      )}
      {card?.impact && (
        <p>
          <strong>{gt`If deferred`}</strong> {card.impact}
        </p>
      )}
      <p id={heading} className="font-medium text-foreground">
        {question.text}
      </p>
      {card?.rationale && (
        <p>
          <strong>{gt`Why recommended`}</strong> {card.rationale}
        </p>
      )}
      {!native &&
        question.options.map((choice, index) => {
          const effect = card?.consequences[index];
          const description = heading + "-" + index;
          return (
            <div key={choice} className="flex min-w-0 flex-col gap-1">
              <ArmedButton
                data-ledger-action="answer"
                aria-describedby={effect ? description : undefined}
                disabled={!update || incomplete || state !== "idle"}
                label={choice}
                confirm={gt`Confirm: ${{ choice }}`}
                variant={choice === question.recommended ? "decision-recommended" : "decision"}
                run={() => submit(choice)}
              />
              {effect && (
                <p id={description} className="text-muted-foreground">
                  {effect}
                </p>
              )}
            </div>
          );
        })}
      {feedback && <p role="status">{feedback}</p>}
      {answers && (state === "failed" || state === "unknown") && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-ledger-recheck=""
          onClick={answers.refresh}
        >
          {gt`Refresh`}
        </Button>
      )}
    </div>
  );
}

/** Closing, giving up and shelving are three different endings, so they are three actions. */
export function LedgerActions({
  todo,
  update,
}: {
  todo: ManagerTodo;
  update: NonNullable<UpdateLedger>;
}) {
  const gt = useGT();
  const { id, revision, ledger } = todo;
  if (!id || revision === undefined || !ledger) return null;
  const run = (action: "done" | "drop" | "memo" | "start") => () =>
    update({ action, id, revision });
  const asked = ledger.question !== null;
  return (
    <>
      {ledger.phase === "memo" ? (
        <ArmedButton
          data-ledger-action="start"
          variant="outline"
          label={gt`Start`}
          run={run("start")}
        />
      ) : (
        <>
          <ArmedButton
            data-ledger-action="done"
            label={gt({ context: "closes a task" })`Done`}
            confirm={gt`Confirm done`}
            disabled={asked}
            {...(asked ? { title: gt`Answer the open question first` } : {})}
            run={run("done")}
          />
          <ArmedButton data-ledger-action="memo" label={gt`Move to memos`} run={run("memo")} />
        </>
      )}
      <ArmedButton
        data-ledger-action="drop"
        label={gt`Give up`}
        confirm={gt`Confirm giving up`}
        run={run("drop")}
      />
    </>
  );
}

const FEISHU_LINK = /^https:\/\/(?:[a-z0-9-]+\.)*(?:feishu\.cn|larksuite\.com)\//i;

function FeishuLink({ href, label }: { href: string | null; label: string }) {
  if (!href || !FEISHU_LINK.test(href)) return null;
  return (
    <a
      className="ms-auto inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-ring"
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
    >
      <ArrowUpRightIcon className="size-3.5" aria-hidden />
    </a>
  );
}

/** What was asked, what was found, and the answer still to be sent. Sending stays with the user. */
export function PromiseDetails({ todo, update }: { todo: ManagerTodo; update: UpdateLedger }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const promise = todo.ledger?.promise;
  const { id, revision } = todo;
  const phase = todo.ledger?.phase;
  if (!promise || !id || revision === undefined) return null;
  const { draft } = promise;
  return (
    <div data-ledger-promise={id} className="space-y-1.5 px-2.5 pb-2.5 text-xs leading-4.5">
      {promise.quote && (
        <blockquote className="line-clamp-3 border-s-2 border-border ps-2 text-2xs text-muted-foreground wrap-anywhere">
          {promise.quote}
        </blockquote>
      )}
      {promise.finding && <p className="wrap-anywhere text-foreground">{promise.finding}</p>}
      {draft && (
        <p
          data-promise-draft=""
          className="rounded-lg bg-foreground/5 p-2 whitespace-pre-wrap wrap-anywhere text-foreground select-text"
        >
          {draft}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {phase === "promise" && update && (
          <ArmedButton
            data-ledger-action="investigate"
            variant="outline"
            label={gt`Have AI look into it`}
            run={() => update({ action: "investigate", id, revision })}
          />
        )}
        {phase === "promise" && todo.group === "decision" && update && (
          <ArmedButton
            data-ledger-action="snooze"
            label={gt`Remind me in 3 hours`}
            run={() => update({ action: "snooze", id, revision })}
          />
        )}
        {draft && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-promise-copy=""
            onClick={() => copyToClipboard(draft)}
          >
            {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {isCopied ? gt`Copied` : gt`Copy reply`}
          </Button>
        )}
        <FeishuLink
          href={promise.link}
          label={gt`Open the message from ${{ name: promise.person }} in Feishu`}
        />
      </div>
    </div>
  );
}

export function FeishuNotes({
  notes,
  update,
}: {
  notes: readonly ManagerFeishuNote[];
  update: UpdateLedger;
}) {
  const gt = useGT();
  const kinds = {
    know: null,
    answer: gt`Bot replied`,
    alert: gt`Bot alert`,
  };
  return (
    <>
      <ul>
        {notes.map((note) => (
          <li
            key={note.id}
            data-feishu-note={note.kind}
            className="flex items-start gap-1.5 border-b border-border/50 px-2.5 py-2 last:border-b-0"
          >
            <span className="min-w-0 flex-1 wrap-anywhere">
              <span className="block text-2xs leading-4 text-muted-foreground">
                {[kinds[note.kind], note.person, note.place, note.taskId]
                  .filter((part, index, parts) => part && parts.indexOf(part) === index)
                  .join(" · ")}
              </span>
              <span className="block text-xs leading-4.5 text-foreground">{note.summary}</span>
            </span>
            <FeishuLink
              href={note.link}
              label={gt`Open the message from ${{ name: note.person }} in Feishu`}
            />
          </li>
        ))}
      </ul>
      {update && (
        <div className="px-1.5 pt-1">
          <ArmedButton
            data-ledger-action="notes-read"
            label={gt`Mark all as read`}
            run={() => update({ action: "notes-read", noteIds: notes.map((note) => note.id) })}
          />
        </div>
      )}
    </>
  );
}

function linearQuote(item: ManagerLinearItem): GuaguaBringToChatInput {
  return {
    runId: "linear",
    questionName: item.key,
    code: item.key,
    cardKind: "linear",
    title: item.title,
    statusSummary: `${item.status} · ${item.detail}`,
    body: item.url,
  };
}

export function LinearRow({
  item,
  update,
  onBringToChat,
}: {
  item: ManagerLinearItem;
  update: UpdateLedger;
  onBringToChat: (card: GuaguaBringToChatInput) => void;
}) {
  const gt = useGT();
  const run = (decision: "start" | "memo" | "ignore") => () =>
    update!({ action: "linear", key: item.key, decision });
  const reason = {
    assigned: gt`Newly assigned to you`,
    priority: gt`Priority raised`,
    bounced: gt`Returned by QA`,
  }[item.kind];
  const priority = [
    null,
    gt({ context: "issue priority" })`Urgent`,
    gt({ context: "issue priority" })`High`,
  ][item.priority];
  return (
    <li
      data-linear-item={item.key}
      data-linear-urgent={item.urgent ? "" : undefined}
      className="border-b border-border/50 px-2.5 py-2 last:border-b-0"
    >
      <p className="flex min-w-0 items-center gap-1.5 text-2xs leading-4 text-muted-foreground">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            item.urgent ? "bg-warning" : "bg-muted-foreground",
          )}
        />
        <span className="shrink-0 font-medium tabular-nums">{item.key}</span>
        <span className="min-w-0 truncate">
          {[priority, item.status, reason].filter(Boolean).join(" · ")}
        </span>
      </p>
      <p className="mt-0.5 text-xs leading-4.5 font-medium wrap-anywhere text-foreground">
        {item.title}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        {update && (
          <>
            <ArmedButton
              data-ledger-action="linear-start"
              variant="outline"
              label={gt`Start`}
              run={run("start")}
            />
            <ArmedButton
              data-ledger-action="linear-memo"
              label={gt`Move to memos`}
              run={run("memo")}
            />
            <ArmedButton
              data-ledger-action="linear-ignore"
              label={gt`Ignore`}
              run={run("ignore")}
            />
          </>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={() => onBringToChat(linearQuote(item))}
        >{gt`Quote`}</Button>
        {item.url && (
          <a
            className="ms-auto inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-ring"
            href={item.url}
            target="_blank"
            rel="noreferrer"
            aria-label={gt`Open ${{ key: item.key }} in Linear`}
          >
            <ArrowUpRightIcon className="size-3.5" aria-hidden />
          </a>
        )}
      </div>
    </li>
  );
}
