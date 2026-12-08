import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import type {
  EnvironmentId,
  ThreadId,
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunsSnapshot,
} from "@t3tools/contracts";

export type GuaguaRelayTab = "needs" | "working" | "brief";

export type GuaguaCardKind =
  | "feishu"
  | "pr"
  | "handoff"
  | "shadow_exit"
  | "brief"
  | "linear"
  | "alert"
  | "other";

const ORPHAN_CHILD_MAX_AGE_MS = 24 * 3_600_000;

export interface GuaguaQuestionChoice {
  readonly value: string;
  readonly description: string | null;
  readonly requireReason: boolean;
}

export interface GuaguaQuestionLink {
  readonly label: string;
  readonly url: string;
}

interface GuaguaQuestionCardBase {
  readonly key: string;
  readonly code: string;
  readonly runId: string;
  readonly questionName: string;
  readonly workflow: string;
  readonly askedAt: string;
  readonly title: string;
  readonly body: string | null;
  readonly choices: ReadonlyArray<GuaguaQuestionChoice>;
  readonly links: ReadonlyArray<GuaguaQuestionLink>;
}

export interface GuaguaFeishuCard extends GuaguaQuestionCardBase {
  readonly kind: "feishu";
  readonly targetLabel: string | null;
  readonly senderName: string;
  readonly quote: string;
  readonly summary: string;
  readonly steadyDraft: string;
  readonly shortDraft: string;
  readonly shadowMode: boolean;
  readonly urgency: string | null;
  readonly steadyChoiceValue: string | null;
  readonly shortChoiceValue: string | null;
  readonly editSendChoiceValue: string | null;
  readonly dismissChoiceValue: string | null;
}

export interface GuaguaPrCard extends GuaguaQuestionCardBase {
  readonly kind: "pr";
  readonly repository: string | null;
  readonly prNumber: number | null;
  readonly prTitle: string;
  readonly prUrl: string | null;
  readonly headSha: string | null;
  readonly statusSummary: string | null;
  readonly shadowMode: boolean;
}

export interface GuaguaHandoffCard extends GuaguaQuestionCardBase {
  readonly kind: "handoff";
  readonly threadId: ThreadId | null;
  readonly taskTitle: string;
  readonly summary: string;
  readonly changes: ReadonlyArray<string>;
  readonly needsDecision: string;
  readonly prUrl: string | null;
  readonly handoffStatus: "completed" | "blocked";
  readonly ackChoiceValue: string | null;
  readonly rejectChoiceValue: string | null;
}

export interface GuaguaGenericDecisionCard extends GuaguaQuestionCardBase {
  readonly kind: "shadow_exit" | "other";
  readonly subtitle: string | null;
}

export type GuaguaNeedsWorkflowCard =
  | GuaguaFeishuCard
  | GuaguaPrCard
  | GuaguaHandoffCard
  | GuaguaGenericDecisionCard;

export interface GuaguaOrphanChildItem {
  readonly kind: "orphan-child";
  readonly key: string;
  readonly threadId: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly title: string | null;
  readonly state: "completed" | "stuck";
  readonly updatedAt: string;
  readonly errorDetail: string | null;
}

export type GuaguaNeedsItem = GuaguaNeedsWorkflowCard | GuaguaOrphanChildItem;

export interface GuaguaWorkingRunItem {
  readonly kind: "workflow-run";
  readonly key: string;
  readonly code: string;
  readonly runId: string;
  readonly workflow: string;
  readonly title: string;
  readonly detail: string | null;
  readonly status: WorkflowRun["status"];
  readonly updatedAt: string;
  readonly subjectUrl: string | null;
}

export interface GuaguaWorkingThreadItem {
  readonly kind: "child-thread";
  readonly key: string;
  readonly code: string;
  readonly threadId: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly title: string | null;
  readonly updatedAt: string;
}

export type GuaguaWorkingItem = GuaguaWorkingRunItem | GuaguaWorkingThreadItem;

export interface GuaguaSummaryCard extends GuaguaQuestionCardBase {
  readonly kind: "brief" | "linear" | "alert";
  readonly summaryLines: ReadonlyArray<string>;
  readonly severity: "error" | "warning" | "info" | null;
  readonly component: string | null;
  readonly detail: string | null;
  readonly hint: string | null;
  readonly ackChoiceValue: string | null;
}

export interface GuaguaRelayCounts {
  readonly needs: number;
  readonly workflowNeeds: number;
  readonly orphanNeeds: number;
  readonly working: number;
  readonly brief: number;
  readonly alerts: number;
  readonly unlistedOpenQuestions: number;
  readonly total: number;
}

export interface GuaguaRelayViewModel {
  readonly needs: ReadonlyArray<GuaguaNeedsItem>;
  readonly working: ReadonlyArray<GuaguaWorkingItem>;
  readonly briefs: ReadonlyArray<GuaguaSummaryCard>;
  readonly alerts: ReadonlyArray<GuaguaSummaryCard>;
  readonly counts: GuaguaRelayCounts;
}

/** Minimal EnvironmentThreadShell subset needed for the pure-frontend child-thread fallback. */
export interface GuaguaChildThreadCandidate {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly delegatedFrom: unknown;
  readonly workflowRun: unknown;
  readonly lineage: {
    readonly relationshipToParent?: string | null | undefined;
    readonly sideChat?: boolean | undefined;
    readonly workflowStep?: boolean | undefined;
  };
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
  readonly settledAt?: string | null | undefined;
  readonly updatedAt: string;
  readonly source: {
    readonly createdBy: string;
    readonly creationSource: string;
    readonly status: string;
    readonly activityRunStatus?: string | null | undefined;
    readonly lastError?: string | null | undefined;
  };
}

/** Binary code-point comparison matching SQLite `ORDER BY` & `guagua_inbox.mjs` 1:1. */
function compareCodePoint(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function readString(record: Readonly<Record<string, unknown>> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function readNumber(record: Readonly<Record<string, unknown>> | null, key: string): number | null {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readStringArray(
  record: Readonly<Record<string, unknown>> | null,
  key: string,
): ReadonlyArray<string> {
  const value = record?.[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function isActiveRunStatus(status: WorkflowRun["status"]): boolean {
  return status === "running" || status === "waiting" || status === "paused";
}

function classifyGuaguaQuestionKind(
  question: WorkflowQuestion,
  run: WorkflowRun | undefined,
): GuaguaCardKind {
  const request = asRecord(question.request);
  const data = asRecord(request?.data);
  const explicit = readString(data, "guaguaCardKind");
  if (
    explicit === "feishu" ||
    explicit === "pr" ||
    explicit === "handoff" ||
    explicit === "shadow_exit" ||
    explicit === "brief" ||
    explicit === "linear" ||
    explicit === "alert"
  ) {
    return explicit;
  }

  const workflow = run?.workflow ?? "";
  if (workflow === "guagua-feishu-topic") return "feishu";
  if (workflow === "guagua-pr-watch") return "pr";
  if (workflow === "guagua-handoff" || question.kind === "handoff") return "handoff";
  if (workflow === "guagua-shadow-exit") return "shadow_exit";
  if (workflow === "guagua-brief-card" || question.kind === "brief") return "brief";
  if (workflow === "guagua-linear-triage" || question.kind === "triage") return "linear";
  if (question.kind === "health" || workflow.endsWith("-alert")) return "alert";
  return "other";
}

function isNeedsDecisionKind(kind: GuaguaCardKind): boolean {
  return (
    kind === "feishu" ||
    kind === "pr" ||
    kind === "handoff" ||
    kind === "shadow_exit" ||
    kind === "other"
  );
}

function filterActiveSnapshotQuestions(
  snapshot: WorkflowRunsSnapshot,
  runsById: ReadonlyMap<string, WorkflowRun>,
): {
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly unlistedCount: number;
} {
  const active: WorkflowQuestion[] = [];
  let unlistedCount = 0;
  for (const question of snapshot.questions) {
    const run = runsById.get(question.runId);
    if (run !== undefined) {
      if (!isActiveRunStatus(run.status) || run.endedAt !== null) continue;
      active.push(question);
    } else {
      // Run fell outside snapshot's recent runs window, yet question is still open on the server.
      unlistedCount += 1;
      active.push(question);
    }
  }
  return { questions: active, unlistedCount };
}

const FORBIDDEN_FEISHU_DRAFT_PATTERNS: ReadonlyArray<RegExp> = [
  /`{3,}|~{3,}/,
  /<!--|-->|<\/?[a-z!][^>]*>/i,
  /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|lin_api_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16})\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9._-]{20,}/i,
  /(?:\/Users\/|\/etc\/|\/var\/|~\/\.|\.ssh\/|statev2\.sqlite|\.ze-code)/i,
  /\b(?:file|javascript|data|vbscript):/i,
];

const FEISHU_DRAFT_URL_RE = /https?:\/\/[^\s<>()[\]"'`,;]+/gi;

function isAllowedFeishuDraftUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "feishu.cn" || host.endsWith(".feishu.cn")) return true;
    if (host === "larksuite.com" || host.endsWith(".larksuite.com")) return true;
    if (host === "linear.app" || host.endsWith(".linear.app")) return true;
    if (host === "github.com") {
      const firstSeg = parsed.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
      return firstSeg === "flowgpt";
    }
    return false;
  } catch {
    return false;
  }
}

export type FeishuDraftValidationIssue =
  | "empty"
  | "too_long"
  | "forbidden_content"
  | "disallowed_url";

export interface FeishuDraftValidationResult {
  readonly normalizedText: string;
  readonly charCount: number;
  readonly issue: FeishuDraftValidationIssue | null;
}

/**
 * Mirrors workflow-side `sanitizeDraftText` normalization and checks so the rail's live counter
 * and pre-submit guard match the backend 1:1 (stripping control chars & @all/@所有人/`<at>` tags
 * before counting against the 800-char cap and rejecting suspicious patterns or unallowlisted URLs).
 */
export function validateFeishuEditDraft(raw: string, maxChars = 800): FeishuDraftValidationResult {
  const normalizedText = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/<at\b[^>]*>.*?<\/at>/gi, "")
    .replace(/@所有人|@all\b/gi, "")
    .trim();
  const charCount = normalizedText.length;
  if (charCount === 0) {
    return { normalizedText, charCount, issue: "empty" };
  }
  if (charCount > maxChars) {
    return { normalizedText, charCount, issue: "too_long" };
  }
  for (const pattern of FORBIDDEN_FEISHU_DRAFT_PATTERNS) {
    if (pattern.test(normalizedText)) {
      return { normalizedText, charCount, issue: "forbidden_content" };
    }
  }
  const urls = normalizedText.match(FEISHU_DRAFT_URL_RE) ?? [];
  for (const url of urls) {
    const cleaned = url.replace(/[.,!?;:）)】」》]+$/, "");
    if (!isAllowedFeishuDraftUrl(cleaned)) {
      return { normalizedText, charCount, issue: "disallowed_url" };
    }
  }
  return { normalizedText, charCount, issue: null };
}

function parseIsoMs(raw: string | null | undefined): number {
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function recordCutoff(map: Map<ThreadId, number>, threadId: string, cutoffMs: number): void {
  if (cutoffMs <= 0) return;
  const key = threadId as ThreadId;
  const prev = map.get(key) ?? 0;
  if (cutoffMs > prev) {
    map.set(key, cutoffMs);
  }
}

export interface GuaguaRelaySnapshotSummary {
  readonly pendingDecisionCount: number;
  readonly coveredHandoffCutoffByThreadId: ReadonlyMap<ThreadId, number>;
}

/**
 * Single-pass summary computing pending decision count and per-thread `guagua-handoff`
 * fixed initial-report cutoffs (never `updatedAt`/`endedAt`, so later acks never hide new receipts).
 */
export function summarizeGuaguaRelaySnapshot(
  snapshot: WorkflowRunsSnapshot | null | undefined,
): GuaguaRelaySnapshotSummary {
  const coveredHandoffCutoffByThreadId = new Map<ThreadId, number>();
  if (!snapshot) {
    return { pendingDecisionCount: 0, coveredHandoffCutoffByThreadId };
  }
  const runsById = new Map<string, WorkflowRun>();
  for (const run of snapshot.runs) {
    runsById.set(run.runId, run);
    if (run.workflow === "guagua-handoff") {
      // Fixed initial report time only — never updatedAt/endedAt so later ack/close cannot swallow follow-ups.
      const runCutoffMs = parseIsoMs(run.startedAt);
      for (const tag of run.tags ?? []) {
        if (tag.startsWith("thread:") && tag.length > "thread:".length) {
          recordCutoff(coveredHandoffCutoffByThreadId, tag.slice("thread:".length), runCutoffMs);
        }
      }
      if (run.subject?.kind === "thread" && run.subject.key) {
        recordCutoff(coveredHandoffCutoffByThreadId, run.subject.key, runCutoffMs);
      }
    }
  }

  for (const question of snapshot.questions) {
    const run = runsById.get(question.runId);
    const data = asRecord(asRecord(question.request)?.data);
    const isHandoffQuestion =
      run?.workflow === "guagua-handoff" || readString(data, "guaguaCardKind") === "handoff";
    if (!isHandoffQuestion) continue;
    const tid = readString(data, "threadId");
    if (!tid) continue;
    // Fixed initial report timestamp: prefer `data.reportedAtIso`, else `question.askedAt`.
    const cutoffMs = parseIsoMs(readString(data, "reportedAtIso")) || parseIsoMs(question.askedAt);
    recordCutoff(coveredHandoffCutoffByThreadId, tid, cutoffMs);
  }

  const { questions } = filterActiveSnapshotQuestions(snapshot, runsById);
  let pendingDecisionCount = 0;
  for (const question of questions) {
    const kind = classifyGuaguaQuestionKind(question, runsById.get(question.runId));
    if (isNeedsDecisionKind(kind)) pendingDecisionCount += 1;
  }
  return { pendingDecisionCount, coveredHandoffCutoffByThreadId };
}

/** Fast count selector for sidebar & header badges — counts open workflow decision questions. */
export function countGuaguaPendingDecisions(
  snapshot: WorkflowRunsSnapshot | null | undefined,
): number {
  return summarizeGuaguaRelaySnapshot(snapshot).pendingDecisionCount;
}

function isAgentCreatedChildThread(
  thread: GuaguaChildThreadCandidate,
  environmentId: EnvironmentId | null | undefined,
  activeThreadId: ThreadId | null | undefined,
): boolean {
  if (environmentId != null && thread.environmentId !== environmentId) return false;
  if (activeThreadId != null && thread.id === activeThreadId) return false;
  if (thread.archivedAt != null) return false;
  if (thread.settledOverride === "settled") return false;
  if (thread.settledAt != null && thread.settledOverride !== "active") return false;
  if (thread.workflowRun != null) return false;
  if (thread.lineage.workflowStep === true) return false;
  if (thread.lineage.sideChat === true) return false;
  return (
    thread.source.createdBy === "agent" ||
    thread.source.creationSource === "mcp" ||
    thread.delegatedFrom != null
  );
}

function readThreadIdFromQuestionData(question: WorkflowQuestion): string | null {
  const data = asRecord(asRecord(question.request)?.data);
  return readString(data, "threadId");
}

function isRunActiveForWorkingTab(run: WorkflowRun): boolean {
  if (!isActiveRunStatus(run.status) || run.endedAt !== null) {
    return false;
  }
  if (
    run.status !== "running" &&
    (run.workflow === "guagua-feishu" ||
      run.workflow === "guagua-pr" ||
      run.workflow === "guagua-linear" ||
      run.workflow === "guagua-brief")
  ) {
    return false;
  }
  return true;
}

/**
 * Pure structured adapter mapping `workflowsLive` snapshots + optional thread shells into the
 * 3-tab right-hand Guagua activity rail (`needs` / `working` / `brief`), with deterministic
 * binary-codepoint short codes (`F1/P1/W1/S1/Q1/R1/B1/L1/A1`) matching `guagua_inbox.mjs`.
 */
export function adaptGuaguaRelayModel(input: {
  readonly snapshot: WorkflowRunsSnapshot | null | undefined;
  readonly snapshotSummary?: GuaguaRelaySnapshotSummary | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threads?: ReadonlyArray<GuaguaChildThreadCandidate> | undefined;
  readonly activeThreadId?: ThreadId | null | undefined;
  readonly dismissedOrphans?: Readonly<Record<string, string>> | undefined;
  readonly nowMs?: number | undefined;
}): GuaguaRelayViewModel {
  const snapshot = input.snapshot;
  const runs = snapshot?.runs ?? [];
  const nowMs = input.nowMs ?? Date.now();
  const dismissedOrphans = input.dismissedOrphans ?? {};

  const runsById = new Map<string, WorkflowRun>();
  for (const run of runs) {
    runsById.set(run.runId, run);
  }

  const { questions: activeQuestions, unlistedCount } = snapshot
    ? filterActiveSnapshotQuestions(snapshot, runsById)
    : { questions: [], unlistedCount: 0 };

  // Deterministic binary code-point ordering matching SQLite & `guagua_inbox.mjs`.
  const orderedQuestions = [...activeQuestions].sort(
    (left, right) =>
      compareCodePoint(left.askedAt, right.askedAt) ||
      compareCodePoint(left.runId, right.runId) ||
      compareCodePoint(left.name, right.name),
  );

  const openRunIds = new Set<string>();
  const { coveredHandoffCutoffByThreadId } =
    input.snapshotSummary ?? summarizeGuaguaRelaySnapshot(snapshot);

  const counters = { F: 0, P: 0, W: 0, S: 0, Q: 0, R: 0, B: 0, L: 0, A: 0 };
  const nextCode = (prefix: keyof typeof counters) => {
    counters[prefix] += 1;
    return `${prefix}${counters[prefix]}`;
  };

  const needs: GuaguaNeedsItem[] = [];
  const briefs: GuaguaSummaryCard[] = [];
  const alerts: GuaguaSummaryCard[] = [];

  for (const question of orderedQuestions) {
    openRunIds.add(question.runId);
    const run = runsById.get(question.runId);
    const view = readWorkflowQuestion(question);
    const data = asRecord(asRecord(question.request)?.data);
    const kind = classifyGuaguaQuestionKind(question, run);
    const key = `${question.runId}:${question.name}`;
    const workflow = run?.workflow ?? "";

    const base: Omit<GuaguaQuestionCardBase, "code"> = {
      key,
      runId: question.runId,
      questionName: question.name,
      workflow,
      askedAt: question.askedAt,
      title: view.title,
      body: view.body,
      choices: view.choices,
      links: view.links,
    };

    if (kind === "feishu") {
      const shadowMode = data?.shadowMode === true;
      const steadyChoice = view.choices.find((c) => c.value.includes("稳妥"))?.value ?? null;
      const shortChoice = view.choices.find((c) => c.value.includes("简短"))?.value ?? null;
      const editSendChoice = view.choices.find((c) => c.value === "edit_send")?.value ?? null;
      const dismissChoice =
        view.choices.find((c) => c.value.startsWith("暂不回复") || c.value.includes("忽略"))
          ?.value ?? null;

      needs.push({
        ...base,
        kind: "feishu",
        code: nextCode("F"),
        targetLabel: readString(data, "targetLabel"),
        senderName: readString(data, "senderName") ?? "",
        quote: readString(data, "quote") ?? "",
        summary: readString(data, "summary") ?? "",
        steadyDraft: readString(data, "steadyDraft") ?? "",
        shortDraft: readString(data, "shortDraft") ?? "",
        shadowMode,
        urgency: readString(data, "urgency"),
        steadyChoiceValue: steadyChoice,
        shortChoiceValue: shortChoice,
        editSendChoiceValue: editSendChoice,
        dismissChoiceValue: dismissChoice,
      });
      continue;
    }

    if (kind === "pr") {
      const prNumber = readNumber(data, "number");
      const prTitle = readString(data, "prTitle") ?? view.title;
      needs.push({
        ...base,
        kind: "pr",
        code: nextCode("P"),
        repository: readString(data, "repository"),
        prNumber,
        prTitle,
        prUrl: readString(data, "prUrl") ?? view.links[0]?.url ?? null,
        headSha: readString(data, "headSha"),
        statusSummary: readString(data, "statusSummary"),
        shadowMode: data?.shadowMode === true,
      });
      continue;
    }

    if (kind === "handoff") {
      const rawThreadId = readThreadIdFromQuestionData(question);
      const handoffStatus =
        readString(data, "status") === "blocked" ? ("blocked" as const) : ("completed" as const);
      needs.push({
        ...base,
        kind: "handoff",
        code: nextCode("W"),
        threadId: rawThreadId ? (rawThreadId as ThreadId) : null,
        taskTitle: readString(data, "title") ?? view.title,
        summary: readString(data, "summary") ?? "",
        changes: readStringArray(data, "changes"),
        needsDecision: readString(data, "needsDecision") ?? "",
        prUrl: readString(data, "prUrl") ?? view.links[0]?.url ?? null,
        handoffStatus,
        ackChoiceValue:
          view.choices.find((c) => c.value === "已知晓")?.value ?? view.choices[0]?.value ?? null,
        rejectChoiceValue:
          view.choices.find((c) => c.value === "打回重做" || c.requireReason)?.value ?? null,
      });
      continue;
    }

    if (kind === "shadow_exit" || kind === "other") {
      needs.push({
        ...base,
        kind,
        code: nextCode(kind === "shadow_exit" ? "S" : "Q"),
        subtitle: workflow || question.kind || null,
      });
      continue;
    }

    const ackChoiceValue =
      view.choices.find((c) => c.value.startsWith("已知晓"))?.value ??
      view.choices[0]?.value ??
      null;

    if (kind === "brief" || kind === "linear") {
      briefs.push({
        ...base,
        kind,
        code: nextCode(kind === "brief" ? "B" : "L"),
        summaryLines: readStringArray(data, "summaryLines"),
        severity: null,
        component: null,
        detail: null,
        hint: null,
        ackChoiceValue,
      });
      continue;
    }

    const rawSeverity = readString(data, "severity");
    alerts.push({
      ...base,
      kind: "alert",
      code: nextCode("A"),
      summaryLines: [],
      severity:
        rawSeverity === "error" || rawSeverity === "warning" || rawSeverity === "info"
          ? rawSeverity
          : "warning",
      component: readString(data, "component"),
      detail: readString(data, "detail"),
      hint: readString(data, "hint"),
      ackChoiceValue,
    });
  }

  const workflowNeedsCount = needs.length;

  const working: GuaguaWorkingItem[] = [];
  for (const run of runs) {
    if (openRunIds.has(run.runId)) continue;
    if (!isRunActiveForWorkingTab(run)) continue;
    working.push({
      kind: "workflow-run",
      key: `run:${run.runId}`,
      code: nextCode("R"),
      runId: run.runId,
      workflow: run.workflow,
      title: run.title || run.workflow,
      detail: run.detail,
      status: run.status,
      updatedAt: run.updatedAt,
      subjectUrl: run.subject?.url ?? null,
    });
  }

  // Scoped pure-frontend fallback: same environment, active or updated within 24h, non-dismissed.
  const threads = input.threads ?? [];
  let orphanNeedsCount = 0;
  for (const thread of threads) {
    if (!isAgentCreatedChildThread(thread, input.environmentId, input.activeThreadId)) continue;
    const status = thread.source.status;
    const activity = thread.source.activityRunStatus;
    const hasPendingRequest = thread.hasPendingApprovals || thread.hasPendingUserInput;

    const isActivelyRunning =
      activity === "preparing" ||
      activity === "starting" ||
      activity === "running" ||
      activity === "waiting" ||
      status === "running" ||
      status === "starting" ||
      status === "preparing";

    if (isActivelyRunning && !hasPendingRequest) {
      working.push({
        kind: "child-thread",
        key: `thread-working:${thread.id}`,
        code: nextCode("R"),
        threadId: thread.id,
        environmentId: thread.environmentId,
        title: thread.title.trim() || null,
        updatedAt: thread.updatedAt,
      });
      continue;
    }

    const updatedMs = Date.parse(thread.updatedAt);
    const coveredCutoffMs = coveredHandoffCutoffByThreadId.get(thread.id);
    if (
      coveredCutoffMs !== undefined &&
      Number.isFinite(updatedMs) &&
      updatedMs <= coveredCutoffMs
    ) {
      continue;
    }

    if (!Number.isFinite(updatedMs) || nowMs - updatedMs > ORPHAN_CHILD_MAX_AGE_MS) {
      continue;
    }

    const dismissKey = `${thread.environmentId}:${thread.id}`;
    if (dismissedOrphans[dismissKey] === thread.updatedAt) {
      continue;
    }

    const isStuck = status === "failed" || status === "interrupted" || hasPendingRequest;
    const isCompleted = status === "completed";
    if (!isStuck && !isCompleted) continue;

    orphanNeedsCount += 1;
    needs.push({
      kind: "orphan-child",
      key: `orphan:${thread.id}`,
      threadId: thread.id,
      environmentId: thread.environmentId,
      title: thread.title.trim() || null,
      state: isStuck ? "stuck" : "completed",
      updatedAt: thread.updatedAt,
      errorDetail: thread.source.lastError?.trim() || null,
    });
  }

  const briefCount = briefs.length + alerts.length;
  return {
    needs,
    working,
    briefs,
    alerts,
    counts: {
      needs: needs.length,
      workflowNeeds: workflowNeedsCount,
      orphanNeeds: orphanNeedsCount,
      working: working.length,
      brief: briefCount,
      alerts: alerts.length,
      unlistedOpenQuestions: unlistedCount,
      total: needs.length + working.length + briefCount,
    },
  };
}
