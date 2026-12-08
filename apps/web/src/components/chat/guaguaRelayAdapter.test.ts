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
  countGuaguaPendingDecisions,
  type GuaguaChildThreadCandidate,
} from "./guaguaRelayAdapter";

const ENV_ID = EnvironmentId.make("env-test-1");
const MAIN_THREAD_ID = ThreadId.make("thread-main");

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
  readonly status?: string;
  readonly activityRunStatus?: string | null;
  readonly lastError?: string | null;
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  readonly workflowStep?: boolean;
}): GuaguaChildThreadCandidate {
  return {
    id: overrides.id,
    environmentId: ENV_ID,
    title: overrides.title,
    delegatedFrom: null,
    workflowRun: null,
    lineage: overrides.workflowStep ? { workflowStep: true } : {},
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: overrides.hasPendingUserInput ?? false,
    archivedAt: null,
    settledOverride: null,
    updatedAt: "2026-12-08T01:20:00.000Z",
    source: {
      createdBy: "agent",
      creationSource: "mcp",
      status: overrides.status ?? "completed",
      activityRunStatus: overrides.activityRunStatus ?? null,
      lastError: overrides.lastError ?? null,
    },
  };
}

describe("guaguaRelayAdapter", () => {
  it("maps structured workflow questions into 3 tabs with deterministic F1/P1/W1/R1/B1/L1/A1 codes", () => {
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({ runId: "run-f1", workflow: "guagua-feishu-topic", version: 4 }),
        makeRun({ runId: "run-p1", workflow: "guagua-pr-watch", version: 3 }),
        makeRun({
          runId: "run-w1",
          workflow: "guagua-handoff",
          version: 1,
          tags: ["bot:guagua", "source:handoff", "thread:thread-child-1"],
        }),
        makeRun({
          runId: "run-ci-1",
          workflow: "guagua-pr-watch",
          version: 3,
          title: "PR #1990 · 等待 CI",
          status: "waiting",
          detail: "sleep recheck-wait-0",
        }),
        makeRun({ runId: "run-brief-1", workflow: "guagua-brief-card", version: 2 }),
        makeRun({ runId: "run-linear-1", workflow: "guagua-linear-triage", version: 1 }),
        makeRun({ runId: "run-alert-1", workflow: "guagua-feishu-alert", version: 1 }),
      ],
      questions: [
        makeQuestion({
          runId: "run-f1",
          name: "decide-0",
          kind: "danger",
          askedAt: "2026-12-08T01:01:00.000Z",
          request: {
            title: "[飞书] Android 原生 · 黎星",
            choices: ["发稳妥版", "发简短版", "edit_send", "暂不回复"],
            choiceDetails: [{ value: "edit_send", requireReason: true, description: "改后再发" }],
            data: {
              guaguaCardKind: "feishu",
              targetLabel: "飞书 · Android 原生",
              senderName: "黎星",
              quote: "1985 麻烦看下权限",
              summary: "黎星询问 PR #1985 合并权限",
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
              repository: "FlowGPT/emochi-android",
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
            title: "Linear · APP-18112",
            choices: ["已知晓"],
            data: {
              guaguaCardKind: "linear",
              summaryLines: ["APP-18112（High · Todo）：启动缓存"],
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

    const model = adaptGuaguaRelayModel({ snapshot, activeThreadId: MAIN_THREAD_ID });

    expect(model.counts).toEqual({
      needs: 3,
      workflowNeeds: 3,
      working: 1,
      brief: 3,
      alerts: 1,
      total: 7,
    });
    expect(countGuaguaPendingDecisions(snapshot)).toBe(3);

    expect(model.needs.map((item) => ("code" in item ? item.code : item.kind))).toEqual([
      "F1",
      "P1",
      "W1",
    ]);
    const feishu = model.needs[0]!;
    expect(feishu.kind).toBe("feishu");
    if (feishu.kind === "feishu") {
      expect(feishu.steadyChoiceValue).toBe("发稳妥版");
      expect(feishu.shortChoiceValue).toBe("发简短版");
      expect(feishu.editSendChoiceValue).toBe("edit_send");
      expect(feishu.dismissChoiceValue).toBe("暂不回复");
      expect(feishu.steadyDraft).toBe("我看过了，我先帮你点合入。");
    }

    expect(model.working[0]?.code).toBe("R1");
    expect(model.briefs.map((item) => item.code)).toEqual(["B1", "L1"]);
    expect(model.alerts.map((item) => item.code)).toEqual(["A1"]);
  });

  it("appends pure-frontend fallback rows for agent-created child threads lacking handoff receipts", () => {
    const childCovered = ThreadId.make("thread-child-covered");
    const childOrphanDone = ThreadId.make("thread-child-done");
    const childOrphanStuck = ThreadId.make("thread-child-stuck");
    const childWorking = ThreadId.make("thread-child-running");
    const workflowSandbox = ThreadId.make("thread-workflow-step");

    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        makeRun({
          runId: "run-handoff-covered",
          workflow: "guagua-handoff",
          tags: ["bot:guagua", "source:handoff", `thread:${childCovered}`],
          status: "completed",
        }),
      ],
      questions: [],
    };

    const model = adaptGuaguaRelayModel({
      snapshot,
      activeThreadId: MAIN_THREAD_ID,
      threads: [
        makeChildThread({ id: MAIN_THREAD_ID, title: "呱呱", status: "completed" }),
        makeChildThread({ id: childCovered, title: "已交回执子线程", status: "completed" }),
        makeChildThread({ id: childOrphanDone, title: "未交回执完工线程", status: "completed" }),
        makeChildThread({
          id: childOrphanStuck,
          title: "卡住子线程",
          status: "failed",
          lastError: "rate limited",
        }),
        makeChildThread({
          id: childWorking,
          title: "排查繁体文案回归",
          status: "running",
          activityRunStatus: "running",
        }),
        makeChildThread({
          id: workflowSandbox,
          title: "内部起草沙箱",
          status: "completed",
          workflowStep: true,
        }),
      ],
    });

    expect(model.needs).toHaveLength(2);
    expect(model.needs[0]).toMatchObject({
      kind: "orphan-child",
      threadId: childOrphanDone,
      state: "completed",
    });
    expect(model.needs[1]).toMatchObject({
      kind: "orphan-child",
      threadId: childOrphanStuck,
      state: "stuck",
      errorDetail: "rate limited",
    });
    expect(model.working).toHaveLength(1);
    expect(model.working[0]).toMatchObject({
      kind: "child-thread",
      threadId: childWorking,
      code: "R1",
    });
    expect(model.counts.workflowNeeds).toBe(0);
    expect(model.counts.needs).toBe(2);
  });
});
