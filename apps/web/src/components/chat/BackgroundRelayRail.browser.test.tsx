import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { BackgroundRelayRail, type GuaguaAnswerInput } from "./BackgroundRelayRail";
import type { GuaguaRelayViewModel } from "./guaguaRelayAdapter";

const ENV_ID = EnvironmentId.make("env-rail-test");
const CHILD_THREAD_ID = ThreadId.make("thread-child-handoff");
const ORPHAN_THREAD_ID = ThreadId.make("thread-child-orphan");
const WORKING_THREAD_ID = ThreadId.make("thread-child-working");

function makeViewModel(): GuaguaRelayViewModel {
  return {
    needs: [
      {
        kind: "feishu",
        key: "run-f1:decide-0",
        code: "F1",
        runId: "run-f1",
        questionName: "decide-0",
        workflow: "guagua-feishu-topic",
        askedAt: "2026-12-08T01:05:00.000Z",
        title: "[飞书] Android 原生 · 黎星",
        body: "full body",
        choices: [
          { value: "发稳妥版", description: "发稳妥版", requireReason: false },
          { value: "发简短版", description: "发简短版", requireReason: false },
          { value: "edit_send", description: "改后再发", requireReason: true },
          { value: "暂不回复", description: "忽略", requireReason: false },
        ],
        links: [{ label: "打开飞书原文", url: "https://kaonai.feishu.cn/x" }],
        targetLabel: "飞书 · Android 原生",
        senderName: "黎星",
        quote: "1985 已经全绿，麻烦看下合入权限？",
        summary: "黎星询问 PR #1985 合入权限",
        steadyDraft: "我看过了，我先帮你点合入。",
        shortDraft: "收到，我先帮你合。",
        shadowMode: false,
        urgency: "P1",
        steadyChoiceValue: "发稳妥版",
        shortChoiceValue: "发简短版",
        editSendChoiceValue: "edit_send",
        dismissChoiceValue: "暂不回复",
      },
      {
        kind: "pr",
        key: "run-p1:merge-confirm-0",
        code: "P1",
        runId: "run-p1",
        questionName: "merge-confirm-0",
        workflow: "guagua-pr-watch",
        askedAt: "2026-12-08T01:06:00.000Z",
        title: "[PR] PR #1988 全绿可合",
        body: "pr body",
        choices: [
          { value: "Squash 合并", description: "squash", requireReason: false },
          { value: "暂不合并", description: "defer", requireReason: false },
        ],
        links: [
          { label: "打开 PR #1988", url: "https://github.com/FlowGPT/emochi-android/pull/1988" },
        ],
        repository: "FlowGPT/emochi-android",
        prNumber: 1988,
        prTitle: "fix(startup): forward-port",
        prUrl: "https://github.com/FlowGPT/emochi-android/pull/1988",
        headSha: "abcdef123456",
        statusSummary: "CI 16/16 全绿 · AM 已批 · 可安全合入",
        shadowMode: false,
      },
      {
        kind: "handoff",
        key: "run-w1:review-handoff",
        code: "W1",
        runId: "run-w1",
        questionName: "review-handoff",
        workflow: "guagua-handoff",
        askedAt: "2026-12-08T01:07:00.000Z",
        title: "[完工] 生图优化真机验通",
        body: "handoff body",
        choices: [
          { value: "已知晓", description: "确认", requireReason: false },
          { value: "打回重做", description: "打回", requireReason: true },
        ],
        links: [],
        threadId: CHILD_THREAD_ID,
        taskTitle: "生图优化真机验通",
        summary: "Pixel 6 双权益路径已验通，待确认是否推送。",
        changes: ["apps/image/Tier.kt"],
        needsDecision: "确认是否推送分支",
        prUrl: null,
        handoffStatus: "completed",
        ackChoiceValue: "已知晓",
        rejectChoiceValue: "打回重做",
      },
      {
        kind: "orphan-child",
        key: `orphan:${ORPHAN_THREAD_ID}`,
        threadId: ORPHAN_THREAD_ID,
        environmentId: ENV_ID,
        title: "无回执完工子线程",
        state: "completed",
        updatedAt: "2026-12-08T01:08:00.000Z",
        errorDetail: null,
      },
    ],
    working: [
      {
        kind: "child-thread",
        key: `thread-working:${WORKING_THREAD_ID}`,
        code: "R1",
        threadId: WORKING_THREAD_ID,
        environmentId: ENV_ID,
        title: "排查繁体文案回归",
        updatedAt: "2026-12-08T01:09:00.000Z",
      },
    ],
    briefs: [
      {
        kind: "brief",
        key: "run-b1:open-brief",
        code: "B1",
        runId: "run-b1",
        questionName: "open-brief",
        workflow: "guagua-brief-card",
        askedAt: "2026-12-08T01:40:00.000Z",
        title: "呱呱今日开盘 · 12-08",
        body: "full brief",
        choices: [{ value: "已知晓，进入收件箱处理", description: null, requireReason: false }],
        links: [],
        summaryLines: ["开放 PR：1 个", "内存余量：58%"],
        severity: null,
        component: null,
        detail: null,
        hint: null,
        ackChoiceValue: "已知晓，进入收件箱处理",
      },
    ],
    alerts: [
      {
        kind: "alert",
        key: "run-a1:ack-alert",
        code: "A1",
        runId: "run-a1",
        questionName: "ack-alert",
        workflow: "guagua-feishu-alert",
        askedAt: "2026-12-08T01:41:00.000Z",
        title: "飞书凭证预警",
        body: "alert body",
        choices: [{ value: "已知晓", description: null, requireReason: false }],
        links: [],
        summaryLines: [],
        severity: "warning",
        component: "feishu-token",
        detail: "剩余 18 小时",
        hint: "请重新登录续期",
        ackChoiceValue: "已知晓",
      },
    ],
    counts: {
      needs: 4,
      workflowNeeds: 3,
      working: 1,
      brief: 2,
      alerts: 1,
      total: 7,
    },
  };
}

describe("BackgroundRelayRail", () => {
  it("renders 3 tabs, switches Feishu draft to edit_send on edit, supports bring-to-chat, PR two-step merge, handoff rework, and collapsed alerts", async () => {
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async () => true,
    );
    const onBringToChat = vi.fn();
    const onOpenThread = vi.fn();

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={makeViewModel()}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={onBringToChat}
        onOpenThread={onOpenThread}
      />,
    );

    // Header badge reflects pending needs count.
    const countPill = screen.container.querySelector<HTMLElement>(
      "[data-background-relay-count-pill]",
    );
    expect(countPill?.textContent).toBe("4");
    expect(countPill?.dataset.hasAction).toBe("true");

    // Feishu card: editing draft switches primary button to "Send edited" -> edit_send + reason.
    const primaryBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-primary-action="F1"]',
    );
    expect(primaryBtn?.textContent).toBe("Send steady");

    const draftArea = screen.container.querySelector<HTMLTextAreaElement>(
      '[data-guagua-draft-input="F1"]',
    );
    await userEvent.clear(draftArea!);
    await userEvent.type(draftArea!, "我先帮你合，顺便找 Zekun 加权限");
    expect(primaryBtn?.textContent).toBe("Send edited");
    await userEvent.click(primaryBtn!);
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-f1",
      name: "decide-0",
      choice: "edit_send",
      reason: "我先帮你合，顺便找 Zekun 加权限",
    });

    // Bring to chat inserts card code + summary without answering workflow.
    const bringBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-bring-to-chat="F1"]',
    );
    await userEvent.click(bringBtn!);
    expect(onBringToChat).toHaveBeenCalledWith("F1", "黎星询问 PR #1985 合入权限");

    // PR card live merge requires 2-step arming before calling workflows.answer.
    const prCard = screen.container.querySelector<HTMLElement>('[data-guagua-card="P1"]')!;
    const mergeBtn = prCard.querySelector<HTMLButtonElement>("[data-guagua-action-armed]")!;
    expect(mergeBtn.dataset.guaguaActionArmed).toBe("false");
    await userEvent.click(mergeBtn);
    expect(mergeBtn.dataset.guaguaActionArmed).toBe("true");
    expect(onAnswerQuestion).toHaveBeenCalledTimes(1);
    await userEvent.click(mergeBtn);
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-p1",
      name: "merge-confirm-0",
      choice: "Squash 合并",
    });

    // Handoff card: open inline rework box and submit reason directly to workflows.answer.
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-reject-toggle="W1"]')!,
    );
    const rejectInput = screen.container.querySelector<HTMLInputElement>(
      '[data-guagua-reject-input="W1"]',
    )!;
    await userEvent.type(rejectInput, "补测暗黑模式");
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-reject-submit="W1"]')!,
    );
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-w1",
      name: "review-handoff",
      choice: "打回重做",
      reason: "补测暗黑模式",
    });

    // Orphan child-thread fallback row opens thread.
    const orphanRow = screen.container.querySelector<HTMLElement>(
      `[data-guagua-orphan-child="${ORPHAN_THREAD_ID}"]`,
    )!;
    await userEvent.click(orphanRow.querySelector("button")!);
    expect(onOpenThread).toHaveBeenCalledWith(ORPHAN_THREAD_ID, ENV_ID);

    // Working tab displays R1 running child thread.
    await userEvent.click(screen.getByRole("tab", { name: /^In progress/ }));
    expect(screen.container.querySelector('[data-guagua-working="R1"]')).not.toBeNull();

    // Summary tab displays B1 and collapses health alerts A1 by default until expanded.
    await userEvent.click(screen.getByRole("tab", { name: /^Summary/ }));
    expect(screen.container.querySelector('[data-guagua-summary="B1"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-guagua-summary="A1"]')).toBeNull();
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-alerts-toggle="true"]')!,
    );
    expect(screen.container.querySelector('[data-guagua-summary="A1"]')).not.toBeNull();
  });
});
