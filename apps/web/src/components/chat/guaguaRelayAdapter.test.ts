import {
  EnvironmentId,
  ThreadId,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  adaptGuaguaRelayModel,
  compactGuaguaQuoteText,
  countGuaguaActionableNeeds,
  focusGuaguaRelayModelOnFeishu,
  readFeishuPreviewTags,
  readFeishuRadarStatus,
  resolveGuaguaExecutionOutcome,
  summarizeGuaguaRelaySnapshot,
  validateFeishuEditDraft,
  type GuaguaChildThreadCandidate,
} from "./guaguaRelayAdapter";

const ENV_ID = EnvironmentId.make("env-test-1");
const OTHER_ENV_ID = EnvironmentId.make("env-other");
const MAIN_THREAD_ID = ThreadId.make("thread-main");
const NOW_MS = Date.parse("2026-12-08T12:00:00.000Z");

function makeRun(
  overrides: Partial<WorkflowRun> & { readonly runId: string; readonly workflow: string },
): WorkflowRun {
  return {
    version: 1,
    title: overrides.workflow,
    status: "waiting",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    tags: ["bot:guagua"],
    startedAt: "2026-12-08T01:00:00.000Z",
    updatedAt: "2026-12-08T01:05:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function makeQuestion(
  overrides: Partial<WorkflowQuestion> & { readonly runId: string; readonly name: string },
): WorkflowQuestion {
  return {
    request: { title: overrides.name, choices: ["确认"] },
    askedAt: "2026-12-08T01:01:00.000Z",
    thread: null,
    ...overrides,
  };
}

function makeChildThread(overrides: {
  readonly id: ThreadId;
  readonly title: string;
  readonly environmentId?: EnvironmentId;
  readonly status?: string;
  readonly activityRunStatus?: string | null;
  readonly latestRunStopRequested?: boolean;
  readonly lastError?: string | null;
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  readonly workflowStep?: boolean;
  readonly settledAt?: string | null;
  readonly updatedAt?: string;
}): GuaguaChildThreadCandidate {
  return {
    id: overrides.id,
    environmentId: overrides.environmentId ?? ENV_ID,
    title: overrides.title,
    delegatedFrom: null,
    workflowRun: null,
    lineage: overrides.workflowStep ? { workflowStep: true } : {},
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: overrides.hasPendingUserInput ?? false,
    archivedAt: null,
    settledOverride: null,
    settledAt: overrides.settledAt ?? null,
    updatedAt: overrides.updatedAt ?? "2026-12-08T11:20:00.000Z",
    source: {
      createdBy: "agent",
      creationSource: "mcp",
      status: overrides.status ?? "completed",
      activityRunStatus: overrides.activityRunStatus ?? null,
      latestRunStopRequested: overrides.latestRunStopRequested,
      lastError: overrides.lastError ?? null,
    },
  };
}

describe("guaguaRelayAdapter", () => {
  it("maps structured workflow questions into 3 tabs with deterministic binary code-point ordering", () => {
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({ runId: "run-b", workflow: "guagua-feishu-topic", version: 5 }),
        makeRun({ runId: "run-A", workflow: "guagua-feishu-topic", version: 5 }),
        makeRun({ runId: "run-p1", workflow: "guagua-pr-watch", version: 4 }),
        makeRun({
          runId: "run-w1",
          workflow: "guagua-handoff",
          version: 1,
          tags: ["bot:guagua", "source:handoff", "thread:thread-child-1"],
        }),
        makeRun({
          runId: "run-ci-1",
          workflow: "guagua-pr-watch",
          version: 4,
          title: "PR #1990 · 等待 CI",
          status: "waiting",
          detail: "sleep recheck-wait-0",
        }),
        makeRun({ runId: "run-brief-1", workflow: "guagua-brief-card", version: 2 }),
        makeRun({ runId: "run-linear-1", workflow: "guagua-linear-triage", version: 1 }),
        makeRun({ runId: "run-alert-1", workflow: "guagua-feishu-alert", version: 1 }),
      ],
      questions: [
        // Same askedAt: binary code-point puts "run-A" (65) before "run-b" (98), matching SQLite & guagua_inbox.mjs.
        makeQuestion({
          runId: "run-b",
          name: "decide-0",
          kind: "danger",
          askedAt: "2026-12-08T01:01:00.000Z",
          request: {
            title: "Second",
            choices: ["发稳妥版", "edit_send", "暂不回复"],
            data: { guaguaCardKind: "feishu", summary: "第二条", steadyDraft: "草稿二" },
          },
        }),
        makeQuestion({
          runId: "run-A",
          name: "decide-0",
          kind: "danger",
          askedAt: "2026-12-08T01:01:00.000Z",
          request: {
            title: "[飞书] Android 原生 · 林舟",
            choices: ["发稳妥版", "发简短版", "edit_send", "暂不回复"],
            choiceDetails: [{ value: "edit_send", requireReason: true, description: "改后再发" }],
            data: {
              guaguaCardKind: "feishu",
              targetLabel: "飞书 · Android 原生",
              senderName: "林舟",
              quote: "1985 麻烦看下权限",
              summary: "林舟询问 PR #1985 合并权限",
              steadyDraft: "我看过了，我先帮你点合入。",
              shortDraft: "收到，我先帮你合。",
              shadowMode: false,
              urgency: "P1",
              body: "full markdown",
            },
          },
        }),
        makeQuestion({
          runId: "run-p1",
          name: "merge-confirm-0",
          kind: "danger",
          askedAt: "2026-12-08T01:02:00.000Z",
          request: {
            title: "[PR] PR #1988 全绿可合",
            choices: ["Squash 合并", "普通合并", "暂不合并"],
            data: {
              guaguaCardKind: "pr",
              repository: "acme/demo-app",
              number: 1988,
              prTitle: "fix(startup): forward-port",
              statusSummary: "CI 16/16 全绿 · AM 已批 · 可安全合入",
              shadowMode: false,
              body: "pr markdown",
            },
          },
        }),
        makeQuestion({
          runId: "run-w1",
          name: "review-handoff",
          kind: "handoff",
          askedAt: "2026-12-08T01:03:00.000Z",
          request: {
            title: "[完工] 生图优化真机验证",
            choices: ["已知晓", "打回重做"],
            choiceDetails: [
              { value: "打回重做", requireReason: true, description: "打回原子线程" },
            ],
            data: {
              guaguaCardKind: "handoff",
              threadId: "thread-child-1",
              title: "生图优化真机验证",
              summary: "Pixel 6 双权益路径已验通",
              changes: ["apps/foo.kt"],
              needsDecision: "确认是否推送",
              status: "completed",
              body: "handoff markdown",
            },
          },
        }),
        makeQuestion({
          runId: "run-brief-1",
          name: "open-brief",
          kind: "brief",
          askedAt: "2026-12-08T01:04:00.000Z",
          request: {
            title: "呱呱今日开盘 · 12-08",
            choices: ["已知晓，进入收件箱处理"],
            data: {
              guaguaCardKind: "brief",
              summaryLines: ["开放 PR：1 个", "内存余量：58%"],
              body: "brief markdown",
            },
          },
        }),
        makeQuestion({
          runId: "run-linear-1",
          name: "triage-linear",
          kind: "triage",
          askedAt: "2026-12-08T01:05:00.000Z",
          request: {
            title: "Linear · DEMO-101",
            choices: ["已知晓"],
            data: {
              guaguaCardKind: "linear",
              summaryLines: ["DEMO-101（High · Todo）：启动缓存"],
              body: "linear markdown",
            },
          },
        }),
        makeQuestion({
          runId: "run-alert-1",
          name: "ack-alert",
          kind: "health",
          askedAt: "2026-12-08T01:06:00.000Z",
          request: {
            title: "飞书凭证预警",
            choices: ["已知晓"],
            data: {
              guaguaCardKind: "alert",
              component: "feishu-token",
              severity: "warning",
              detail: "剩余 18 小时",
              hint: "请执行 lark-cli auth login",
              body: "alert markdown",
            },
          },
        }),
      ],
    };

    const model = adaptGuaguaRelayModel({
      snapshot,
      environmentId: ENV_ID,
      activeThreadId: MAIN_THREAD_ID,
      nowMs: NOW_MS,
    });

    expect(model.counts).toEqual({
      needs: 4,
      workflowNeeds: 4,
      orphanNeeds: 0,
      working: 1,
      brief: 3,
      alerts: 1,
      unlistedOpenQuestions: 0,
      total: 8,
    });
    const summary = summarizeGuaguaRelaySnapshot(snapshot);
    expect(summary.pendingDecisionCount).toBe(4);
    expect([...summary.coveredHandoffCutoffByThreadId.keys()]).toEqual(["thread-child-1"]);
    expect(summary.coveredHandoffCutoffByThreadId.get(ThreadId.make("thread-child-1"))).toBe(
      Date.parse("2026-12-08T01:00:00.000Z"),
    );

    expect(
      model.needs.map((item) => ("code" in item ? `${item.code}:${item.runId}` : item.kind)),
    ).toEqual(["F1:run-A", "F2:run-b", "P1:run-p1", "W1:run-w1"]);
    expect(model.working[0]?.code).toBe("R1");
    expect(model.briefs.map((item) => item.code)).toEqual(["B1", "L1"]);
    expect(model.alerts.map((item) => item.code)).toEqual(["A1"]);
  });

  it("aligns Feishu edit draft validation with backend sanitization rules", () => {
    // Strips control chars, <at> tags, and @all/@所有人 before counting against 800.
    const clean = validateFeishuEditDraft('  @所有人 <at user_id="u1">张三</at> 收到，稍后看。  ');
    expect(clean).toEqual({
      normalizedText: "收到，稍后看。",
      charCount: 7,
      issue: null,
    });
    expect(validateFeishuEditDraft("@all   ").issue).toBe("empty");
    expect(validateFeishuEditDraft("x".repeat(801)).issue).toBe("too_long");
    expect(validateFeishuEditDraft("发个代码 ```ts\n1\n```").issue).toBe("forbidden_content");
    expect(validateFeishuEditDraft("看下 https://evil.example.com/a").issue).toBe("disallowed_url");
    expect(
      validateFeishuEditDraft("已合入 https://github.com/acme/demo-app/pull/1988").issue,
    ).toBeNull();
    expect(
      validateFeishuEditDraft("参考 https://github.com/octocat/hello-world/issues/42").issue,
    ).toBeNull();
    expect(validateFeishuEditDraft("文档 https://example.feishu.cn/docx/abc123").issue).toBeNull();
    expect(validateFeishuEditDraft("单子 https://linear.app/acme/issue/DEMO-101").issue).toBeNull();
    expect(validateFeishuEditDraft("缺仓库 https://github.com/acme").issue).toBe("disallowed_url");
    expect(validateFeishuEditDraft("明文 http://github.com/acme/demo-app/pull/1").issue).toBe(
      "disallowed_url",
    );
    expect(validateFeishuEditDraft("内网 http://127.0.0.1:8080/admin").issue).toBe(
      "disallowed_url",
    );
    expect(validateFeishuEditDraft("路径 /Users/dev/.ssh/id_rsa").issue).toBe("forbidden_content");
    expect(validateFeishuEditDraft("密钥 sk-abcdefghijkl123456").issue).toBe("forbidden_content");
  });

  it.each([
    { title: "explicit stop", latestRunStopRequested: true, expected: 0 },
    { title: "provider interruption", latestRunStopRequested: false, expected: 1 },
    { title: "missing stop signal", lastError: "Stopped by user", expected: 1 },
    { title: "failure after stop", latestRunStopRequested: true, status: "failed", expected: 1 },
    {
      title: "approval after stop",
      latestRunStopRequested: true,
      hasPendingApprovals: true,
      expected: 1,
    },
    {
      title: "question after stop",
      latestRunStopRequested: true,
      hasPendingUserInput: true,
      expected: 1,
    },
  ])("keeps cards and counts aligned for $title", ({ expected, ...scenario }) => {
    const thread = makeChildThread({
      id: ThreadId.make("child"),
      status: "interrupted",
      ...scenario,
    });
    const input = {
      snapshot: null,
      environmentId: ENV_ID,
      activeThreadId: MAIN_THREAD_ID,
      threads: [thread],
      nowMs: NOW_MS,
    };
    const model = adaptGuaguaRelayModel(input);
    expect(model.needs).toHaveLength(expected);
    expect(model.counts.orphanNeeds).toBe(expected);
    expect(countGuaguaActionableNeeds(input)).toBe(expected);
    expect(model.working).toHaveLength(0);
    expect(model.results ?? []).toHaveLength(0);
  });

  it("hides completed child threads completely and only surfaces stuck threads in needs with unified actionable counts", () => {
    const childCovered = ThreadId.make("thread-child-covered");
    const childCompleted = ThreadId.make("thread-child-completed");
    const childStuckFailed = ThreadId.make("thread-child-stuck-failed");
    const childStuckApproval = ThreadId.make("thread-child-stuck-approval");
    const childStale = ThreadId.make("thread-child-stale");
    const childOtherEnv = ThreadId.make("thread-child-other-env");
    const childDismissed = ThreadId.make("thread-child-dismissed");
    const childResurfaced = ThreadId.make("thread-child-resurfaced");
    const childSettled = ThreadId.make("thread-child-settled");

    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({
          runId: "run-handoff-covered",
          workflow: "guagua-handoff",
          tags: ["bot:guagua", "source:handoff", `thread:${childCovered}`],
          status: "completed",
          startedAt: "2026-12-08T11:30:00.000Z",
          updatedAt: "2026-12-08T11:30:00.000Z",
          endedAt: "2026-12-08T11:30:00.000Z",
        }),
      ],
      questions: [],
    };

    const threads = [
      makeChildThread({ id: MAIN_THREAD_ID, title: "呱呱", status: "failed" }),
      makeChildThread({ id: childCovered, title: "已交回执卡住子线程", status: "failed" }),
      makeChildThread({ id: childCompleted, title: "普通已完工子线程", status: "completed" }),
      makeChildThread({
        id: childStuckFailed,
        title: "编译失败卡住子线程",
        status: "failed",
        lastError: "Gradle exit 1",
      }),
      makeChildThread({
        id: childStuckApproval,
        title: "等待审批子线程",
        status: "running",
        activityRunStatus: "running",
        hasPendingApprovals: true,
      }),
      makeChildThread({
        id: childStale,
        title: "超过 24h 旧卡住子线程",
        status: "failed",
        updatedAt: "2026-12-06T11:00:00.000Z",
      }),
      makeChildThread({
        id: childOtherEnv,
        title: "跨环境卡住子线程",
        status: "failed",
        environmentId: OTHER_ENV_ID,
      }),
      makeChildThread({
        id: childDismissed,
        title: "已忽略卡住子线程",
        status: "failed",
        updatedAt: "2026-12-08T11:00:00.000Z",
      }),
      makeChildThread({
        id: childResurfaced,
        title: "有新活动自动恢复卡住子线程",
        status: "interrupted",
        updatedAt: "2026-12-08T11:45:00.000Z",
      }),
      makeChildThread({
        id: childSettled,
        title: "已自动收起卡住子线程",
        status: "failed",
        settledAt: "2026-12-08T11:30:00.000Z",
      }),
    ];
    const dismissedOrphans = {
      [`${ENV_ID}:${childDismissed}`]: "2026-12-08T11:00:00.000Z",
      [`${ENV_ID}:${childResurfaced}`]: "2026-12-08T09:00:00.000Z",
    };

    const model = adaptGuaguaRelayModel({
      snapshot,
      environmentId: ENV_ID,
      activeThreadId: MAIN_THREAD_ID,
      nowMs: NOW_MS,
      dismissedOrphans,
      threads,
    });

    expect(
      model.needs.map((item) => (item.kind === "orphan-child" ? item.threadId : null)),
    ).toEqual([childStuckFailed, childStuckApproval, childResurfaced]);
    expect(model.counts.workflowNeeds).toBe(0);
    expect(model.counts.orphanNeeds).toBe(3);
    expect(model.counts.needs).toBe(3);
    expect(
      countGuaguaActionableNeeds({
        snapshot,
        environmentId: ENV_ID,
        activeThreadId: MAIN_THREAD_ID,
        threads,
        dismissedOrphans,
        nowMs: NOW_MS,
      }),
    ).toBe(model.counts.needs);
  });

  it("cleans legacy jargon titles on PR watch runs and brief cards, filters periodic pollers, and resolves execution receipts", () => {
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({
          runId: "run-poller",
          workflow: "guagua-pr",
          title: "guagua-pr trigger:guagua-pr/every:600000:2026-12-08T06:16:43.760Z",
          status: "running",
        }),
        makeRun({
          runId: "run-pr-legacy",
          workflow: "guagua-pr-watch",
          title:
            "[影子] PR #1988 · CI 失败（Unit Tests (shard 5)、Unit Tests (testDebugUnitTest)） / GitHub mergeState=UNSTABLE · fix(startup): forward-port ad cache restore (DEMO-101)",
          status: "waiting",
          detail: "sleep recheck-wait-2",
          subject: {
            kind: "pullRequest",
            key: "1988",
            address: {},
            title: "PR #1988",
            url: "https://github.com/acme/demo-app/pull/1988",
          },
        }),
        makeRun({
          runId: "run-brief-legacy",
          workflow: "guagua-brief-card",
          title: "呱呱今日开盘 · 12-08 · 待拍板 1 · 开放 PR 1 · 内存余量 50%（影子期）",
          status: "waiting",
        }),
      ],
      questions: [
        makeQuestion({
          runId: "run-brief-legacy",
          name: "open-brief",
          kind: "brief",
          request: {
            title: "呱呱今日开盘 · 12-08 · 待拍板 1 · 开放 PR 1 · 内存余量 50%（影子期）",
            choices: ["已知晓，进入收件箱处理"],
            data: {
              dateLabel: "12-08",
              openPrCount: 1,
              needsYouCount: 1,
              shadowMode: true,
              body: "- **16 GB 内存余量**：50% 可用",
            },
          },
        }),
      ],
    };

    const model = adaptGuaguaRelayModel({
      snapshot,
      environmentId: ENV_ID,
      activeThreadId: MAIN_THREAD_ID,
      nowMs: NOW_MS,
    });

    // Periodic poller run is hidden; PR watch card is cleaned into crisp 2-line Chinese summary.
    expect(model.working).toHaveLength(1);
    const prRun = model.working[0]!;
    expect(prRun.kind).toBe("workflow-run");
    if (prRun.kind === "workflow-run") {
      expect(prRun.title).toBe("PR #1988 · CI unit tests failed");
      expect(prRun.subtitle).toBe("Unit tests failed, watching for recheck · DEMO-101");
      expect(prRun.stepKind).toBe("recheck_wait");
      expect(prRun.shadowMode).toBe(true);
      expect(prRun.statusTone).toBe("warning");
    }

    // Legacy brief title loses jargon/shadow suffix and populates 2 concise summary lines.
    expect(model.briefs).toHaveLength(1);
    expect(model.briefs[0]?.title).toBe("今日开盘 · 12-08");
    expect(model.briefs[0]?.shadowMode).toBe(true);
    expect(model.briefs[0]?.summaryLines).toEqual([
      "1 个开放 PR 待盯 · 内存余量 50%",
      "另有 1 条待你拍板",
    ]);

    // Execution outcome mapping covers trial, live, rework, dismiss, and blocked runs.
    const baseSub = {
      key: "r:q",
      runId: "r",
      questionName: "q",
      code: "F1",
      title: "回复林舟",
      submittedAt: "2026-12-08T01:00:00.000Z",
      instantDismiss: false,
    } as const;
    expect(
      resolveGuaguaExecutionOutcome({
        submission: {
          ...baseSub,
          cardKind: "feishu",
          choice: "采用稳妥版（影子仅记录）",
          shadowMode: true,
        },
        run: makeRun({ runId: "r", workflow: "guagua-feishu-topic", status: "completed" }),
        hasActiveAlerts: false,
      }).receiptKind,
    ).toBe("feishu_shadow");
    expect(
      resolveGuaguaExecutionOutcome({
        submission: { ...baseSub, cardKind: "feishu", choice: "发稳妥版", shadowMode: false },
        run: makeRun({
          runId: "r",
          workflow: "guagua-feishu-topic",
          status: "completed",
          result: { action: "sent", verified: true },
        }),
        hasActiveAlerts: false,
      }).receiptKind,
    ).toBe("feishu_sent");
    expect(
      resolveGuaguaExecutionOutcome({
        submission: { ...baseSub, cardKind: "pr", choice: "Squash 合并", shadowMode: false },
        run: makeRun({
          runId: "r",
          workflow: "guagua-pr-watch",
          status: "stopped",
          detail: "合并已被拦截：headSha 已变化",
        }),
        hasActiveAlerts: true,
      }),
    ).toEqual({ outcome: "blocked", receiptKind: "blocked", hasAlertHint: true });
    expect(
      resolveGuaguaExecutionOutcome({
        submission: { ...baseSub, cardKind: "handoff", choice: "打回重做", shadowMode: false },
        run: makeRun({ runId: "r", workflow: "guagua-handoff", status: "completed" }),
        hasActiveAlerts: false,
      }).receiptKind,
    ).toBe("handoff_rework");
  });

  it("keeps identical run.startedAt cutoff across open and closed states and ignores non-handoff workflows even if self-labeled handoff", () => {
    const handoffChild = ThreadId.make("thread-child-ack-race");
    const spoofedThread = ThreadId.make("thread-spoofed-handoff");

    // 10:00 handoff card opened, 10:05 new legacy receipt arrives, 10:10 user clicks Ack (updatedAt/endedAt = 10:10).
    const closedSnapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({
          runId: "run-handoff-closed",
          workflow: "guagua-handoff",
          status: "completed",
          tags: ["bot:guagua", "source:handoff", `thread:${handoffChild}`],
          startedAt: "2026-12-08T10:00:00.000Z",
          updatedAt: "2026-12-08T10:10:00.000Z",
          endedAt: "2026-12-08T10:10:00.000Z",
        }),
        makeRun({
          runId: "run-feishu-spoof-handoff",
          workflow: "guagua-feishu-topic",
          status: "waiting",
          startedAt: "2026-12-08T10:00:00.000Z",
          updatedAt: "2026-12-08T10:00:00.000Z",
        }),
      ],
      questions: [
        // Non-handoff workflow self-reporting guaguaCardKind: "handoff" MUST NOT contribute a cutoff!
        makeQuestion({
          runId: "run-feishu-spoof-handoff",
          name: "decide-0",
          kind: "danger",
          askedAt: "2026-12-08T10:09:00.000Z",
          request: {
            title: "Spoofed handoff kind from non-handoff workflow",
            choices: ["发稳妥版"],
            data: {
              guaguaCardKind: "handoff",
              threadId: spoofedThread,
              summary: "非回执工作流",
              steadyDraft: "收到",
            },
          },
        }),
      ],
    };

    const closedSummary = summarizeGuaguaRelaySnapshot(closedSnapshot);
    const cutoffAfterClose = closedSummary.coveredHandoffCutoffByThreadId.get(handoffChild);
    expect(cutoffAfterClose).toBe(Date.parse("2026-12-08T10:00:00.000Z"));
    expect(Date.parse("2026-12-08T10:05:00.000Z") > cutoffAfterClose!).toBe(true);
    expect(closedSummary.coveredHandoffCutoffByThreadId.has(spoofedThread)).toBe(false);

    // While open, cutoff is the EXACT same `run.startedAt` (never moves forward or backward on close).
    const openSnapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({
          runId: "run-handoff-open",
          workflow: "guagua-handoff",
          status: "waiting",
          tags: ["bot:guagua", "source:handoff", `thread:${handoffChild}`],
          startedAt: "2026-12-08T10:00:00.000Z",
          updatedAt: "2026-12-08T10:10:00.000Z",
        }),
      ],
      questions: [
        makeQuestion({
          runId: "run-handoff-open",
          name: "review-handoff",
          kind: "handoff",
          askedAt: "2026-12-08T10:00:06.000Z",
          request: {
            title: "[完工] 固定上报时间测试",
            choices: ["已知晓", "打回重做"],
            data: {
              guaguaCardKind: "handoff",
              threadId: handoffChild,
              reportedAtIso: "2026-12-08T10:00:05.000Z",
              title: "固定上报时间测试",
              summary: "已完成",
              status: "completed",
            },
          },
        }),
      ],
    };
    const openSummary = summarizeGuaguaRelaySnapshot(openSnapshot);
    expect(openSummary.coveredHandoffCutoffByThreadId.get(handoffChild)).toBe(cutoffAfterClose);

    // Invalid `run.startedAt` skips writing cutoff on BOTH open and closed paths (never falls back to askedAt).
    const invalidStartedAtThread = ThreadId.make("thread-invalid-started-at");
    const invalidSnapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({
          runId: "run-handoff-invalid-started-at",
          workflow: "guagua-handoff",
          status: "waiting",
          tags: ["bot:guagua", "source:handoff", `thread:${invalidStartedAtThread}`],
          startedAt: "not-a-timestamp",
          updatedAt: "2026-12-08T10:10:00.000Z",
        }),
      ],
      questions: [
        makeQuestion({
          runId: "run-handoff-invalid-started-at",
          name: "review-handoff",
          kind: "handoff",
          askedAt: "2026-12-08T10:00:06.000Z",
          request: {
            title: "[完工] 异常启动时间测试",
            choices: ["已知晓"],
            data: {
              guaguaCardKind: "handoff",
              threadId: invalidStartedAtThread,
              title: "异常启动时间测试",
              summary: "已完成",
              status: "completed",
            },
          },
        }),
      ],
    };
    const invalidSummary = summarizeGuaguaRelaySnapshot(invalidSnapshot);
    expect(invalidSummary.coveredHandoffCutoffByThreadId.has(invalidStartedAtThread)).toBe(false);
  });

  it("compacts media tags and bare URLs in quotes cleanly", () => {
    expect(
      compactGuaguaQuoteText(
        '看下 <video key="x" duration="13s"/> <video key="y"/> <image key="1"/> <file name="doc"/> <audio key="a"/> https://example.com/a/b/c?x=1，谢谢',
      ),
    ).toBe("看下 <视频 13s> <视频> <图片> <文件> <语音> <链接>，谢谢");
  });

  it("parses explicit briefMetrics/briefAlerts and derives legacy 4-tile metrics with noise-free on-demand alerts", () => {
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({ runId: "run-brief-v2", workflow: "guagua-brief-card", version: 3 }),
        makeRun({ runId: "run-brief-legacy-healthy", workflow: "guagua-brief-card", version: 2 }),
        makeRun({ runId: "run-brief-legacy-alert", workflow: "guagua-brief-card", version: 2 }),
      ],
      questions: [
        makeQuestion({
          runId: "run-brief-v2",
          name: "open-brief",
          kind: "brief",
          askedAt: "2026-12-15T01:00:00.000Z",
          request: {
            title: "今日开盘 · 12-15",
            choices: ["已知晓，进入收件箱处理"],
            data: {
              guaguaCardKind: "brief",
              dateLabel: "12-15",
              memoryText: "18%",
              briefMetrics: [
                {
                  key: "needs",
                  label: "待拍板",
                  value: "2 条",
                  subtext: "1 飞书 · 1 PR",
                  tone: "warning",
                },
                {
                  key: "open_pr",
                  label: "开放 PR",
                  value: "3 个",
                  subtext: "1 全绿可合",
                  tone: "info",
                },
                {
                  key: "linear",
                  label: "Linear 活跃",
                  value: "4 条",
                  subtext: "2 In Progress",
                  tone: "info",
                },
                { key: "quota", label: "额度", value: "$162.40", subtext: "总额 $200", tone: "ok" },
              ],
              briefAlerts: [{ label: "内存偏紧 18%（低于 25%）", tone: "warning" }],
              body: "structured brief body",
            },
          },
        }),
        makeQuestion({
          runId: "run-brief-legacy-healthy",
          name: "open-brief",
          kind: "brief",
          askedAt: "2026-12-15T01:01:00.000Z",
          request: {
            title: "呱呱今日开盘 · 12-15",
            choices: ["已知晓"],
            data: {
              guaguaCardKind: "brief",
              dateLabel: "12-15",
              needsYouCount: 0,
              openPrCount: 2,
              linearLine: "5 条活跃（2 In Progress / 3 Todo）",
              kaonQuotaLine: "剩余 $142.50 / $200",
              memoryText: "52% 可用",
              feishuAuthLine: "正常（剩余 120h）",
              body: "legacy healthy brief body",
            },
          },
        }),
        makeQuestion({
          runId: "run-brief-legacy-alert",
          name: "open-brief",
          kind: "brief",
          askedAt: "2026-12-15T01:02:00.000Z",
          request: {
            title: "呱呱今日开盘 · 12-15",
            choices: ["已知晓"],
            data: {
              guaguaCardKind: "brief",
              dateLabel: "12-15",
              needsYouCount: 3,
              openPrCount: 0,
              linearLine: "暂无活跃",
              kaonQuotaLine: "已用 92%",
              memoryText: "19%",
              feishuAuthLine: "正常（剩余 24h）",
              body: "legacy alert brief body",
            },
          },
        }),
      ],
    };

    const model = adaptGuaguaRelayModel({
      snapshot,
      environmentId: ENV_ID,
      activeThreadId: MAIN_THREAD_ID,
      nowMs: NOW_MS,
    });

    expect(model.briefs).toHaveLength(3);

    // 1. Explicit v2 payload passes through directly.
    const v2 = model.briefs[0]!;
    expect(v2.dateLabel).toBe("12-15");
    expect(v2.briefMetrics).toEqual([
      { key: "needs", label: "待拍板", value: "2 条", subtext: "1 飞书 · 1 PR", tone: "warning" },
      { key: "open_pr", label: "开放 PR", value: "3 个", subtext: "1 全绿可合", tone: "info" },
      {
        key: "linear",
        label: "Linear 活跃",
        value: "4 条",
        subtext: "2 In Progress",
        tone: "info",
      },
      { key: "quota", label: "额度", value: "$162.40", subtext: "总额 $200", tone: "ok" },
    ]);
    expect(v2.briefAlerts).toEqual([{ label: "内存偏紧 18%（低于 25%）", tone: "warning" }]);

    // 2. Legacy healthy brief derives 4 tiles and suppresses healthy memory/Feishu noise.
    const legacyHealthy = model.briefs[1]!;
    expect(legacyHealthy.dateLabel).toBe("12-15");
    expect(legacyHealthy.briefMetrics).toEqual([
      { key: "needs", label: "Needs decision", value: "0", subtext: "All clear", tone: "ok" },
      { key: "open_pr", label: "Open PRs", value: "2", subtext: "Watching CI", tone: "info" },
      {
        key: "linear",
        label: "Linear active",
        value: "5",
        subtext: "2 In Progress / 3 Todo",
        tone: "info",
      },
      { key: "quota", label: "Quota", value: "$142.50", subtext: "Budget $200", tone: "ok" },
    ]);
    expect(legacyHealthy.briefAlerts).toEqual([]);

    // 3. Legacy abnormal brief derives low-memory (<25%) and expiring-Feishu (<48h) alerts.
    const legacyAlert = model.briefs[2]!;
    expect(legacyAlert.briefMetrics).toEqual([
      {
        key: "needs",
        label: "Needs decision",
        value: "3",
        subtext: "Pending your action",
        tone: "warning",
      },
      { key: "open_pr", label: "Open PRs", value: "0", subtext: "None open", tone: "ok" },
      { key: "linear", label: "Linear active", value: "0", subtext: "None active", tone: "ok" },
      { key: "quota", label: "Quota", value: "92%", subtext: "Used", tone: "error" },
    ]);
    expect(legacyAlert.briefAlerts).toEqual([
      { label: "Low memory 19% (below 25% floor)", tone: "warning" },
      { label: "Feishu auth expires in 24h", tone: "warning" },
    ]);

    // 4. Legacy daily spend format ("今日 $5.94/$200 3.0%") and internal linear source prefix ("t3_tracker") normalize cleanly.
    const compactSnapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({ runId: "run-brief-legacy-compact", workflow: "guagua-brief-card", version: 2 }),
      ],
      questions: [
        makeQuestion({
          runId: "run-brief-legacy-compact",
          name: "open-brief",
          kind: "brief",
          askedAt: "2026-12-15T01:43:00.000Z",
          request: {
            title: "呱呱今日开盘 · 12-15",
            choices: ["已知晓"],
            data: {
              guaguaCardKind: "brief",
              dateLabel: "12-15",
              needsYouCount: 0,
              openPrCount: 1,
              linearLine: "已接入（t3_tracker, 追踪 3 条指派单）",
              kaonQuotaLine: "今日 $5.94/$200 3.0%",
              memoryText: "67% 可用",
              feishuAuthLine: "正常（valid，剩余 167.7 小时）",
              body: "### 系统与运行态\n- **安全模式**：实操",
            },
          },
        }),
      ],
    };
    const compactModel = adaptGuaguaRelayModel({
      snapshot: compactSnapshot,
      environmentId: ENV_ID,
      activeThreadId: MAIN_THREAD_ID,
      nowMs: NOW_MS,
    });
    expect(compactModel.briefs[0]?.briefMetrics).toEqual([
      { key: "needs", label: "Needs decision", value: "0", subtext: "All clear", tone: "ok" },
      { key: "open_pr", label: "Open PRs", value: "1", subtext: "Watching CI", tone: "info" },
      {
        key: "linear",
        label: "Linear active",
        value: "3",
        subtext: "追踪 3 条指派单",
        tone: "info",
      },
      { key: "quota", label: "Quota", value: "$5.94", subtext: "3.0% / $200", tone: "ok" },
    ]);
    expect(compactModel.briefs[0]?.briefAlerts).toEqual([]);
  });
});

describe("Feishu focus mode", () => {
  const previewTags = [
    "bot:guagua",
    "source:feishu",
    "feishu:at_me",
    "feishu:stage:drafting",
    "feishu:topic:oc_1:om_1",
    "feishu:kind:at_me",
    "feishu:from:林舟",
    "feishu:chat:Android 原生",
    "feishu:quote:1985 已经全绿，麻烦看下合入权限？ https://example.com/" + "x".repeat(80),
    `feishu:at:${Date.parse("2026-12-08T01:59:30.000Z")}`,
  ];

  it("reads preview tags a topic run sets before drafting", () => {
    const preview = readFeishuPreviewTags(previewTags);
    expect(preview).toMatchObject({
      stage: "drafting",
      kind: "at_me",
      senderName: "林舟",
      chatName: "Android 原生",
      messageAt: "2026-12-08T01:59:30.000Z",
    });
    expect(preview?.quote?.startsWith("1985 已经全绿")).toBe(true);
    expect(readFeishuPreviewTags(["bot:guagua", "source:feishu", "feishu:dm"])).toBeNull();
    expect(readFeishuPreviewTags(undefined)).toBeNull();
    expect(
      readFeishuPreviewTags(["feishu:stage:drafting", "feishu:kind:p2p_dm", "feishu:from:Ann"]),
    ).toMatchObject({ kind: "p2p_dm", chatName: null, quote: null, messageAt: null });
  });

  it("keeps only Feishu reply cards and drafting topic runs, counting the rest", () => {
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({ runId: "run-f", workflow: "guagua-feishu-topic" }),
        makeRun({ runId: "run-p", workflow: "guagua-pr-watch" }),
        makeRun({
          runId: "run-draft",
          workflow: "guagua-feishu-topic",
          status: "running",
          tags: previewTags,
        }),
        makeRun({ runId: "run-pr-watch", workflow: "guagua-pr-watch", status: "running" }),
        makeRun({ runId: "run-poller", workflow: "guagua-feishu", status: "running" }),
      ],
      questions: [
        makeQuestion({ runId: "run-f", name: "decide-0", kind: "danger" }),
        makeQuestion({ runId: "run-p", name: "merge-confirm-0" }),
      ],
    };
    const full = adaptGuaguaRelayModel({ snapshot, environmentId: ENV_ID, nowMs: NOW_MS });
    const { model, otherNeedsCount } = focusGuaguaRelayModelOnFeishu(full);

    expect(model.needs.map((item) => item.kind)).toEqual(["feishu"]);
    expect(
      model.working.map((item) => (item.kind === "workflow-run" ? item.runId : item.key)),
    ).toEqual(["run-draft"]);
    const drafting = model.working[0];
    expect(drafting?.kind === "workflow-run" ? drafting.feishuPreview?.senderName : null).toBe(
      "林舟",
    );
    expect(model.briefs).toEqual([]);
    expect(model.alerts).toEqual([]);
    expect(model.counts.needs).toBe(1);
    expect(model.counts.working).toBe(1);
    expect(otherNeedsCount).toBe(2);

    const summary = summarizeGuaguaRelaySnapshot(snapshot);
    expect(summary.pendingDecisionCount).toBe(2);
    expect(summary.pendingFeishuCount).toBe(1);
  });

  it("requires a completed, verified send before issuing a success receipt", () => {
    const submission = {
      key: "r:q",
      runId: "r",
      questionName: "q",
      code: "F",
      cardKind: "feishu",
      title: "reply",
      choice: "发稳妥版",
      shadowMode: false,
      instantDismiss: false,
      submittedAt: "now",
    } as const;
    const outcome = (result: WorkflowRun["result"], status: WorkflowRun["status"] = "completed") =>
      resolveGuaguaExecutionOutcome({
        submission,
        run: makeRun({ runId: "r", workflow: "guagua-feishu-topic", status, result }),
        hasActiveAlerts: false,
      });
    for (const result of [
      null,
      { action: "sent" },
      { action: "sent", verified: false },
      { action: "unverified" },
      { action: "blocked" },
      { action: "failed", verified: true },
    ]) {
      expect(outcome(result).outcome).toBe("blocked");
    }
    const sent = { action: "sent", verified: true, messageVersion: 12 };
    expect(outcome({ ...sent, askName: "q" }).receiptKind).toBe("feishu_sent");
    expect(outcome({ ...sent, askName: "decide-1" }).receiptKind).not.toBe("feishu_sent");
    expect(outcome({ ...sent, askName: null }).receiptKind).not.toBe("feishu_sent");
    for (const status of ["running", "waiting", "stopped", "cancelled", "skipped"] as const) {
      expect(outcome({ action: "sent", verified: true }, status).receiptKind).not.toBe(
        "feishu_sent",
      );
    }
  });

  it("separates asking and sending from drafting even without a question", () => {
    const runs = ["drafting", "asking", "sending"].map((stage) =>
      makeRun({
        runId: stage,
        workflow: "guagua-feishu-topic",
        status: "running",
        tags: ["feishu:stage:" + stage],
      }),
    );
    const focused = focusGuaguaRelayModelOnFeishu(
      adaptGuaguaRelayModel({ snapshot: { runs, questions: [], workflows: [] } }),
    );
    expect(focused.model.working.map((item) => item.key)).toEqual(["run:drafting"]);
    expect(focused.sending.map((item) => item.runId)).toEqual(["asking", "sending"]);
    expect(focused.otherNeedsCount).toBe(0);
  });

  it("keeps send and readback alerts visible and counts only hidden work", () => {
    const runs = ["feishu-readback", "feishu-send", "feishu-token"].map((runId) =>
      makeRun({ runId, workflow: "guagua-feishu-alert" }),
    );
    const questions = runs.map(({ runId }) =>
      makeQuestion({
        runId,
        name: "ack-alert",
        kind: "health",
        request: { title: "alert", choices: ["确认"], data: { component: runId } },
      }),
    );
    const focused = focusGuaguaRelayModelOnFeishu(
      adaptGuaguaRelayModel({ snapshot: { runs, questions, workflows: [] } }),
    );
    expect(focused.model.alerts.map((item) => item.component)).toEqual([
      "feishu-readback",
      "feishu-send",
    ]);
    expect(focused.otherNeedsCount).toBe(1);
  });

  it("keeps a failed poller offline across restarts until a cycle succeeds", () => {
    const poller = (
      runId: string,
      offset: number,
      status: WorkflowRun["status"],
      detail: string | null,
    ) => {
      const at = new Date(NOW_MS - offset).toISOString();
      return makeRun({
        runId,
        workflow: "guagua-feishu",
        status,
        detail,
        startedAt: at,
        updatedAt: at,
        endedAt: status === "running" ? null : at,
      });
    };
    const state = (...runs: WorkflowRun[]) =>
      readFeishuRadarStatus({ workflows: [], questions: [], runs }, NOW_MS).state;
    const starting = poller("starting", 0, "running", null);
    const previousSuccess = poller("old", 120000, "skipped", "radar cycles=10 ok=8");
    const other = {
      ...starting,
      runId: "other",
      workflow: "other",
      status: "completed" as const,
      endedAt: starting.startedAt,
    };
    for (const failure of [
      poller("failed", 60000, "skipped", "radar ok=0 cycles=12"),
      poller("failed", 60000, "stopped", "network error"),
      poller("failed", 60000, "completed", "errored"),
      poller("failed", 60000, "completed", "failed"),
    ]) {
      expect(state(starting, other, failure, previousSuccess)).toBe("unknown");
      expect(state(previousSuccess, failure, other, starting)).toBe("unknown");
      expect(state(failure, { ...starting, detail: "radar cycles=3 ok=1" })).toBe("live");
      expect(
        state(failure, poller("recovered", 20000, "skipped", "radar cycles=4 ok=2"), starting),
      ).toBe("live");
    }
  });

  it("reports the radar poller state from its latest run", () => {
    const now = Date.parse("2026-12-08T02:00:00.000Z");
    const poller = (overrides: Partial<WorkflowRun>) =>
      makeRun({ runId: "poll", workflow: "guagua-feishu", ...overrides });
    const snap = (...runs: WorkflowRun[]): WorkflowRunsSnapshot => ({
      workflows: [],
      runs,
      questions: [],
    });

    expect(readFeishuRadarStatus(snap(poller({ status: "running" })), now).state).toBe("unknown");
    for (const detail of ["radar cycles=13 ok=0", "radar ok=0 cycles=1"]) {
      expect(
        readFeishuRadarStatus(
          snap(poller({ status: "skipped", detail, endedAt: new Date(now).toISOString() })),
          now,
        ).state,
      ).toBe("unknown");
    }
    expect(readFeishuRadarStatus(null, now).state).toBe("unknown");
    expect(
      readFeishuRadarStatus(
        snap(poller({ status: "running", startedAt: "2026-12-08T01:59:40.000Z" })),
        now,
      ).state,
    ).toBe("live");
    expect(
      readFeishuRadarStatus(
        snap(
          poller({
            status: "skipped",
            detail: "radar cycles=13 ok=13 realtimeHits=0",
            startedAt: "2026-12-08T01:58:40.000Z",
            updatedAt: "2026-12-08T01:59:30.000Z",
            endedAt: "2026-12-08T01:59:30.000Z",
          }),
        ),
        now,
      ).state,
    ).toBe("live");
    expect(
      readFeishuRadarStatus(
        snap(
          poller({
            runId: "old",
            status: "running",
            startedAt: "2026-12-08T01:00:00.000Z",
          }),
          poller({
            runId: "new",
            status: "skipped",
            detail: "off-hours sleep (BJ 21:05)",
            startedAt: "2026-12-08T01:59:50.000Z",
            endedAt: "2026-12-08T01:59:50.000Z",
          }),
        ),
        now,
      ).state,
    ).toBe("sleeping");
    expect(
      readFeishuRadarStatus(
        snap(
          poller({
            status: "skipped",
            detail: "paused by feishu_watch.json",
            startedAt: "2026-12-08T01:59:50.000Z",
            endedAt: "2026-12-08T01:59:50.000Z",
          }),
        ),
        now,
      ).state,
    ).toBe("paused");
    expect(
      readFeishuRadarStatus(
        snap(
          poller({
            status: "skipped",
            detail: "radar cycles=13",
            startedAt: "2026-12-08T01:40:00.000Z",
            endedAt: "2026-12-08T01:40:50.000Z",
          }),
        ),
        now,
      ).state,
    ).toBe("unknown");
    expect(
      readFeishuRadarStatus(
        snap(
          poller({
            runId: "init-fail",
            status: "skipped",
            detail: "lark_init_failed（基线初始化延后：timeout）",
            startedAt: "2026-12-08T01:58:00.000Z",
            endedAt: "2026-12-08T01:58:02.000Z",
          }),
          poller({
            runId: "next-running",
            status: "running",
            detail: null,
            startedAt: "2026-12-08T01:59:50.000Z",
            endedAt: null,
          }),
        ),
        now,
      ).state,
    ).toBe("unknown");
    expect(
      readFeishuRadarStatus(
        snap(
          poller({
            runId: "mem-blocked",
            status: "skipped",
            detail: "memory gate blocked: free 8% < 10%",
            startedAt: "2026-12-08T01:58:00.000Z",
            endedAt: "2026-12-08T01:58:01.000Z",
          }),
          poller({
            runId: "next-running",
            status: "running",
            detail: null,
            startedAt: "2026-12-08T01:59:50.000Z",
            endedAt: null,
          }),
        ),
        now,
      ).state,
    ).toBe("unknown");
  });
});

describe("manager inbox", () => {
  it("hides incomplete radar classifications and never labels a dismissal as sending", () => {
    const workflow = "guagua-feishu-topic";
    const model = adaptGuaguaRelayModel({
      snapshot: {
        workflows: [],
        questions: [],
        runs: ["review", "drafting", "asking"].map((stage) =>
          makeRun({
            runId: stage,
            workflow,
            version: 9,
            status: "running",
            tags: ["feishu:stage:" + stage],
          }),
        ),
      },
    });
    expect(model.working).toMatchObject([{ runId: "drafting" }]);
  });

  it("deduplicates pending questions and badges by exact topic even without preview tags", () => {
    const workflow = "guagua-feishu-topic";
    const messages = ["group:root", "group:root", "group:other", "dm:p2p", "dm:p2p"];
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: messages.map((_, i) => makeRun({ runId: String(i), workflow })),
      questions: messages
        .map((topic, i) =>
          makeQuestion({
            runId: String(i),
            name: "decide-0",
            request: {
              title: "Radar",
              choices: ["暂不回复"],
              data: {
                guaguaCardKind: "feishu",
                topicKey: "feishu:" + topic,
                messageVersion: i + 1,
                messageCount: i + 1,
                context: "context " + i,
                latestMessageMs: NOW_MS,
                quote: "message " + i,
              },
            },
          }),
        )
        .reverse(),
    };
    const model = adaptGuaguaRelayModel({ snapshot });
    expect(model.needs).toMatchObject([{ code: "F1" }, { code: "F2" }, { code: "F3" }]);
    expect(model.needs).toMatchObject([
      {
        runId: "1",
        messageCount: 2,
        context: "context 1",
        messageAt: new Date(NOW_MS).toISOString(),
      },
      { runId: "2" },
      { runId: "4", quote: "message 4" },
    ]);
    expect(summarizeGuaguaRelaySnapshot(snapshot).pendingFeishuCount).toBe(3);
  });

  it("hides a superseded question immediately but keeps other topics and the new preview", () => {
    const topic = "feishu:chat:root";
    const workflow = "guagua-feishu-topic";
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({ runId: "old", workflow }),
        makeRun({ runId: "other", workflow }),
        makeRun({
          runId: "new",
          workflow,
          status: "running",
          tags: [
            "feishu:stage:drafting",
            "feishu:topic:" + topic,
            "feishu:chatId:chat",
            "feishu:version:2",
            "feishu:cluster:group",
            "feishu:question:decide-1",
          ],
        }),
      ],
      questions: ["old", "other"].map((runId) =>
        makeQuestion({
          runId,
          name: "decide-0",
          request: {
            title: "reply",
            choices: ["edit_send"],
            data: {
              guaguaCardKind: "feishu",
              messageVersion: 1,
              chatId: "chat",
              topicKey: runId === "old" ? topic : "feishu:chat:other",
              clusterKey: "group",
            },
          },
        }),
      ),
    };
    const model = adaptGuaguaRelayModel({ snapshot });
    expect(summarizeGuaguaRelaySnapshot(snapshot).pendingFeishuCount).toBe(1);
    expect(model.needs).toMatchObject([
      { runId: "other", chatId: "chat", topicKey: "feishu:chat:other", clusterKey: "group" },
    ]);
    expect(model.working).toMatchObject([
      {
        runId: "new",
        feishuPreview: {
          messageVersion: 2,
          topicKey: topic,
          clusterKey: "group",
          questionName: "decide-1",
        },
      },
    ]);
  });

  it("shows only outstanding direct results without changing the decision count", () => {
    const child = {
      ...makeChildThread({ id: ThreadId.make("direct"), title: "Task" }),
      lineage: { parentThreadId: MAIN_THREAD_ID },
    };
    const full = adaptGuaguaRelayModel({
      snapshot: null,
      environmentId: ENV_ID,
      activeThreadId: MAIN_THREAD_ID,
      threads: [
        child,
        { ...child, id: ThreadId.make("archived"), archivedAt: "2026-12-08T11:50:00Z" },
        { ...child, id: ThreadId.make("settled"), settledAt: "2026-12-08T11:50:00Z" },
        {
          ...child,
          id: ThreadId.make("other"),
          lineage: { parentThreadId: ThreadId.make("elsewhere") },
        },
      ],
    });
    expect(full.counts.needs).toBe(0);
    expect(focusGuaguaRelayModelOnFeishu(full, true).model.working).toMatchObject([
      { threadId: child.id, completed: true },
    ]);
  });
});
