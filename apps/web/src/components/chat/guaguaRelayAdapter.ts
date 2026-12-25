import type {
  GuaguaExecutionOutcome,
  GuaguaTrackedSubmission,
  GuaguaExecutionReceipt,
} from "../../backgroundRelayStore";
import { m, type MessageResolver } from "../../i18n/messages";
import { readWorkflowQuestion } from "@t3tools/client-runtime/workflows";
import { msg } from "gt-react";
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

interface GuaguaQuestionChoice {
  readonly value: string;
  readonly description: string | null;
  readonly requireReason: boolean;
}

interface GuaguaQuestionLink {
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

interface FeishuRoute {
  readonly messageCount?: number | null;
  readonly context?: string | null;
  readonly messageAt?: string | null;
  readonly clusterKey?: string | null;
  readonly topicKey?: string | null;
  readonly chatId?: string | null;
  readonly messageVersion?: number | null;
}

export interface GuaguaFeishuCard extends GuaguaQuestionCardBase, FeishuRoute {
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
}

type GuaguaNeedsWorkflowCard =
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
  readonly state: "stuck";
  readonly updatedAt: string;
  readonly errorDetail: string | null;
}

export type GuaguaNeedsItem = GuaguaNeedsWorkflowCard | GuaguaOrphanChildItem;

export type GuaguaWorkflowKind =
  | "pr_watch"
  | "feishu"
  | "brief"
  | "handoff"
  | "linear"
  | "shadow_exit"
  | "alert"
  | "other";

export type GuaguaWorkingStepKind =
  | "recheck_wait"
  | "ci_checks"
  | "retry_wait"
  | "watching"
  | "paused"
  | "running";

interface GuaguaWorkingRunItem {
  readonly kind: "workflow-run";
  readonly key: string;
  readonly code: string;
  readonly runId: string;
  readonly workflow: string;
  readonly workflowKind: GuaguaWorkflowKind;
  readonly title: string;
  readonly subtitle: string | null;
  readonly detail: string | null;
  readonly stepKind: GuaguaWorkingStepKind;
  readonly statusTone: "warning" | "info" | "muted";
  readonly shadowMode: boolean;
  readonly status: WorkflowRun["status"];
  readonly updatedAt: string;
  readonly subjectUrl: string | null;
  /** Preview-stage Feishu topic tags (topic v7+): who wrote, where, and what, before any draft. */
  readonly feishuPreview?: GuaguaFeishuPreview | null;
}

interface GuaguaWorkingThreadItem {
  readonly completed?: boolean;
  readonly kind: "child-thread";
  readonly key: string;
  readonly code: string;
  readonly threadId: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly title: string | null;
  readonly updatedAt: string;
}

export type GuaguaWorkingItem = GuaguaWorkingRunItem | GuaguaWorkingThreadItem;

export type GuaguaBriefMetricTone = "ok" | "info" | "warning" | "error";

interface GuaguaBriefMetric {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly subtext: string | null;
  readonly tone: GuaguaBriefMetricTone;
}

interface GuaguaBriefAlert {
  readonly label: string;
  readonly tone: "warning" | "error";
}

export interface GuaguaSummaryCard extends GuaguaQuestionCardBase {
  readonly kind: "brief" | "linear" | "alert";
  readonly dateLabel: string | null;
  readonly briefMetrics: ReadonlyArray<GuaguaBriefMetric>;
  readonly briefAlerts: ReadonlyArray<GuaguaBriefAlert>;
  readonly summaryLines: ReadonlyArray<string>;
  readonly shadowMode: boolean;
  readonly severity: "error" | "warning" | "info" | null;
  readonly component: string | null;
  readonly detail: string | null;
  readonly hint: string | null;
  readonly ackChoiceValue: string | null;
}

interface GuaguaRelayCounts {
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
  readonly results?: ReadonlyArray<GuaguaWorkingThreadItem>;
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
    readonly parentThreadId?: ThreadId | null | undefined;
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
    readonly latestRunStopRequested?: boolean | undefined;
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
  const revisions = new Map<string, number>();
  for (const run of runsById.values()) {
    if (run.workflow !== "guagua-feishu-topic" || !isRunActiveForWorkingTab(run)) continue;
    const preview = readFeishuPreviewTags(run.tags);
    if (preview?.topicKey && preview.messageVersion) {
      revisions.set(
        preview.topicKey,
        Math.max(revisions.get(preview.topicKey) ?? 0, preview.messageVersion),
      );
    }
  }
  // The replacement question can arrive before the old run disappears, even without tags.
  const newest = new Map<string, WorkflowQuestion>();
  for (const question of snapshot.questions) {
    const run = runsById.get(question.runId);
    if (run && (!isActiveRunStatus(run.status) || run.endedAt !== null)) continue;
    if (classifyGuaguaQuestionKind(question, run) !== "feishu") continue;
    const data = asRecord(asRecord(question.request)?.data);
    const topic = readString(data, "topicKey") ?? readFeishuPreviewTags(run?.tags)?.topicKey;
    if (!topic) continue;
    const version = readNumber(data, "messageVersion") ?? 0;
    const current = revisions.get(topic) ?? 0;
    if (
      version < current ||
      (version === current && (newest.get(topic)?.askedAt ?? "") > question.askedAt)
    )
      continue;
    revisions.set(topic, version);
    newest.set(topic, question);
  }
  const active: WorkflowQuestion[] = [];
  let unlistedCount = 0;
  for (const question of snapshot.questions) {
    const run = runsById.get(question.runId);
    if (revisions.size > 0 && classifyGuaguaQuestionKind(question, run) === "feishu") {
      const data = asRecord(asRecord(question.request)?.data);
      const topic = readString(data, "topicKey") ?? readFeishuPreviewTags(run?.tags)?.topicKey;
      if (topic && newest.get(topic) !== question) continue;
    }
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
  /(?:\/Users\/|\/etc\/|\/var\/|~\/\.|\.ssh\/|statev2\.sqlite|\.z[e3]-code)/i,
  /\b(?:file|javascript|data|vbscript):/i,
];

const FEISHU_DRAFT_URL_RE = /https?:\/\/[^\s<>()[\]"'`,;]+/gi;

const GITHUB_OWNER_RE = /^[a-z0-9](?:[a-z0-9-]{0,38})$/i;
const GITHUB_REPO_RE = /^[a-z0-9._-]{1,100}$/i;

function isAllowedFeishuDraftUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username !== "" || parsed.password !== "") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "feishu.cn" || host.endsWith(".feishu.cn")) return true;
    if (host === "larksuite.com" || host.endsWith(".larksuite.com")) return true;
    if (host === "linear.app" || host.endsWith(".linear.app")) return true;
    if (host === "github.com") {
      if (parsed.protocol !== "https:" || parsed.port !== "") return false;
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (segments.length < 2) return false;
      const [owner, repo] = segments;
      if (
        owner === undefined ||
        repo === undefined ||
        owner === "." ||
        owner === ".." ||
        repo === "." ||
        repo === ".."
      ) {
        return false;
      }
      return GITHUB_OWNER_RE.test(owner) && GITHUB_REPO_RE.test(repo);
    }
    return false;
  } catch {
    return false;
  }
}

type FeishuDraftValidationIssue = "empty" | "too_long" | "forbidden_content" | "disallowed_url";

interface FeishuDraftValidationResult {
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
  /** Open Feishu reply cards only: the count the Feishu-focused rail and sidebar badge show. */
  readonly pendingFeishuCount?: number;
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
    return { pendingDecisionCount: 0, pendingFeishuCount: 0, coveredHandoffCutoffByThreadId };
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
    if (run?.workflow !== "guagua-handoff") continue;
    const data = asRecord(asRecord(question.request)?.data);
    const tid = readString(data, "threadId");
    if (!tid) continue;
    // Always pin strictly to `run.startedAt` (skip invalid timestamps on both open & closed paths)
    // so open and acknowledged/closed states share the exact same cutoff without ever shifting.
    const cutoffMs = parseIsoMs(run.startedAt);
    recordCutoff(coveredHandoffCutoffByThreadId, tid, cutoffMs);
  }

  const { questions } = filterActiveSnapshotQuestions(snapshot, runsById);
  let pendingDecisionCount = 0;
  let pendingFeishuCount = 0;
  for (const question of questions) {
    const kind = classifyGuaguaQuestionKind(question, runsById.get(question.runId));
    if (isNeedsDecisionKind(kind)) pendingDecisionCount += 1;
    if (kind === "feishu") pendingFeishuCount += 1;
  }
  return { pendingDecisionCount, pendingFeishuCount, coveredHandoffCutoffByThreadId };
}

const VIDEO_TAG_RE = /<video\b([^>]*)>(?:<\/video>)?/gi;
const VIDEO_DURATION_ATTR_RE = /\bduration\s*=\s*["']([^"']+)["']/i;
const IMAGE_TAG_RE = /<(?:image|img)\b[^>]*>(?:<\/(?:image|img)>)?/gi;
const FILE_TAG_RE = /<file\b[^>]*>(?:<\/file>)?/gi;
const AUDIO_TAG_RE = /<audio\b[^>]*>(?:<\/audio>)?/gi;
const BARE_URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
const TRAILING_URL_PUNCT_RE = /[.,;:!?)]+$/;

/**
 * Compacts raw media tags and long bare URLs in Feishu quotes so legacy or unformatted cards
 * never overflow horizontally or clutter the quote block.
 */
export function compactGuaguaQuoteText(raw: string): string {
  return raw
    .replace(VIDEO_TAG_RE, (_match, attrs: string) => {
      const duration = VIDEO_DURATION_ATTR_RE.exec(attrs)?.[1]?.trim();
      return duration ? `<视频 ${duration}>` : "<视频>";
    })
    .replace(IMAGE_TAG_RE, "<图片>")
    .replace(FILE_TAG_RE, "<文件>")
    .replace(AUDIO_TAG_RE, "<语音>")
    .replace(BARE_URL_RE, (url) => {
      const trailing = TRAILING_URL_PUNCT_RE.exec(url)?.[0] ?? "";
      return `<链接>${trailing}`;
    })
    .replace(/\s+/g, " ")
    .trim();
}

const SHADOW_MARKER_RE = /\[影子\]|（影子期）|\(影子期\)|影子仅记录|影子安全期/;
const LEADING_DECORATOR_RE = /^(?:\[(?:影子|PR|飞书|完工|阻塞|P[0-2])\]\s*)+/;
const TRAILING_MODE_SUFFIX_RE = /\s*[（(](?:影子期|实操期|试跑)[）)]\s*$/;

function hasShadowMarker(
  rawTitle: string,
  data: Readonly<Record<string, unknown>> | null,
): boolean {
  return data?.shadowMode === true || SHADOW_MARKER_RE.test(rawTitle);
}

function stripGuaguaTitleDecorators(raw: string): string {
  return raw
    .replace(LEADING_DECORATOR_RE, "")
    .replace(TRAILING_MODE_SUFFIX_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyWorkflowKind(workflow: string): GuaguaWorkflowKind {
  if (workflow === "guagua-pr-watch" || workflow === "guagua-pr") return "pr_watch";
  if (
    workflow === "guagua-feishu-topic" ||
    workflow === "guagua-feishu" ||
    workflow === "guagua-radar-card" ||
    workflow === "guagua-radar"
  )
    return "feishu";
  if (workflow === "guagua-brief-card" || workflow === "guagua-brief") return "brief";
  if (workflow === "guagua-handoff") return "handoff";
  if (workflow === "guagua-linear-triage" || workflow === "guagua-linear") return "linear";
  if (workflow === "guagua-shadow-exit") return "shadow_exit";
  if (workflow.endsWith("-alert")) return "alert";
  return "other";
}

function classifyWorkingStepKind(
  detail: string | null,
  status: WorkflowRun["status"],
): GuaguaWorkingStepKind {
  if (status === "paused") return "paused";
  const normalized = (detail ?? "").trim().toLowerCase();
  if (normalized.includes("recheck-wait")) return "recheck_wait";
  if (/^checks(?:-\d+)?$/.test(normalized)) return "ci_checks";
  if (normalized.includes("retry")) return "retry_wait";
  if (normalized.startsWith("sleep") || normalized.startsWith("wait")) return "watching";
  if (status === "waiting") return "watching";
  return "running";
}

function simplifyPrSubjectTitle(rawSubject: string): string {
  const cleaned = rawSubject.replace(/\s+/g, " ").trim();
  const issueMatch = cleaned.match(/\(([A-Z]{2,10}-\d+)\)/);
  if (issueMatch?.[1]) {
    return issueMatch[1];
  }
  const withoutConvPrefix = cleaned.replace(
    /^(?:feat|fix|chore|refactor|perf|docs|test|ci|build)(?:\([^)]+\))?:\s*/i,
    "",
  );
  if (withoutConvPrefix.length <= 36) return withoutConvPrefix;
  return `${withoutConvPrefix.slice(0, 35).trimEnd()}…`;
}

function summarizePrFailureReason(
  rawBlocker: string,
  resolve: MessageResolver,
): {
  readonly statusLabel: string;
  readonly spokenSummary: string;
  readonly isWarning: boolean;
} {
  const withoutMergeState = rawBlocker
    .replace(/\s*\/\s*GitHub\s+mergeState=[A-Z_]+/gi, "")
    .replace(/\bGitHub\s+mergeState=[A-Z_]+/gi, "")
    .trim();

  const lower = withoutMergeState.toLowerCase();
  const hasLint = lower.includes("lint");
  const hasUnitTest =
    lower.includes("unit test") ||
    lower.includes("testdebug") ||
    lower.includes("shard") ||
    withoutMergeState.includes("单测");

  if (withoutMergeState.includes("CI 失败") || withoutMergeState.includes("CI 检查失败")) {
    if (hasLint && hasUnitTest) {
      return {
        statusLabel: resolve(msg("CI checks failed")),
        spokenSummary: resolve(msg("Lint and unit tests failed, watching for recheck")),
        isWarning: true,
      };
    }
    if (hasUnitTest) {
      return {
        statusLabel: resolve(msg("CI unit tests failed")),
        spokenSummary: resolve(msg("Unit tests failed, watching for recheck")),
        isWarning: true,
      };
    }
    if (hasLint) {
      return {
        statusLabel: resolve(msg("CI lint failed")),
        spokenSummary: resolve(msg("Lint check failed, watching for recheck")),
        isWarning: true,
      };
    }
    return {
      statusLabel: resolve(msg("CI checks failed")),
      spokenSummary: resolve(msg("Checks failed, watching for recheck")),
      isWarning: true,
    };
  }
  if (withoutMergeState.includes("冲突") || lower.includes("conflict")) {
    return {
      statusLabel: resolve(msg("Merge conflict")),
      spokenSummary: resolve(msg("Branch has conflicts, waiting for update")),
      isWarning: true,
    };
  }
  if (withoutMergeState.includes("读取失败")) {
    return {
      statusLabel: resolve(msg("Status check failed")),
      spokenSummary: resolve(msg("Could not read PR status, retrying shortly")),
      isWarning: true,
    };
  }
  if (
    withoutMergeState.includes("审批") ||
    withoutMergeState.includes("未批") ||
    lower.includes("review")
  ) {
    return {
      statusLabel: resolve(msg("Awaiting approval")),
      spokenSummary: resolve(msg("Waiting for review approval before merge")),
      isWarning: false,
    };
  }
  if (withoutMergeState.includes("运行中") || withoutMergeState.includes("等待 CI")) {
    return {
      statusLabel: resolve(msg("Waiting for CI")),
      spokenSummary: resolve(msg("Checks running, will notify when ready")),
      isWarning: false,
    };
  }
  const fallback = withoutMergeState.replace(/[（(][^）)]*[）)]/g, "").trim();
  return {
    statusLabel: fallback ? fallback.slice(0, 16) : resolve(msg("Waiting to be ready")),
    spokenSummary: fallback
      ? resolve(msg`${{ reason: fallback.slice(0, 28) }}, watching for recheck`)
      : resolve(msg("Watching for recheck")),
    isWarning: false,
  };
}

function formatPrWatchRunDisplay(
  run: WorkflowRun,
  resolve: MessageResolver,
): {
  readonly title: string;
  readonly subtitle: string | null;
  readonly shadowMode: boolean;
  readonly statusTone: "warning" | "info" | "muted";
} {
  const rawTitle = run.title || "";
  const shadowMode = SHADOW_MARKER_RE.test(rawTitle);
  const cleaned = stripGuaguaTitleDecorators(rawTitle);

  const prMatch = cleaned.match(/PR\s*#(\d+)/i);
  const prNumber = prMatch?.[1] ?? null;
  const parts = cleaned
    .split(/\s*·\s*/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (prNumber !== null) {
    const blockerPart =
      parts.find(
        (part, index) =>
          index > 0 &&
          (part.includes("CI") ||
            part.includes("冲突") ||
            part.includes("等待") ||
            part.includes("审批") ||
            part.includes("读取失败") ||
            part.includes("mergeState")),
      ) ??
      parts[1] ??
      "";
    const subjectPart = parts.length >= 3 ? parts.slice(2).join(" · ") : null;
    const reason = summarizePrFailureReason(blockerPart, resolve);
    const shortSubject = subjectPart ? simplifyPrSubjectTitle(subjectPart) : null;
    return {
      title: resolve(msg`PR #${{ number: prNumber }} · ${{ status: reason.statusLabel }}`),
      subtitle: shortSubject ? `${reason.spokenSummary} · ${shortSubject}` : reason.spokenSummary,
      shadowMode,
      statusTone: reason.isWarning ? "warning" : "info",
    };
  }

  return {
    title: cleaned || resolve(msg("PR watch")),
    subtitle: null,
    shadowMode,
    statusTone: "info",
  };
}

function isBriefMetricTone(value: string | null): value is GuaguaBriefMetricTone {
  return value === "ok" || value === "info" || value === "warning" || value === "error";
}

function parseExplicitBriefMetrics(
  data: Readonly<Record<string, unknown>> | null,
): ReadonlyArray<GuaguaBriefMetric> | null {
  const raw = data?.briefMetrics;
  if (!Array.isArray(raw)) return null;
  const parsed: GuaguaBriefMetric[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const key = readString(rec, "key");
    const label = readString(rec, "label");
    const value =
      readString(rec, "value") ??
      (typeof rec.value === "number" && Number.isFinite(rec.value) ? String(rec.value) : null);
    const tone = readString(rec, "tone");
    if (!key || !label || !value || !isBriefMetricTone(tone)) continue;
    parsed.push({
      key,
      label,
      value,
      subtext: readString(rec, "subtext"),
      tone,
    });
  }
  return parsed.length > 0 ? parsed : null;
}

function parseExplicitBriefAlerts(
  data: Readonly<Record<string, unknown>> | null,
): ReadonlyArray<GuaguaBriefAlert> | null {
  const raw = data?.briefAlerts;
  if (!Array.isArray(raw)) return null;
  const parsed: GuaguaBriefAlert[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const label = readString(rec, "label");
    const tone = readString(rec, "tone");
    if (!label || (tone !== "warning" && tone !== "error")) continue;
    parsed.push({ label, tone });
  }
  if (raw.length > 0 && parsed.length === 0) return null;
  return parsed;
}

function compactLegacyAlertDetail(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  return cleaned.length <= 28 ? cleaned : `${cleaned.slice(0, 27).trimEnd()}…`;
}

function deriveLegacyLinearMetric(linearLine: string, resolve: MessageResolver): GuaguaBriefMetric {
  const label = resolve(msg("Linear active"));
  const cleaned = linearLine
    .replace(/^Linear(?:\s*活跃)?[：:]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/失败|异常|错误|unavailable|error/i.test(cleaned)) {
    return {
      key: "linear",
      label,
      value: resolve(msg("Read failed")),
      subtext: null,
      tone: "warning",
    };
  }
  if (/暂无|无活跃/.test(cleaned)) {
    return {
      key: "linear",
      label,
      value: "0",
      subtext: resolve(msg("None active")),
      tone: "ok",
    };
  }
  const countMatch = cleaned.match(/(\d+)\s*(?:条|个|项|issues?)?/i);
  const parenMatch = cleaned.match(/[（(]([^）)]+)[）)]/);
  const detailFromSep = cleaned
    .replace(/[（(][^）)]*[）)]/g, "")
    .split(/\s*[·，,]\s*/)
    .slice(1)
    .join(" · ")
    .trim();
  const rawDetail = parenMatch?.[1]?.trim() || detailFromSep || null;
  const detail =
    rawDetail?.replace(/^(?:t3_tracker|sqlite|local|cache)\s*[,，·:：]?\s*/i, "").trim() || null;
  if (countMatch?.[1]) {
    const count = Number(countMatch[1]);
    return {
      key: "linear",
      label,
      value: String(count),
      subtext: detail ?? (count > 0 ? resolve(msg("In progress")) : resolve(msg("None active"))),
      tone: count > 0 ? "info" : "ok",
    };
  }
  return {
    key: "linear",
    label,
    value: cleaned.length <= 12 ? cleaned : `${cleaned.slice(0, 11).trimEnd()}…`,
    subtext: detail,
    tone: "info",
  };
}

function deriveLegacyQuotaMetric(
  kaonQuotaLine: string,
  resolve: MessageResolver,
): GuaguaBriefMetric {
  const label = resolve(msg("Quota"));
  const cleaned = kaonQuotaLine
    .replace(/^(?:Kaon\s*)?(?:额度|预算)[：:]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (/失败|超时|异常|不可用|error/i.test(cleaned)) {
    return {
      key: "quota",
      label,
      value: resolve(msg("Unavailable")),
      subtext: resolve(msg("Check failed")),
      tone: "warning",
    };
  }
  if (/不足|耗尽|\b402\b/.test(cleaned)) {
    const dollar = cleaned.match(/\$[\d.,]+/)?.[0];
    return {
      key: "quota",
      label,
      value: dollar ?? resolve(msg("Depleted")),
      subtext: resolve(msg("Insufficient quota")),
      tone: "error",
    };
  }

  const remainingDollar =
    cleaned.match(/(?:剩余|余量|可用)\s*(\$[\d.,]+)/)?.[1] ??
    cleaned.match(/(\$[\d.,]+)\s*(?:剩余|可用)/)?.[1] ??
    null;
  const totalDollar = cleaned.match(/\/\s*(\$[\d.,]+)/)?.[1] ?? null;
  if (remainingDollar) {
    const remNum = Number(remainingDollar.replace(/[$,]/g, ""));
    const totalNum = totalDollar ? Number(totalDollar.replace(/[$,]/g, "")) : null;
    const ratio =
      totalNum !== null && Number.isFinite(totalNum) && totalNum > 0 && Number.isFinite(remNum)
        ? remNum / totalNum
        : null;
    const pctMatch = cleaned.match(/(\d+(?:\.\d+)?%)/)?.[1] ?? null;
    const parenDetail = cleaned.match(/[（(]([^）)]+)[）)]/)?.[1]?.trim() ?? null;
    return {
      key: "quota",
      label,
      value: remainingDollar,
      subtext: totalDollar
        ? resolve(msg`Budget ${{ total: totalDollar }}`)
        : pctMatch
          ? resolve(msg`${{ percent: pctMatch }} left`)
          : (parenDetail ?? resolve(msg("Daily remaining"))),
      tone:
        ratio !== null
          ? ratio < 0.15
            ? "error"
            : ratio < 0.3
              ? "warning"
              : "ok"
          : remNum <= 0
            ? "error"
            : "ok",
    };
  }

  const usedFraction = cleaned.match(
    /(?:今日|今天|已用)\s*(\$[\d.,]+)\s*\/\s*(\$[\d.,]+)(?:\s*(\d+(?:\.\d+)?%))?/,
  );
  if (usedFraction?.[1] && usedFraction[2]) {
    const usedNum = Number(usedFraction[1].replace(/[$,]/g, ""));
    const totalNum = Number(usedFraction[2].replace(/[$,]/g, ""));
    const ratio =
      Number.isFinite(usedNum) && Number.isFinite(totalNum) && totalNum > 0
        ? usedNum / totalNum
        : 0;
    return {
      key: "quota",
      label,
      value: usedFraction[1],
      subtext: usedFraction[3]
        ? `${usedFraction[3]} / ${usedFraction[2]}`
        : resolve(msg`Budget ${{ total: usedFraction[2] }}`),
      tone: ratio >= 0.9 ? "error" : ratio >= 0.75 ? "warning" : "ok",
    };
  }

  const dollarFraction = cleaned.match(/^(\$[\d.,]+)\s*\/\s*(\$[\d.,]+)/);
  if (dollarFraction?.[1] && dollarFraction[2]) {
    const remNum = Number(dollarFraction[1].replace(/[$,]/g, ""));
    const totalNum = Number(dollarFraction[2].replace(/[$,]/g, ""));
    const ratio =
      Number.isFinite(remNum) && Number.isFinite(totalNum) && totalNum > 0
        ? remNum / totalNum
        : null;
    return {
      key: "quota",
      label,
      value: dollarFraction[1],
      subtext: resolve(msg`Budget ${{ total: dollarFraction[2] }}`),
      tone: ratio !== null ? (ratio < 0.15 ? "error" : ratio < 0.3 ? "warning" : "ok") : "ok",
    };
  }

  const remainingPct =
    cleaned.match(/(?:剩余|余量|可用)\s*(\d+(?:\.\d+)?)\s*%/)?.[1] ??
    cleaned.match(/(\d+(?:\.\d+)?)\s*%\s*(?:剩余|可用)/)?.[1] ??
    null;
  if (remainingPct) {
    const pct = Number(remainingPct);
    return {
      key: "quota",
      label,
      value: `${remainingPct}%`,
      subtext: resolve(msg("Remaining")),
      tone: pct < 15 ? "error" : pct < 30 ? "warning" : "ok",
    };
  }

  const usedPct = cleaned.match(/已用\s*(\d+(?:\.\d+)?)\s*%/)?.[1] ?? null;
  if (usedPct) {
    const pct = Number(usedPct);
    return {
      key: "quota",
      label,
      value: `${usedPct}%`,
      subtext: resolve(msg("Used")),
      tone: pct >= 90 ? "error" : pct >= 75 ? "warning" : "ok",
    };
  }

  const parenMatch = cleaned.match(/[（(]([^）)]+)[）)]/);
  const main = cleaned.replace(/[（(][^）)]*[）)]/g, "").trim();
  return {
    key: "quota",
    label,
    value: main.length <= 12 ? main : `${main.slice(0, 11).trimEnd()}…`,
    subtext: parenMatch?.[1]?.trim() ?? null,
    tone: /低|紧张|预警|警告/.test(cleaned) ? "warning" : "ok",
  };
}

function deriveLegacyBriefAlerts(input: {
  readonly memoryText: string | null;
  readonly feishuAuthLine: string | null;
  readonly resolve: MessageResolver;
}): ReadonlyArray<GuaguaBriefAlert> {
  const alerts: GuaguaBriefAlert[] = [];

  if (input.memoryText) {
    const memMatch = input.memoryText.match(/(\d+(?:\.\d+)?)\s*%/);
    if (memMatch?.[1]) {
      const memPct = Number(memMatch[1]);
      if (Number.isFinite(memPct) && memPct < 25) {
        alerts.push({
          label: input.resolve(msg`Low memory ${{ percent: memMatch[1] }}% (below 25% floor)`),
          tone: memPct < 15 ? "error" : "warning",
        });
      }
    }
  }

  if (input.feishuAuthLine) {
    const line = input.feishuAuthLine.replace(/\s+/g, " ").trim();
    const hoursMatch =
      line.match(/(?:剩余|余|expires?\s*in|left)\s*(\d+(?:\.\d+)?)\s*(?:h|小时|hr|hours?)/i) ??
      line.match(/(\d+(?:\.\d+)?)\s*(?:h|小时)\b/i);
    const daysMatch =
      line.match(/(?:剩余|余|expires?\s*in|left)\s*(\d+(?:\.\d+)?)\s*(?:d|天|days?)/i) ??
      line.match(/(\d+(?:\.\d+)?)\s*(?:d|天)\b/i);
    const remainingHours = hoursMatch?.[1]
      ? Number(hoursMatch[1])
      : daysMatch?.[1]
        ? Number(daysMatch[1]) * 24
        : null;

    if (/已过期|失效|expired|invalid|未登录|失败|error|revoked|missing|断开/i.test(line)) {
      alerts.push({
        label: input.resolve(msg`Feishu auth error: ${{ detail: compactLegacyAlertDetail(line) }}`),
        tone: "error",
      });
    } else if (remainingHours !== null && Number.isFinite(remainingHours) && remainingHours < 48) {
      const displayHours = Number.isInteger(remainingHours)
        ? `${remainingHours}h`
        : `${Math.round(remainingHours)}h`;
      alerts.push({
        label: input.resolve(msg`Feishu auth expires in ${{ hours: displayHours }}`),
        tone: remainingHours <= 12 ? "error" : "warning",
      });
    } else if (/即将过期|临期|预警|警告|warning|expiring|异常|需续期|续期/i.test(line)) {
      alerts.push({
        label: input.resolve(
          msg`Feishu auth warning: ${{ detail: compactLegacyAlertDetail(line) }}`,
        ),
        tone: "warning",
      });
    } else if (remainingHours === null && !/正常|valid|有效|healthy|\bok\b|充裕/i.test(line)) {
      alerts.push({
        label: input.resolve(
          msg`Feishu auth warning: ${{ detail: compactLegacyAlertDetail(line) }}`,
        ),
        tone: "warning",
      });
    }
  }

  return alerts;
}

function formatBriefCardDisplay(input: {
  readonly rawTitle: string;
  readonly data: Readonly<Record<string, unknown>> | null;
  readonly rawBody: string | null;
  readonly resolve: MessageResolver;
}): {
  readonly title: string;
  readonly dateLabel: string | null;
  readonly briefMetrics: ReadonlyArray<GuaguaBriefMetric>;
  readonly briefAlerts: ReadonlyArray<GuaguaBriefAlert>;
  readonly summaryLines: ReadonlyArray<string>;
  readonly shadowMode: boolean;
} {
  const shadowMode = hasShadowMarker(input.rawTitle, input.data);
  const cleanedRaw = stripGuaguaTitleDecorators(input.rawTitle);
  const dateLabel =
    readString(input.data, "dateLabel") ?? cleanedRaw.match(/\b(\d{2}-\d{2})\b/)?.[1] ?? null;

  const title = dateLabel
    ? `今日开盘 · ${dateLabel}`
    : cleanedRaw
        .replace(/^呱呱/, "")
        .split(/\s*·\s*/)[0]
        ?.trim() || "今日开盘";

  const explicitLines = readStringArray(input.data, "summaryLines");
  const joinedExplicitLines = explicitLines.join("\n");

  const openPrCount =
    readNumber(input.data, "openPrCount") ??
    (() => {
      const match =
        cleanedRaw.match(/开放\s*PR\s*(\d+)/) ??
        joinedExplicitLines.match(/开放\s*PR[^0-9]*(\d+)/) ??
        input.rawBody?.match(/开放\s*PR[^0-9\n]*(\d+)/);
      return match?.[1] ? Number(match[1]) : null;
    })();
  const memoryText =
    readString(input.data, "memoryText") ??
    cleanedRaw.match(/内存余量\s*([\d.]+%)/)?.[1] ??
    joinedExplicitLines.match(/内存余量[^0-9]*([\d.]+%)/)?.[1] ??
    input.rawBody?.match(/内存余量[^0-9\n]*([\d.]+%)/)?.[1] ??
    null;
  const needsCount =
    readNumber(input.data, "needsYouCount") ??
    (() => {
      const match =
        cleanedRaw.match(/待拍板\s*(\d+)/) ??
        joinedExplicitLines.match(/待拍板[^0-9]*(\d+)/) ??
        input.rawBody?.match(/待拍板[^0-9\n]*(\d+)/);
      return match?.[1] ? Number(match[1]) : null;
    })();
  const linearLine =
    readString(input.data, "linearLine") ??
    input.rawBody?.match(/Linear(?:\s*活跃)?[^：\n:]*[：:]\s*([^\n]+)/i)?.[1]?.trim() ??
    null;
  const kaonQuotaLine =
    readString(input.data, "kaonQuotaLine") ??
    input.rawBody?.match(/(?:Kaon\s*)?(?:额度|预算)[^：\n:]*[：:]\s*([^\n]+)/i)?.[1]?.trim() ??
    null;
  const feishuAuthLine =
    readString(input.data, "feishuAuthLine") ??
    input.rawBody?.match(/飞书(?:凭证|登录态|授权)[^：\n:]*[：:]\s*([^\n]+)/)?.[1]?.trim() ??
    null;

  const explicitMetrics = parseExplicitBriefMetrics(input.data);
  let briefMetrics: ReadonlyArray<GuaguaBriefMetric>;
  if (explicitMetrics !== null) {
    briefMetrics = explicitMetrics;
  } else {
    const derivedMetrics: GuaguaBriefMetric[] = [];
    if (needsCount !== null) {
      derivedMetrics.push({
        key: "needs",
        label: input.resolve(msg("Needs decision")),
        value: String(needsCount),
        subtext:
          needsCount > 0
            ? input.resolve(msg("Pending your action"))
            : input.resolve(msg("All clear")),
        tone: needsCount > 0 ? "warning" : "ok",
      });
    }
    if (openPrCount !== null) {
      derivedMetrics.push({
        key: "open_pr",
        label: input.resolve(msg("Open PRs")),
        value: String(openPrCount),
        subtext:
          openPrCount > 0 ? input.resolve(msg("Watching CI")) : input.resolve(msg("None open")),
        tone: openPrCount > 0 ? "info" : "ok",
      });
    }
    if (linearLine !== null) {
      derivedMetrics.push(deriveLegacyLinearMetric(linearLine, input.resolve));
    }
    if (kaonQuotaLine !== null) {
      derivedMetrics.push(deriveLegacyQuotaMetric(kaonQuotaLine, input.resolve));
    }
    briefMetrics = derivedMetrics;
  }

  const explicitAlerts = parseExplicitBriefAlerts(input.data);
  const briefAlerts =
    explicitAlerts !== null
      ? explicitAlerts
      : deriveLegacyBriefAlerts({ memoryText, feishuAuthLine, resolve: input.resolve });

  if (explicitLines.length > 0) {
    const compact: string[] = [];
    for (const line of explicitLines) {
      const normalized = line
        .replace(/\s*[（(](?:valid|达标[^)）]*|影子期|实操期)[）)]/gi, "")
        .replace(/\s+/g, " ")
        .trim();
      if (normalized.length > 0) compact.push(normalized);
      if (compact.length >= 2) break;
    }
    return { title, dateLabel, briefMetrics, briefAlerts, summaryLines: compact, shadowMode };
  }

  // Legacy brief cards put open PR / memory stats into the title or body without `summaryLines`.
  const derivedLines: string[] = [];
  const line1Parts: string[] = [];
  if (openPrCount !== null) {
    line1Parts.push(openPrCount > 0 ? `${openPrCount} 个开放 PR 待盯` : "暂无开放 PR");
  }
  if (memoryText !== null) {
    line1Parts.push(`内存余量 ${memoryText}`);
  }
  if (line1Parts.length > 0) {
    derivedLines.push(line1Parts.join(" · "));
  }
  if (needsCount !== null && needsCount > 0) {
    derivedLines.push(`另有 ${needsCount} 条待你拍板`);
  }
  return {
    title,
    dateLabel,
    briefMetrics,
    briefAlerts,
    summaryLines: derivedLines.slice(0, 2),
    shadowMode,
  };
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

function isThreadActivelyRunning(thread: GuaguaChildThreadCandidate): boolean {
  const status = thread.source.status;
  const activity = thread.source.activityRunStatus;
  return (
    activity === "preparing" ||
    activity === "starting" ||
    activity === "running" ||
    activity === "waiting" ||
    status === "running" ||
    status === "starting" ||
    status === "preparing"
  );
}

function isEligibleStuckChildThread(input: {
  readonly thread: GuaguaChildThreadCandidate;
  readonly environmentId: EnvironmentId | null | undefined;
  readonly activeThreadId: ThreadId | null | undefined;
  readonly coveredHandoffCutoffByThreadId: ReadonlyMap<ThreadId, number>;
  readonly dismissedOrphans: Readonly<Record<string, string>>;
  readonly nowMs: number;
}): boolean {
  const { thread } = input;
  if (!isAgentCreatedChildThread(thread, input.environmentId, input.activeThreadId)) return false;
  const hasPendingRequest = thread.hasPendingApprovals || thread.hasPendingUserInput;
  if (isThreadActivelyRunning(thread) && !hasPendingRequest) return false;

  const { status, latestRunStopRequested } = thread.source;
  // Only a stop request for this run explains an interruption. Older shells omit the flag.
  const isStuck =
    hasPendingRequest ||
    status === "failed" ||
    (status === "interrupted" && latestRunStopRequested !== true);
  if (!isStuck) return false;

  const updatedMs = Date.parse(thread.updatedAt);
  const coveredCutoffMs = input.coveredHandoffCutoffByThreadId.get(thread.id);
  if (coveredCutoffMs !== undefined && Number.isFinite(updatedMs) && updatedMs <= coveredCutoffMs) {
    return false;
  }
  if (!Number.isFinite(updatedMs) || input.nowMs - updatedMs > ORPHAN_CHILD_MAX_AGE_MS) {
    return false;
  }
  const dismissKey = `${thread.environmentId}:${thread.id}`;
  if (input.dismissedOrphans[dismissKey] === thread.updatedAt) {
    return false;
  }
  return true;
}

/**
 * Unified actionable needs count shared by the sidebar badge, ChatView topbar pill, rail header
 * counter, and "Needs decision" tab: open workflow decision cards + stuck child threads only.
 */
export function countGuaguaActionableNeeds(input: {
  readonly snapshot: WorkflowRunsSnapshot | null | undefined;
  readonly snapshotSummary?: GuaguaRelaySnapshotSummary | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threads?: ReadonlyArray<GuaguaChildThreadCandidate> | undefined;
  readonly activeThreadId?: ThreadId | null | undefined;
  readonly dismissedOrphans?: Readonly<Record<string, string>> | undefined;
  readonly nowMs?: number | undefined;
}): number {
  const summary = input.snapshotSummary ?? summarizeGuaguaRelaySnapshot(input.snapshot);
  const threads = input.threads ?? [];
  if (threads.length === 0) return summary.pendingDecisionCount;
  const dismissedOrphans = input.dismissedOrphans ?? {};
  const nowMs = input.nowMs ?? Date.now();
  let stuckCount = 0;
  for (const thread of threads) {
    if (
      isEligibleStuckChildThread({
        thread,
        environmentId: input.environmentId,
        activeThreadId: input.activeThreadId,
        coveredHandoffCutoffByThreadId: summary.coveredHandoffCutoffByThreadId,
        dismissedOrphans,
        nowMs,
      })
    ) {
      stuckCount += 1;
    }
  }
  return summary.pendingDecisionCount + stuckCount;
}

export type GuaguaExecutionReceiptKind =
  | "dismissed"
  | "dismissed_no_send"
  | "dismissed_no_merge"
  | "feishu_shadow"
  | "feishu_unverified"
  | "feishu_sent"
  | "pr_shadow"
  | "pr_merged"
  | "handoff_rework"
  | "blocked"
  | "generic_done";

interface GuaguaResolvedExecution {
  readonly outcome: GuaguaExecutionOutcome;
  readonly receiptKind: GuaguaExecutionReceiptKind;
  readonly hasAlertHint: boolean;
}

const NORMAL_STOP_DETAIL_RE =
  /暂不|忽略|已知晓|已读|already decided|self already replied|deferred|dismiss|skipped|shadow/i;
const BLOCKED_DETAIL_RE = /拦截|未通过|失败|中止|拒绝|blocked|rejected|invalid|error|ambiguous/i;

function feishuDecisionRound(name: string): number {
  return Number(/^decide-(\d+)$/.exec(name)?.[1]);
}

/** A single topic can ask again after a stale send. Only its last decision owns the receipt. */
export function supersededFeishuSubmissionKeys(
  pending: ReadonlyArray<GuaguaTrackedSubmission>,
  questions: ReadonlyArray<WorkflowQuestion>,
  receipts: ReadonlyArray<GuaguaExecutionReceipt>,
  runsById: ReadonlyMap<string, WorkflowRun>,
): ReadonlySet<string> {
  const latest = new Map<string, number>();
  const observe = (runId: string, name: string) => {
    const round = feishuDecisionRound(name);
    if (round > (latest.get(runId) ?? -1)) latest.set(runId, round);
  };
  for (const q of questions) observe(q.runId, q.name);
  for (const item of pending) observe(item.runId, item.questionName);
  for (const receipt of receipts) {
    if (receipt.questionName) observe(receipt.runId, receipt.questionName);
  }

  const superseded = new Set<string>();
  for (const item of pending) {
    if (item.cardKind !== "feishu") continue;
    const askName = asRecord(runsById.get(item.runId)?.result)?.askName;
    if (
      (typeof askName === "string" && askName !== item.questionName) ||
      feishuDecisionRound(item.questionName) < (latest.get(item.runId) ?? -1)
    ) {
      superseded.add(item.key);
    }
  }
  return superseded;
}

/**
 * Classifies a completed or vanished workflow answer into a clear human-readable execution result
 * once `workflowsLive` observes the run finish or close the answered question.
 */
export function resolveGuaguaExecutionOutcome(input: {
  readonly submission: GuaguaTrackedSubmission;
  readonly run: WorkflowRun | undefined;
  readonly hasActiveAlerts: boolean;
}): GuaguaResolvedExecution {
  const { submission, run, hasActiveAlerts } = input;
  const detail = run?.detail ?? "";
  const isBlockedRun =
    run?.status === "cancelled" ||
    (run?.status === "stopped" &&
      BLOCKED_DETAIL_RE.test(detail) &&
      !NORMAL_STOP_DETAIL_RE.test(detail));

  if (isBlockedRun) {
    return {
      outcome: "blocked",
      receiptKind: "blocked",
      hasAlertHint: hasActiveAlerts,
    };
  }

  const choice = submission.choice.trim();
  const isAckChoice =
    choice.startsWith("已知晓") || choice.startsWith("已读") || submission.instantDismiss;

  if (
    submission.cardKind === "brief" ||
    submission.cardKind === "alert" ||
    submission.cardKind === "linear"
  ) {
    return { outcome: "done", receiptKind: "dismissed", hasAlertHint: false };
  }

  if (submission.cardKind === "handoff") {
    if (choice.includes("打回") || choice.includes("重做")) {
      return { outcome: "rework", receiptKind: "handoff_rework", hasAlertHint: false };
    }
    return { outcome: "done", receiptKind: "dismissed", hasAlertHint: false };
  }

  if (submission.cardKind === "feishu") {
    if (choice.startsWith("暂不") || choice.includes("忽略")) {
      return { outcome: "done", receiptKind: "dismissed_no_send", hasAlertHint: false };
    }
    if (submission.shadowMode || choice.includes("影子")) {
      return { outcome: "shadow", receiptKind: "feishu_shadow", hasAlertHint: false };
    }
    const result = asRecord(run?.result);
    if (
      run?.status === "completed" &&
      result?.action === "sent" &&
      result.verified === true &&
      (result.askName === undefined || result.askName === submission.questionName)
    ) {
      return { outcome: "done", receiptKind: "feishu_sent", hasAlertHint: false };
    }
    const blocked =
      run?.status === "stopped" || result?.action === "blocked" || result?.action === "failed";
    return {
      outcome: "blocked",
      receiptKind: blocked ? "blocked" : "feishu_unverified",
      hasAlertHint: hasActiveAlerts,
    };
  }

  if (submission.cardKind === "pr") {
    if (choice.includes("暂不")) {
      return { outcome: "done", receiptKind: "dismissed_no_merge", hasAlertHint: false };
    }
    if (submission.shadowMode || choice.includes("影子")) {
      return { outcome: "shadow", receiptKind: "pr_shadow", hasAlertHint: false };
    }
    return { outcome: "done", receiptKind: "pr_merged", hasAlertHint: false };
  }

  if (isAckChoice) {
    return { outcome: "done", receiptKind: "dismissed", hasAlertHint: false };
  }
  return { outcome: "done", receiptKind: "generic_done", hasAlertHint: false };
}

function readThreadIdFromQuestionData(question: WorkflowQuestion): string | null {
  const data = asRecord(asRecord(question.request)?.data);
  return readString(data, "threadId");
}

const POLLER_WORKFLOWS: ReadonlySet<string> = new Set([
  "guagua-ledger",
  "guagua-feishu",
  "guagua-radar",
  "guagua-pr",
  "guagua-linear",
  "guagua-brief",
]);

function isRunActiveForWorkingTab(run: WorkflowRun): boolean {
  if (!isActiveRunStatus(run.status) || run.endedAt !== null) {
    return false;
  }
  // V9 publishes a preview only after triage. Its sole answer never sends a message.
  if (
    run.workflow === "guagua-feishu-topic" &&
    run.version === 9 &&
    readFeishuPreviewTags(run.tags)?.stage !== "drafting"
  )
    return false;
  // Never surface internal periodic heartbeat pollers in the user-facing "In progress" list.
  if (POLLER_WORKFLOWS.has(run.workflow)) {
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
  readonly pendingSubmissions?: ReadonlyArray<GuaguaTrackedSubmission>;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threads?: ReadonlyArray<GuaguaChildThreadCandidate> | undefined;
  readonly activeThreadId?: ThreadId | null | undefined;
  readonly dismissedOrphans?: Readonly<Record<string, string>> | undefined;
  readonly nowMs?: number | undefined;
  readonly resolve?: MessageResolver | undefined;
}): GuaguaRelayViewModel {
  const resolve = input.resolve ?? m;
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

  const openRunIds = new Set(snapshot?.questions.map((question) => question.runId));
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
      title: stripGuaguaTitleDecorators(view.title),
      body: view.body,
      choices: view.choices,
      links: view.links,
    };

    if (kind === "feishu") {
      const shadowMode = hasShadowMarker(view.title, data);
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
        topicKey:
          readString(data, "topicKey") ?? readFeishuPreviewTags(run?.tags)?.topicKey ?? null,
        clusterKey: readString(data, "clusterKey"),
        chatId: readString(data, "chatId"),
        messageVersion: readNumber(data, "messageVersion"),
        messageCount: readNumber(data, "messageCount") ?? readNumber(data, "messageVersion"),
        messageAt:
          radarTimestamp(readNumber(data, "latestMessageMs")) ??
          readFeishuPreviewTags(run?.tags)?.messageAt ??
          null,
        context: compactGuaguaQuoteText(readString(data, "context") ?? ""),
        targetLabel: readString(data, "targetLabel"),
        senderName: readString(data, "senderName") ?? "",
        quote: compactGuaguaQuoteText(readString(data, "quote") ?? ""),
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
      const prTitle = stripGuaguaTitleDecorators(readString(data, "prTitle") ?? view.title);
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
        shadowMode: hasShadowMarker(view.title, data),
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
        taskTitle: stripGuaguaTitleDecorators(readString(data, "title") ?? view.title),
        summary: readString(data, "summary") ?? "",
        changes: readStringArray(data, "changes"),
        needsDecision: readString(data, "needsDecision") ?? "",
        prUrl: readString(data, "prUrl") ?? view.links[0]?.url ?? null,
        handoffStatus,
        ackChoiceValue:
          view.choices.find((c) => c.value === "已知晓" || c.value === "已读收起")?.value ??
          view.choices[0]?.value ??
          null,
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
      });
      continue;
    }

    const ackChoiceValue =
      view.choices.find((c) => c.value.startsWith("已知晓") || c.value.startsWith("已读"))?.value ??
      view.choices[0]?.value ??
      null;

    if (kind === "brief") {
      const formattedBrief = formatBriefCardDisplay({
        rawTitle: view.title,
        data,
        rawBody: view.body,
        resolve,
      });
      briefs.push({
        ...base,
        title: formattedBrief.title,
        dateLabel: formattedBrief.dateLabel,
        briefMetrics: formattedBrief.briefMetrics,
        briefAlerts: formattedBrief.briefAlerts,
        kind: "brief",
        code: nextCode("B"),
        summaryLines: formattedBrief.summaryLines,
        shadowMode: formattedBrief.shadowMode,
        severity: null,
        component: null,
        detail: null,
        hint: null,
        ackChoiceValue,
      });
      continue;
    }

    if (kind === "linear") {
      briefs.push({
        ...base,
        dateLabel: null,
        briefMetrics: [],
        briefAlerts: [],
        kind: "linear",
        code: nextCode("L"),
        summaryLines: readStringArray(data, "summaryLines").slice(0, 2),
        shadowMode: hasShadowMarker(view.title, data),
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
      dateLabel: null,
      briefMetrics: [],
      briefAlerts: [],
      kind: "alert",
      code: nextCode("A"),
      summaryLines: [],
      shadowMode: hasShadowMarker(view.title, data),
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
    const workflowKind = classifyWorkflowKind(run.workflow);
    // Older topic runs have no stage tags. A locally accepted answer still locks cancellation.
    const answered =
      workflowKind === "feishu" &&
      input.pendingSubmissions?.some(
        (submission) =>
          submission.runId === run.runId && !submission.instantDismiss && !submission.shadowMode,
      );
    const feishuPreview =
      workflowKind === "feishu"
        ? readFeishuPreviewTags(answered ? ["feishu:stage:sending", ...(run.tags ?? [])] : run.tags)
        : null;
    const stepKind = classifyWorkingStepKind(run.detail, run.status);
    const display =
      workflowKind === "pr_watch"
        ? formatPrWatchRunDisplay(run, resolve)
        : {
            title: stripGuaguaTitleDecorators(run.title || "") || run.workflow,
            subtitle: null,
            shadowMode: SHADOW_MARKER_RE.test(run.title || ""),
            statusTone: "info" as const,
          };
    working.push({
      kind: "workflow-run",
      key: `run:${run.runId}`,
      code: nextCode("R"),
      runId: run.runId,
      workflow: run.workflow,
      workflowKind,
      title: display.title,
      subtitle: display.subtitle,
      detail: run.detail,
      stepKind,
      statusTone: display.statusTone,
      shadowMode: display.shadowMode,
      status: run.status,
      updatedAt: run.updatedAt,
      subjectUrl: run.subject?.url ?? null,
      ...(feishuPreview !== null ? { feishuPreview } : {}),
    });
  }

  // Scoped pure-frontend fallback: same environment, active child threads in "working", and ONLY
  // genuinely stuck/failed/awaiting-approval threads in "needs" (completed threads never clutter).
  const threads = input.threads ?? [];
  const results: GuaguaWorkingThreadItem[] = [];
  let orphanNeedsCount = 0;
  for (const thread of threads) {
    if (!isAgentCreatedChildThread(thread, input.environmentId, input.activeThreadId)) continue;
    const hasPendingRequest = thread.hasPendingApprovals || thread.hasPendingUserInput;

    const completed =
      thread.source.status === "completed" &&
      !isThreadActivelyRunning(thread) &&
      !!input.activeThreadId &&
      thread.lineage.parentThreadId === input.activeThreadId &&
      !coveredHandoffCutoffByThreadId.has(thread.id);
    if ((completed || isThreadActivelyRunning(thread)) && !hasPendingRequest) {
      (completed ? results : working).push({
        ...(completed ? { completed: true } : {}),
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

    if (
      !isEligibleStuckChildThread({
        thread,
        environmentId: input.environmentId,
        activeThreadId: input.activeThreadId,
        coveredHandoffCutoffByThreadId,
        dismissedOrphans,
        nowMs,
      })
    ) {
      continue;
    }

    orphanNeedsCount += 1;
    needs.push({
      kind: "orphan-child",
      key: `orphan:${thread.id}`,
      threadId: thread.id,
      environmentId: thread.environmentId,
      title: thread.title.trim() || null,
      state: "stuck",
      updatedAt: thread.updatedAt,
      errorDetail: thread.source.lastError?.trim() || null,
    });
  }

  const briefCount = briefs.length + alerts.length;
  return {
    ...(results.length ? { results } : {}),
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

// Feishu focus mode: the right rail shows only Feishu @me / DM reply work.

export interface GuaguaFeishuPreview extends FeishuRoute {
  readonly questionName?: string | null;
  readonly stage: "drafting" | "asking" | "sending" | null;
  readonly kind: "at_me" | "p2p_dm" | "group_watch" | null;
  readonly senderName: string | null;
  readonly chatName: string | null;
  readonly quote: string | null;
}

function radarTimestamp(ms: number | null): string | null {
  return ms !== null && ms > 0 && ms <= 8.64e15 ? new Date(ms).toISOString() : null;
}

const FEISHU_PREVIEW_TAG_PREFIX = "feishu:";

/**
 * Reads the `feishu:<field>:<value>` tags a topic run sets before drafting (see
 * `~/.z3-code/workflows/_bot/feishu-preview.ts`). Returns null when the run carries none.
 */
export function readFeishuPreviewTags(
  tags: ReadonlyArray<string> | null | undefined,
): GuaguaFeishuPreview | null {
  if (!tags || tags.length === 0) return null;
  const fields = new Map<string, string>();
  for (const tag of tags) {
    if (!tag.startsWith(FEISHU_PREVIEW_TAG_PREFIX)) continue;
    const rest = tag.slice(FEISHU_PREVIEW_TAG_PREFIX.length);
    const sep = rest.indexOf(":");
    if (sep <= 0) continue;
    const field = rest.slice(0, sep);
    const value = rest.slice(sep + 1).trim();
    if (value && !fields.has(field)) fields.set(field, value);
  }
  const stageRaw = fields.get("stage");
  const kindRaw = fields.get("kind");
  const senderName = fields.get("from") ?? null;
  const quote = fields.get("quote") ?? null;
  if (!stageRaw && !senderName && !quote) return null;
  const atMs = Number(fields.get("at"));
  return {
    topicKey: fields.get("topic") ?? null,
    clusterKey: fields.get("cluster") ?? null,
    chatId: fields.get("chatId") ?? null,
    messageVersion: Number(fields.get("version")) || null,
    questionName: fields.get("question") ?? null,
    stage:
      stageRaw === "drafting" || stageRaw === "asking" || stageRaw === "sending" ? stageRaw : null,
    kind: kindRaw === "at_me" || kindRaw === "p2p_dm" || kindRaw === "group_watch" ? kindRaw : null,
    senderName,
    chatName: fields.get("chat") ?? null,
    quote: quote ? compactGuaguaQuoteText(quote) : null,
    messageAt: radarTimestamp(atMs),
    messageCount: Number(fields.get("count")) || Number(fields.get("version")) || null,
    context: compactGuaguaQuoteText(fields.get("context") ?? ""),
  };
}

export type GuaguaFeishuRadarState = "live" | "sleeping" | "paused" | "unknown";

export interface GuaguaFeishuRadarStatus {
  readonly state: GuaguaFeishuRadarState;
  readonly checkedAt: string | null;
}

const FEISHU_POLLER_WORKFLOW = "guagua-feishu";
// The poller starts every 60 s and runs ~50 s of radar cycles; allow one missed start.
export const FEISHU_RADAR_FRESH_MS = 150_000;

function radarEvidence(run: WorkflowRun): "success" | "failure" | "none" {
  const detail = run.detail ?? "";
  if (/^(?:stopped|cancelled|failed|errored)$/i.test(run.status)) return "failure";
  if (/^radar\b/i.test(detail)) {
    const cycles = Number(/\bcycles=(\d+)\b/i.exec(detail)?.[1]);
    const ok = Number(/\bok=(\d+)\b/i.exec(detail)?.[1]);
    return cycles > 0 && ok > 0 ? "success" : "failure";
  }
  return /(?:^|[\s_:-])(?:failed|errored|error|blocked)(?:$|[\s_:-（(])/i.test(detail) ||
    /lark_init_failed|memory gate blocked/i.test(detail)
    ? "failure"
    : "none";
}

/** Live state of the `guagua-feishu` radar poller, read from its most recent run. */
export function readFeishuRadarStatus(
  snapshot: WorkflowRunsSnapshot | null | undefined,
  nowMs: number = Date.now(),
): GuaguaFeishuRadarStatus {
  let latest: WorkflowRun | null = null;
  let lastFinished: WorkflowRun | null = null;
  for (const run of snapshot?.runs ?? []) {
    if (run.workflow !== FEISHU_POLLER_WORKFLOW) continue;
    if (latest === null || compareCodePoint(run.startedAt, latest.startedAt) > 0) latest = run;
    if (
      (run.endedAt !== null || !isActiveRunStatus(run.status)) &&
      (!lastFinished || compareCodePoint(run.startedAt, lastFinished.startedAt) > 0)
    ) {
      lastFinished = run;
    }
  }
  if (latest === null) return { state: "unknown", checkedAt: null };
  const checkedAt = [latest.startedAt, latest.updatedAt, latest.endedAt].reduce<string>(
    (last, at) => (at && parseIsoMs(at) > parseIsoMs(last) ? at : last),
    latest.startedAt,
  );
  const ageMs = nowMs - parseIsoMs(checkedAt);
  if (ageMs >= FEISHU_RADAR_FRESH_MS || !parseIsoMs(checkedAt)) {
    return { state: "unknown", checkedAt };
  }
  const detail = latest.detail ?? "";
  if (latest.status === "paused" || /^paused\b/i.test(detail))
    return { state: "paused", checkedAt };
  if (/^off-(?:hours|day)\b/i.test(detail) || /quiet night/i.test(detail)) {
    return { state: "sleeping", checkedAt };
  }
  const evidence = radarEvidence(latest);
  if (evidence === "success") return { state: "live", checkedAt };
  // A new start alone cannot demonstrate recovery after a failed poll.
  if (
    latest.status === "running" &&
    evidence === "none" &&
    (!lastFinished || radarEvidence(lastFinished) !== "failure")
  ) {
    return { state: "live", checkedAt };
  }
  return { state: "unknown", checkedAt };
}

/** An asking run with no open question may already be executing its answer. */
export function isFeishuSending(item: GuaguaWorkingItem): boolean {
  return (
    item.kind === "workflow-run" &&
    item.workflowKind === "feishu" &&
    (item.feishuPreview?.stage === "asking" || item.feishuPreview?.stage === "sending")
  );
}

export function focusGuaguaRelayModelOnFeishu(
  model: GuaguaRelayViewModel,
  showTasks = false,
): {
  readonly clear: boolean;
  readonly model: GuaguaRelayViewModel;
  readonly sending: ReadonlyArray<GuaguaWorkingRunItem>;
  readonly otherNeedsCount: number;
} {
  const needs = model.needs.filter(
    (item) => item.kind === "feishu" || (showTasks && item.kind === "pr"),
  );
  const topics = model.working.filter(
    (item): item is GuaguaWorkingRunItem =>
      item.kind === "workflow-run" && item.workflowKind === "feishu",
  );
  const working = topics.filter((item) => !isFeishuSending(item));
  const sending = topics.filter(isFeishuSending);
  const alerts = model.alerts.filter(
    (item) => item.component === "feishu-send" || item.component === "feishu-readback",
  );
  const clear = !needs.length && !topics.length && !alerts.length;
  const taskNeeds =
    showTasks && clear
      ? model.needs.filter((item) => item.kind === "handoff" || item.kind === "orphan-child")
      : [];
  const taskRuns =
    showTasks && clear
      ? [
          ...model.working.filter(
            (item) => item.kind === "child-thread" || item.workflowKind === "handoff",
          ),
          ...(model.results ?? []),
        ]
      : [];
  const otherNeedsCount =
    model.needs.length -
    needs.length +
    model.working.length -
    topics.length +
    model.briefs.length +
    model.alerts.length -
    alerts.length;
  return {
    sending,
    clear,
    model: {
      needs: [...needs, ...taskNeeds],
      working: [...working, ...taskRuns],
      briefs: [],
      alerts,
      counts: {
        needs: needs.length + taskNeeds.length,
        workflowNeeds: needs.length + taskNeeds.filter((item) => item.kind === "handoff").length,
        orphanNeeds: taskNeeds.filter((item) => item.kind === "orphan-child").length,
        working: working.length + taskRuns.length,
        brief: alerts.length,
        alerts: alerts.length,
        unlistedOpenQuestions: model.counts.unlistedOpenQuestions,
        total: needs.length + working.length + alerts.length + taskNeeds.length + taskRuns.length,
      },
    },
    otherNeedsCount,
  };
}

/** An ordinary message waits in the radar section. Only an urgent one asks for attention. */
export function isRadarOnly(item: GuaguaNeedsItem): boolean {
  return item.kind === "feishu" && item.urgency !== "P0";
}

export type FeishuSource = GuaguaFeishuCard | GuaguaWorkingRunItem;

export function feishuSourceKey(source: FeishuSource) {
  const route = source.kind === "feishu" ? source : source.feishuPreview;
  return route?.topicKey ? "topic:" + route.topicKey : "run:" + source.runId;
}

export function groupFeishuSources(
  sources: ReadonlyArray<FeishuSource>,
  overrides: ReadonlyMap<string, string>,
) {
  const groups = new Map<string, FeishuSource[]>();
  const latest = new Map<string, FeishuSource>();
  const version = (source: FeishuSource) =>
    (source.kind === "feishu" ? source : source.feishuPreview)?.messageVersion ?? 0;
  for (const source of sources) {
    const key = feishuSourceKey(source);
    const previous = latest.get(key);
    if (
      !previous ||
      version(source) > version(previous) ||
      (version(source) === version(previous) && source.kind === "feishu")
    )
      latest.set(key, source);
  }
  for (const source of latest.values()) {
    const route = source.kind === "feishu" ? source : source.feishuPreview;
    const key =
      overrides.get(source.runId) ??
      (route?.clusterKey ? "cluster:" + route.clusterKey : feishuSourceKey(source));
    const group = groups.get(key) ?? [];
    group.push(source);
    groups.set(key, group);
  }
  return groups;
}
