import "~/index.css";
import { GuaguaActivity } from "./GuaguaActivity";
import { EnvironmentId, ThreadId, type WorkflowRunsSnapshot } from "@t3tools/contracts";
import { cdp, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import { guaguaDraftQuestionPrefix, useGuaguaRailStore } from "../../backgroundRelayStore";
import {
  BackgroundRelayRail,
  formatGuaguaExecutionReceiptMessage,
  type GuaguaAnswerInput,
  type GuaguaBringToChatInput,
} from "./BackgroundRelayRail";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { dismissQuotedGuaguaCardAfterSend } from "./guaguaCardQuote";
import { guaguaCardQuoteBannerItem } from "./GuaguaCardQuotePreview";
import { m } from "../../i18n/messages";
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
        title: "[飞书] Android 原生 · 林舟",
        body: "full body for F1",
        choices: [
          { value: "发稳妥版", description: "发稳妥版", requireReason: false },
          { value: "发简短版", description: "发简短版", requireReason: false },
          { value: "edit_send", description: "改后再发", requireReason: true },
          { value: "暂不回复", description: "忽略", requireReason: false },
        ],
        links: [{ label: "打开飞书原文", url: "https://example.feishu.cn/x" }],
        targetLabel: "飞书 · Android 原生",
        senderName: "林舟",
        quote: "1985 已经全绿，麻烦看下合入权限？",
        summary: "林舟询问 PR #1985 合入权限",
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
        links: [{ label: "打开 PR #1988", url: "https://github.com/acme/demo-app/pull/1988" }],
        repository: "acme/demo-app",
        prNumber: 1988,
        prTitle: "fix(startup): forward-port",
        prUrl: "https://github.com/acme/demo-app/pull/1988",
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
        title: "编译失败卡住子线程",
        state: "stuck",
        updatedAt: "2026-12-08T01:08:00.000Z",
        errorDetail: "Gradle exit code 1",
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
        title: "今日开盘 · 12-08",
        dateLabel: "12-08",
        briefMetrics: [],
        briefAlerts: [],
        body: "full brief",
        choices: [{ value: "已知晓，进入收件箱处理", description: null, requireReason: false }],
        links: [],
        summaryLines: ["1 个开放 PR 待盯 · 内存余量 58%"],
        shadowMode: false,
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
        dateLabel: null,
        briefMetrics: [],
        briefAlerts: [],
        body: "alert body",
        choices: [{ value: "已知晓", description: null, requireReason: false }],
        links: [],
        summaryLines: [],
        shadowMode: false,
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
      orphanNeeds: 1,
      working: 1,
      brief: 2,
      alerts: 1,
      unlistedOpenQuestions: 2,
      total: 7,
    },
  };
}

function resetGuaguaStore(): Disposable {
  useGuaguaRailStore.setState({
    draftsByKey: {},
    dismissedOrphansByKey: {},
    pendingByEnv: {},
    recentReceiptsByEnv: {},
    activeBannerByEnv: {},
    quotedCardByThreadKey: {},
    cardExitCommand: null,
  });
  return {
    [Symbol.dispose]() {
      useGuaguaRailStore.setState({
        draftsByKey: {},
        dismissedOrphansByKey: {},
        pendingByEnv: {},
        recentReceiptsByEnv: {},
        activeBannerByEnv: {},
        quotedCardByThreadKey: {},
        cardExitCommand: null,
      });
    },
  };
}

describe("BackgroundRelayRail", () => {
  it("keeps a PR-only decision in the manager inbox without task pills", async () => {
    using _reset = resetGuaguaStore();
    const base = makeViewModel();
    const model = { ...base, needs: base.needs.filter((item) => item.kind === "pr"), working: [] };
    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        mode="inline"
        focus="inbox"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={vi.fn(async () => true)}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );
    expect(
      screen.container.querySelector("[data-background-relay-count-pill]")?.previousElementSibling
        ?.textContent,
    ).toMatch(/Needs decision|待拍板/u);
    expect(screen.container.querySelector('[data-guagua-kind="pr"]')).not.toBeNull();
  });

  it("aligns header badge with workflowNeeds, persists drafts across tone switches & collapse, guards 800-char limit, separates live merge vs defer, supports multi-line handoff rework and orphan dismiss", async () => {
    using _reset = resetGuaguaStore();
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async () => true,
    );
    const onBringToChat = vi.fn<(input: GuaguaBringToChatInput) => void>();
    const onOpenThread = vi.fn();
    const model = makeViewModel();

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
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

    // Header badge matches unified actionable needs count (4: 3 workflow cards + 1 stuck thread).
    const countPill = screen.container.querySelector<HTMLElement>(
      "[data-background-relay-count-pill]",
    );
    expect(countPill?.textContent).toBe("4");
    expect(countPill?.dataset.hasAction).toBe("true");

    // Unlisted open questions notice renders when snapshot has older open questions outside window.
    expect(screen.container.querySelector("[data-guagua-unlisted-notice]")).not.toBeNull();

    // Feishu card: primary button stays concise ("Send") across tabs and edits; draft persists.
    const primaryBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-primary-action="F1"]',
    )!;
    expect(primaryBtn.textContent).toBe("Send");

    const draftArea = screen.container.querySelector<HTMLTextAreaElement>(
      '[data-guagua-draft-input="F1"]',
    )!;
    await userEvent.clear(draftArea);
    await userEvent.type(draftArea, "我先帮你合，顺便找 Sam 加权限");
    expect(primaryBtn.textContent).toBe("Send");
    expect(screen.container.querySelector('[data-guagua-final-preview="F1"]')).not.toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Short" }));
    expect(primaryBtn.textContent).toBe("Send");
    expect(
      screen.container.querySelector<HTMLTextAreaElement>('[data-guagua-draft-input="F1"]')?.value,
    ).toBe("收到，我先帮你合。");
    await userEvent.click(screen.getByRole("button", { name: "Steady" }));
    expect(
      screen.container.querySelector<HTMLTextAreaElement>('[data-guagua-draft-input="F1"]')?.value,
    ).toBe("我先帮你合，顺便找 Sam 加权限");

    // Collapse & re-expand preserves persisted draft.
    await screen.rerender(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        mode="inline"
        collapsed
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={onBringToChat}
        onOpenThread={onOpenThread}
      />,
    );
    await screen.rerender(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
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
    expect(
      screen.container.querySelector<HTMLTextAreaElement>('[data-guagua-draft-input="F1"]')?.value,
    ).toBe("我先帮你合，顺便找 Sam 加权限");

    // Over 800-char limit disables primary submit.
    await act(() => {
      useGuaguaRailStore.getState().setDraft(`${ENV_ID}:run-f1:decide-0:steady`, "x".repeat(805));
    });
    expect(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-primary-action="F1"]')
        ?.disabled,
    ).toBe(true);
    expect(
      screen.container.querySelector<HTMLElement>('[data-guagua-draft-count="F1"]')?.textContent,
    ).toBe("805/800");

    // Non-whitelisted URL disables primary submit and shows inline validation error.
    await act(() => {
      useGuaguaRailStore
        .getState()
        .setDraft(`${ENV_ID}:run-f1:decide-0:steady`, "看下 https://evil.example.com/phish");
    });
    expect(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-primary-action="F1"]')
        ?.disabled,
    ).toBe(true);
    expect(screen.container.querySelector('[data-guagua-draft-error="F1"]')).not.toBeNull();

    // Bring to chat passes rich structured card context without requiring prompt text injection.
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-bring-to-chat="F1"]')!,
    );
    expect(onBringToChat).toHaveBeenCalledWith({
      code: "F1",
      cardKind: "feishu",
      title: "林舟询问 PR #1985 合入权限",
      runId: "run-f1",
      questionName: "decide-0",
      targetLabel: "飞书 · Android 原生",
      summary: "林舟询问 PR #1985 合入权限",
      quote: "1985 已经全绿，麻烦看下合入权限？",
      body: "full body for F1",
      choices: ["发稳妥版", "发简短版", "edit_send", "暂不回复"],
      shadowMode: false,
      dismissChoiceValue: "暂不回复",
    });

    // Restore valid edited draft and submit.
    await act(() => {
      useGuaguaRailStore
        .getState()
        .setDraft(`${ENV_ID}:run-f1:decide-0:steady`, "我先帮你合，顺便找 Sam 加权限");
    });
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-primary-action="F1"]')!,
    );
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-f1",
      name: "decide-0",
      choice: "edit_send",
      reason: "我先帮你合，顺便找 Sam 加权限",
    });
    // Submitting F1 immediately enters stage-1 fade without blocking P1 below it.
    expect(
      screen.container.querySelector<HTMLElement>('[data-guagua-card="F1"]')?.dataset.guaguaLeaving,
    ).toBe("true");
    expect(
      screen.container
        .querySelector<HTMLElement>('[data-guagua-card="F1"]')
        ?.closest<HTMLElement>("[data-guagua-exit-wrapper]")?.dataset.guaguaExitPhase,
    ).toBe("fading");

    // PR card: "暂不合并" submits in 1 click without arming, while "Squash 合并" requires 2-step arming.
    const prCard = screen.container.querySelector<HTMLElement>('[data-guagua-card="P1"]')!;
    const deferBtn = Array.from(prCard.querySelectorAll("button")).find(
      (btn) => btn.textContent === "暂不合并",
    )!;
    expect(deferBtn.hasAttribute("data-guagua-action-armed")).toBe(false);
    await userEvent.click(deferBtn);
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-p1",
      name: "merge-confirm-0",
      choice: "暂不合并",
    });

    {
      await using prMergeScreen = await render(
        <BackgroundRelayRail
          environmentId={ENV_ID}
          model={model}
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
      const mergeBtn = prMergeScreen.container.querySelector<HTMLButtonElement>(
        '[data-guagua-card="P1"] [data-guagua-action-armed]',
      )!;
      expect(mergeBtn.dataset.guaguaActionArmed).toBe("false");
      await userEvent.click(mergeBtn);
      expect(mergeBtn.dataset.guaguaActionArmed).toBe("true");
      expect(onAnswerQuestion).toHaveBeenCalledTimes(2);
      await userEvent.click(mergeBtn);
      expect(onAnswerQuestion).toHaveBeenCalledWith({
        runId: "run-p1",
        name: "merge-confirm-0",
        choice: "Squash 合并",
      });
    }

    // Handoff card: multi-line textarea opens and submits reason directly to workflows.answer.
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-reject-toggle="W1"]')!,
    );
    const rejectTextarea = screen.container.querySelector<HTMLTextAreaElement>(
      '[data-guagua-reject-input="W1"]',
    )!;
    expect(rejectTextarea.tagName).toBe("TEXTAREA");
    // Earlier cards finish their exit animation while typing, shifting the textarea's DOM path.
    await userEvent.type(screen.getByRole("textbox", { name: "Rework reason" }), "补测暗黑模式");
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-reject-submit="W1"]')!,
    );
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-w1",
      name: "review-handoff",
      choice: "打回重做",
      reason: "补测暗黑模式",
    });

    // Orphan child-thread fallback row supports both open & Ignore (dismiss persisted).
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>(
        `[data-guagua-orphan-open="${ORPHAN_THREAD_ID}"]`,
      )!,
    );
    expect(onOpenThread).toHaveBeenCalledWith(ORPHAN_THREAD_ID, ENV_ID);
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>(
        `[data-guagua-orphan-dismiss="${ORPHAN_THREAD_ID}"]`,
      )!,
    );
    expect(
      useGuaguaRailStore.getState().dismissedOrphansByKey[`${ENV_ID}:${ORPHAN_THREAD_ID}`],
    ).toBe("2026-12-08T01:08:00.000Z");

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

  it("guards legacy live Feishu cards without structured draft behind Review in Workflows and supports requireReason on generic cards", async () => {
    using _reset = resetGuaguaStore();
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async () => true,
    );
    const model: GuaguaRelayViewModel = {
      needs: [
        {
          kind: "feishu",
          key: "run-f-legacy:decide-0",
          code: "F1",
          runId: "run-f-legacy",
          questionName: "decide-0",
          workflow: "guagua-feishu-topic",
          askedAt: "2026-12-08T02:00:00.000Z",
          title: "[飞书] 旧版卡片",
          body: "Legacy v3 markdown body without structured draft fields",
          choices: [
            { value: "发稳妥版", description: "发稳妥版", requireReason: false },
            { value: "暂不回复", description: "忽略", requireReason: false },
          ],
          links: [],
          targetLabel: "飞书 · 项目群",
          senderName: "测试",
          quote: "",
          summary: "旧版卡片缺少草稿正文",
          steadyDraft: "",
          shortDraft: "",
          shadowMode: false,
          urgency: "P1",
          steadyChoiceValue: "发稳妥版",
          shortChoiceValue: null,
          editSendChoiceValue: null,
          dismissChoiceValue: "暂不回复",
        },
        {
          kind: "shadow_exit",
          key: "run-s1:confirm-exit",
          code: "S1",
          runId: "run-s1",
          questionName: "confirm-exit",
          workflow: "guagua-shadow-exit",
          askedAt: "2026-12-08T02:01:00.000Z",
          title: "切出影子模式审批",
          body: "请填写审批原因",
          choices: [
            { value: "确认切出", description: "切出", requireReason: true },
            { value: "保持影子", description: "保持", requireReason: false },
          ],
          links: [],
        },
      ],
      working: [],
      briefs: [],
      alerts: [],
      counts: {
        needs: 2,
        workflowNeeds: 2,
        orphanNeeds: 0,
        working: 0,
        brief: 0,
        alerts: 0,
        unlistedOpenQuestions: 0,
        total: 2,
      },
    };

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    // Legacy live Feishu card without draft text hides blind send button and links to native Workflows.
    expect(screen.container.querySelector('[data-guagua-primary-action="F1"]')).toBeNull();
    const nativeDetailLink = screen.container.querySelector<HTMLAnchorElement>(
      '[data-guagua-native-detail="F1"]',
    );
    expect(nativeDetailLink).not.toBeNull();
    // Legacy body is expanded by default and toggles cleanly even when card.links is empty.
    expect(screen.container.querySelector('[data-guagua-full-body="F1"]')?.textContent).toContain(
      "Legacy v3 markdown body",
    );
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-toggle-body="F1"]')!,
    );
    expect(screen.container.querySelector('[data-guagua-full-body="F1"]')).toBeNull();
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-toggle-body="F1"]')!,
    );
    expect(screen.container.querySelector('[data-guagua-full-body="F1"]')?.textContent).toContain(
      "Legacy v3 markdown body",
    );

    // Generic card with requireReason opens inline textarea and submits choice + reason.
    const genericCard = screen.container.querySelector<HTMLElement>('[data-guagua-card="S1"]')!;
    const confirmBtn = Array.from(genericCard.querySelectorAll("button")).find(
      (btn) => btn.textContent === "确认切出",
    )!;
    await userEvent.click(confirmBtn);
    expect(onAnswerQuestion).not.toHaveBeenCalled();

    const reasonBox = screen.container.querySelector<HTMLElement>(
      '[data-guagua-generic-reason-box="S1"]',
    )!;
    const reasonTextarea = reasonBox.querySelector<HTMLTextAreaElement>("textarea")!;
    await userEvent.type(reasonTextarea, "48h 观察通过");
    const submitReasonBtn = Array.from(reasonBox.querySelectorAll("button")).find(
      (btn) => btn.textContent === "确认切出",
    )!;
    await userEvent.click(submitReasonBtn);
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-s1",
      name: "confirm-exit",
      choice: "确认切出",
      reason: "48h 观察通过",
    });
  });

  it("auto-selects non-empty In progress tab when Needs is 0, closes execution feedback loop on snapshot update, and logs recent actions", async () => {
    using _reset = resetGuaguaStore();
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async () => true,
    );

    // 1. Needs = 0, Working = 1 -> defaults directly to "In progress" tab (never stares at empty Needs).
    const workingOnlyModel: GuaguaRelayViewModel = {
      needs: [],
      working: [
        {
          kind: "workflow-run",
          key: "run:run-pr-1988",
          code: "R1",
          runId: "run-pr-1988",
          workflow: "guagua-pr-watch",
          workflowKind: "pr_watch",
          title: "PR #1988 · CI 单测失败",
          subtitle: "单测未通过，正在盯复检 · DEMO-101",
          detail: "sleep recheck-wait-2",
          stepKind: "recheck_wait",
          statusTone: "warning",
          shadowMode: true,
          status: "waiting",
          updatedAt: "2026-12-08T02:00:00.000Z",
          subjectUrl: "https://github.com/acme/demo-app/pull/1988",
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
          title: "今日开盘 · 12-08",
          dateLabel: "12-08",
          briefMetrics: [],
          briefAlerts: [],
          body: "brief body",
          choices: [{ value: "已知晓，进入收件箱处理", description: null, requireReason: false }],
          links: [],
          summaryLines: ["1 个开放 PR 待盯 · 内存余量 64%"],
          shadowMode: true,
          severity: null,
          component: null,
          detail: null,
          hint: null,
          ackChoiceValue: "已知晓，进入收件箱处理",
        },
      ],
      alerts: [],
      counts: {
        needs: 0,
        workflowNeeds: 0,
        orphanNeeds: 0,
        working: 1,
        brief: 1,
        alerts: 0,
        unlistedOpenQuestions: 0,
        total: 2,
      },
    };

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={workingOnlyModel}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    const workingCard = screen.container.querySelector<HTMLElement>('[data-guagua-working="R1"]');
    expect(workingCard).not.toBeNull();
    expect(workingCard?.textContent).toContain("PR #1988 · CI 单测失败");
    expect(workingCard?.textContent).toContain("Watching CI & reviews…");
    expect(workingCard?.textContent).not.toContain("guagua-pr-watch");
    expect(workingCard?.textContent).not.toContain("sleep recheck-wait");

    // 2. Switching to Summary and clicking "Mark read & hide" immediately shows dismissed feedback and populates Recent actions.
    await userEvent.click(screen.getByRole("tab", { name: /^Summary/ }));
    const ackBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-summary-ack="B1"]',
    )!;
    expect(ackBtn.textContent).toBe("Mark read & hide");
    await userEvent.click(ackBtn);

    const banner = screen.container.querySelector<HTMLElement>("[data-guagua-execution-banner]");
    expect(banner?.dataset.guaguaExecutionBanner).toBe("done");
    expect(banner?.textContent).toContain("Dismissed: 今日开盘 · 12-08");

    expect(screen.container.querySelector('[data-guagua-recent-executions="true"]')).not.toBeNull();
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-recent-toggle="true"]')!,
    );
    expect(
      screen.container.querySelector('[data-guagua-recent-item="done"]')?.textContent,
    ).toContain("Dismissed: 今日开盘 · 12-08");

    // 3. When a new Needs item arrives while user manually picked Summary, Needs tab highlights cleanly.
    await screen.rerender(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={{
          ...workingOnlyModel,
          needs: makeViewModel().needs.slice(0, 1),
          counts: { ...workingOnlyModel.counts, needs: 1, workflowNeeds: 1, total: 3 },
        }}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );
    expect(
      screen.container.querySelector<HTMLElement>('[data-guagua-tab="needs"]')?.dataset
        .guaguaTabHighlight,
    ).toBe("true");
  });

  it("tracks a Feishu trial decision from pending banner to final receipt when workflowsLive settles and supports Ignore all for stuck threads", async () => {
    using _reset = resetGuaguaStore();
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async () => true,
    );
    const openSnapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        {
          runId: "run-f-trial",
          workflow: "guagua-feishu-topic",
          version: 5,
          title: "私聊 · 林舟",
          status: "waiting",
          detail: null,
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          tags: ["bot:guagua"],
          startedAt: "2026-12-08T02:00:00.000Z",
          updatedAt: "2026-12-08T02:01:00.000Z",
          endedAt: null,
        },
      ],
      questions: [
        {
          runId: "run-f-trial",
          name: "decide-0",
          kind: "danger",
          askedAt: "2026-12-08T02:01:00.000Z",
          thread: null,
          request: {
            title: "私聊 · 林舟",
            choices: ["采用稳妥版（影子仅记录）", "暂不回复"],
            data: {
              guaguaCardKind: "feishu",
              summary: "林舟确认发布时间",
              steadyDraft: "好的，今天下午发。",
              shadowMode: true,
            },
          },
        },
      ],
    };

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        snapshot={openSnapshot}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    const trialPrimaryBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-primary-action="F1"]',
    )!;
    // Trial badge and "(trial)" button suffix are retired globally.
    expect(trialPrimaryBtn.textContent).toBe("Send");
    expect(screen.container.textContent).not.toContain("Trial");
    await userEvent.click(trialPrimaryBtn);
    expect(
      screen.container.querySelector<HTMLElement>("[data-guagua-execution-banner]")?.dataset
        .guaguaExecutionBanner,
    ).toBe("pending");

    // Snapshot refresh reports the workflow run completed -> banner turns into explicit trial receipt.
    const completedSnapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        {
          ...openSnapshot.runs[0]!,
          status: "completed",
          updatedAt: "2026-12-08T02:01:04.000Z",
          endedAt: "2026-12-08T02:01:04.000Z",
        },
      ],
      questions: [],
    };
    await screen.rerender(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        snapshot={completedSnapshot}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    const resolvedBanner = screen.container.querySelector<HTMLElement>(
      "[data-guagua-execution-banner]",
    );
    expect(resolvedBanner?.dataset.guaguaExecutionBanner).toBe("shadow");
    expect(resolvedBanner?.textContent).toContain(
      "Trial run complete (not sent to Feishu): 林舟确认发布时间",
    );

    // Batch "Ignore all" clears multiple stuck child threads in one click.
    const stuckA = ThreadId.make("thread-stuck-a");
    const stuckB = ThreadId.make("thread-stuck-b");
    await screen.rerender(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={{
          needs: [
            {
              kind: "orphan-child",
              key: `orphan:${stuckA}`,
              threadId: stuckA,
              environmentId: ENV_ID,
              title: "构建失败任务 A",
              state: "stuck",
              updatedAt: "2026-12-08T02:02:00.000Z",
              errorDetail: "exit 1",
            },
            {
              kind: "orphan-child",
              key: `orphan:${stuckB}`,
              threadId: stuckB,
              environmentId: ENV_ID,
              title: "构建失败任务 B",
              state: "stuck",
              updatedAt: "2026-12-08T02:03:00.000Z",
              errorDetail: "timeout",
            },
          ],
          working: [],
          briefs: [],
          alerts: [],
          counts: {
            needs: 2,
            workflowNeeds: 0,
            orphanNeeds: 2,
            working: 0,
            brief: 0,
            alerts: 0,
            unlistedOpenQuestions: 0,
            total: 2,
          },
        }}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>(
        '[data-guagua-dismiss-all-orphans="true"]',
      )!,
    );
    expect(useGuaguaRailStore.getState().dismissedOrphansByKey[`${ENV_ID}:${stuckA}`]).toBe(
      "2026-12-08T02:02:00.000Z",
    );
    expect(useGuaguaRailStore.getState().dismissedOrphansByKey[`${ENV_ID}:${stuckB}`]).toBe(
      "2026-12-08T02:03:00.000Z",
    );
  });

  it("runs a two-stage fade then height-collapse exit without blocking clicks on sibling cards", async () => {
    using _reset = resetGuaguaStore();
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async () => true,
    );
    const model = makeViewModel();

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    const f1Dismiss = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-dismiss="F1"]',
    )!;
    await userEvent.click(f1Dismiss);

    const f1Wrapper = screen.container
      .querySelector<HTMLElement>('[data-guagua-card="F1"]')
      ?.closest<HTMLElement>("[data-guagua-exit-wrapper]");
    expect(f1Wrapper?.dataset.guaguaExitPhase).toBe("fading");

    // Clicking a sibling card immediately while F1 is fading is never blocked.
    const prCard = screen.container.querySelector<HTMLElement>('[data-guagua-card="P1"]')!;
    const deferBtn = Array.from(prCard.querySelectorAll("button")).find(
      (btn) => btn.textContent === "暂不合并",
    )!;
    await userEvent.click(deferBtn);
    expect(onAnswerQuestion).toHaveBeenCalledTimes(2);

    // After stage 1 (180ms), F1 transitions to stage 2 (collapsing) and unmounts after stage 2 (220ms).
    await vi.waitFor(
      () => {
        const wrapper = screen.container
          .querySelector<HTMLElement>('[data-guagua-card="F1"]')
          ?.closest<HTMLElement>("[data-guagua-exit-wrapper]");
        expect(wrapper?.dataset.guaguaExitPhase).toBe("collapsing");
      },
      { timeout: 600 },
    );
    await vi.waitFor(
      () => {
        expect(screen.container.querySelector('[data-guagua-card="F1"]')).toBeNull();
      },
      { timeout: 800 },
    );

    // Dismissing the execution receipt banner transitions it into a collapsing state before unmount.
    const dismissBannerBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss status"]',
    )!;
    await userEvent.click(dismissBannerBtn);
    expect(screen.container.querySelector("[data-guagua-execution-banner]")).toBeNull();
    await vi.waitFor(
      () => {
        expect(screen.container.querySelector("[data-guagua-execution-banner-state]")).toBeNull();
      },
      { timeout: 600 },
    );
  });

  it("renders the composer quote banner with info preview popover and one-click dismiss", async () => {
    const onDismiss = vi.fn();
    const card: GuaguaBringToChatInput = {
      code: "F1",
      cardKind: "feishu",
      title: "@Alex 发来新消息：请确认 PR 合入",
      runId: "run-f1",
      questionName: "decide-0",
      targetLabel: "飞书 · Android 群",
      quote: "@Taylor 能帮忙看下吗？",
      body: "完整上下文：CI 已全绿，等待合入。",
      choices: ["发稳妥版", "暂不回复"],
    };

    await using screen = await render(
      <ComposerBannerStack items={[guaguaCardQuoteBannerItem(card, onDismiss, m)]} />,
    );

    const banner = screen.container.querySelector<HTMLElement>(
      '[data-composer-banner-id="guagua-card-quote"]',
    );
    expect(banner?.textContent).toContain("Quoted card F1");
    expect(banner?.textContent).toContain("@Alex 发来新消息：请确认 PR 合入");

    const infoTrigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-composer-banner-details-trigger="guagua-card-quote"]',
    )!;
    await userEvent.click(infoTrigger);
    await vi.waitFor(() => {
      const preview = document.querySelector<HTMLElement>('[data-guagua-quote-preview="F1"]');
      expect(preview).not.toBeNull();
      expect(preview?.textContent).toContain("完整上下文：CI 已全绿，等待合入。");
      expect(preview?.textContent).toContain("run-f1:decide-0");
    });

    const dismissBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove quoted card"]',
    )!;
    await userEvent.click(dismissBtn);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("auto-dismisses a quoted card with two-stage exit when front-desk send succeeds and rolls back on answer failure", async () => {
    using _reset = resetGuaguaStore();
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async (input) => input.runId === "run-f1",
    );
    const onBringToChat = vi.fn<(input: GuaguaBringToChatInput) => void>();
    const model = makeViewModel();

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={onBringToChat}
        onOpenThread={vi.fn()}
      />,
    );

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-bring-to-chat="F1"]')!,
    );
    const quotedF1 = onBringToChat.mock.calls[0]?.[0];
    expect(quotedF1?.dismissChoiceValue).toBe("暂不回复");

    // Simulate front-desk message send succeeding with quoted F1 -> triggers exit + workflow dismiss.
    const store = useGuaguaRailStore.getState();
    const outcome = await dismissQuotedGuaguaCardAfterSend({
      environmentId: ENV_ID,
      card: quotedF1!,
      answerQuestion: onAnswerQuestion,
      requestCardExit: store.requestCardExit,
      cancelCardExit: store.cancelCardExit,
      clearDraftsForQuestion: store.clearDraftsForQuestion,
      completeSubmissions: store.completeSubmissions,
      formatReceiptSummary: (kind, title) => formatGuaguaExecutionReceiptMessage(m, kind, title),
      draftQuestionPrefix: guaguaDraftQuestionPrefix({
        environmentId: ENV_ID,
        runId: quotedF1!.runId,
        questionName: quotedF1!.questionName,
      }),
    });
    expect(outcome).toBe("dismissed");
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-f1",
      name: "decide-0",
      choice: "暂不回复",
    });

    await vi.waitFor(
      () => {
        expect(screen.container.querySelector('[data-guagua-card="F1"]')).toBeNull();
      },
      { timeout: 800 },
    );
    expect(
      screen.container.querySelector<HTMLElement>("[data-guagua-execution-banner]")?.textContent,
    ).toContain("Dismissed without sending to Feishu");

    // Bring P1 to chat, where onAnswerQuestion fails -> rollback keeps P1 visible and idle.
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-bring-to-chat="P1"]')!,
    );
    const quotedP1 = onBringToChat.mock.calls[1]?.[0];
    expect(quotedP1?.dismissChoiceValue).toBe("暂不合并");
    const failedOutcome = await dismissQuotedGuaguaCardAfterSend({
      environmentId: ENV_ID,
      card: quotedP1!,
      answerQuestion: onAnswerQuestion,
      requestCardExit: store.requestCardExit,
      cancelCardExit: store.cancelCardExit,
      clearDraftsForQuestion: store.clearDraftsForQuestion,
      completeSubmissions: store.completeSubmissions,
      formatReceiptSummary: (kind, title) => formatGuaguaExecutionReceiptMessage(m, kind, title),
      draftQuestionPrefix: guaguaDraftQuestionPrefix({
        environmentId: ENV_ID,
        runId: quotedP1!.runId,
        questionName: quotedP1!.questionName,
      }),
    });
    expect(failedOutcome).toBe("failed");
    const p1Wrapper = screen.container
      .querySelector<HTMLElement>('[data-guagua-card="P1"]')
      ?.closest<HTMLElement>("[data-guagua-exit-wrapper]");
    expect(p1Wrapper?.dataset.guaguaExitPhase).toBe("idle");
  });

  it("stays on the current Needs or Summary tab after dismissing the last card even when In progress items exist", async () => {
    using _reset = resetGuaguaStore();
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async () => true,
    );
    const full = makeViewModel();
    const singleNeedWithWorking: GuaguaRelayViewModel = {
      needs: [full.needs[0]!],
      working: full.working,
      briefs: [],
      alerts: [],
      counts: {
        needs: 1,
        workflowNeeds: 1,
        orphanNeeds: 0,
        working: full.working.length,
        brief: 0,
        alerts: 0,
        unlistedOpenQuestions: 0,
        total: 1 + full.working.length,
      },
    };
    const emptyNeedsWithWorking: GuaguaRelayViewModel = {
      ...singleNeedWithWorking,
      needs: [],
      counts: {
        ...singleNeedWithWorking.counts,
        needs: 0,
        workflowNeeds: 0,
        total: full.working.length,
      },
    };

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={singleNeedWithWorking}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    // Initially landed on Needs without manually clicking any tab.
    expect(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-tab="needs"]')?.ariaSelected,
    ).toBe("true");

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-dismiss="F1"]')!,
    );
    // Live snapshot clears the last pending card while working items remain active.
    await screen.rerender(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={emptyNeedsWithWorking}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    await vi.waitFor(
      () => {
        expect(screen.container.querySelector('[data-guagua-card="F1"]')).toBeNull();
      },
      { timeout: 800 },
    );

    // Must remain on Needs showing its empty state rather than jumping to In progress.
    expect(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-tab="needs"]')?.ariaSelected,
    ).toBe("true");
    expect(
      screen.container.querySelector<HTMLButtonElement>('[data-guagua-tab="working"]')
        ?.ariaSelected,
    ).toBe("false");
    expect(screen.container.textContent).toContain("All pending decisions are clear.");

    // Same guarantee on the Summary tab when acknowledging the last brief card.
    const briefOnlyModel: GuaguaRelayViewModel = {
      needs: [],
      working: [],
      briefs: [full.briefs[0]!],
      alerts: [],
      counts: {
        needs: 0,
        workflowNeeds: 0,
        orphanNeeds: 0,
        working: 0,
        brief: 1,
        alerts: 0,
        unlistedOpenQuestions: 0,
        total: 1,
      },
    };
    const emptyBriefWithWorking: GuaguaRelayViewModel = {
      needs: [],
      working: full.working,
      briefs: [],
      alerts: [],
      counts: {
        needs: 0,
        workflowNeeds: 0,
        orphanNeeds: 0,
        working: full.working.length,
        brief: 0,
        alerts: 0,
        unlistedOpenQuestions: 0,
        total: full.working.length,
      },
    };

    await using briefScreen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={briefOnlyModel}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    expect(
      briefScreen.container.querySelector<HTMLButtonElement>('[data-guagua-tab="brief"]')
        ?.ariaSelected,
    ).toBe("true");
    await userEvent.click(
      briefScreen.container.querySelector<HTMLButtonElement>(
        `[data-guagua-summary-ack="${full.briefs[0]!.code}"]`,
      )!,
    );
    await briefScreen.rerender(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={emptyBriefWithWorking}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    await vi.waitFor(
      () => {
        expect(
          briefScreen.container.querySelector(`[data-guagua-summary="${full.briefs[0]!.code}"]`),
        ).toBeNull();
      },
      { timeout: 800 },
    );

    expect(
      briefScreen.container.querySelector<HTMLButtonElement>('[data-guagua-tab="brief"]')
        ?.ariaSelected,
    ).toBe("true");
    expect(briefScreen.container.textContent).toContain("No morning briefs or alerts right now.");
  });

  it("compacts raw media tags and URLs in Feishu quotes, removes trial badges/suffixes, and renders scenario-specific working labels", async () => {
    using _reset = resetGuaguaStore();
    const model: GuaguaRelayViewModel = {
      needs: [
        {
          kind: "feishu",
          key: "run-f-media:decide-0",
          code: "F1",
          runId: "run-f-media",
          questionName: "decide-0",
          workflow: "guagua-feishu-topic",
          askedAt: "2026-12-10T02:00:00.000Z",
          title: "私聊 · 林舟",
          body: null,
          choices: [{ value: "采用稳妥版", description: null, requireReason: false }],
          links: [],
          targetLabel: "私聊 · 林舟",
          senderName: "林舟",
          quote:
            '看下这个 <video key="v1" duration="13s"/> 还有 <image key="i1"/> <file name="a.pdf"/> <audio key="a1"/> https://example.com/very/long/path/without/spaces/1234567890',
          summary: "林舟发了录屏和文档",
          steadyDraft: "收到，我这就看下。",
          shortDraft: "",
          shadowMode: true,
          urgency: null,
          steadyChoiceValue: "采用稳妥版",
          shortChoiceValue: null,
          editSendChoiceValue: null,
          dismissChoiceValue: null,
        },
        {
          kind: "pr",
          key: "run-pr-clean:merge-0",
          code: "P1",
          runId: "run-pr-clean",
          questionName: "merge-0",
          workflow: "guagua-pr-watch",
          askedAt: "2026-12-10T02:05:00.000Z",
          title: "PR #2020 ready",
          body: null,
          choices: [
            { value: "合并（试跑）", description: null, requireReason: false },
            { value: "暂不合并", description: null, requireReason: false },
          ],
          links: [],
          prNumber: 2020,
          prTitle: "PR #2020 ready",
          repository: "flowgpt/emochi-android",
          prUrl: "https://github.com/FlowGPT/emochi-android/pull/2020",
          headSha: "abc1234",
          statusSummary: null,
          shadowMode: true,
        },
      ],
      working: [
        {
          kind: "workflow-run",
          key: "run:feishu-first",
          code: "R1",
          runId: "feishu-first",
          workflow: "guagua-feishu-topic",
          workflowKind: "feishu",
          title: "私聊 · 张三",
          subtitle: null,
          detail: "drafting",
          stepKind: "running",
          statusTone: "info",
          shadowMode: true,
          status: "running",
          updatedAt: "2026-12-10T02:10:00.000Z",
          subjectUrl: null,
        },
        {
          kind: "workflow-run",
          key: "run:feishu-refresh",
          code: "R2",
          runId: "feishu-refresh",
          workflow: "guagua-feishu-topic",
          workflowKind: "feishu",
          title: "群聊 · 发布群",
          subtitle: null,
          detail: "new-message refresh",
          stepKind: "watching",
          statusTone: "info",
          shadowMode: false,
          status: "waiting",
          updatedAt: "2026-12-10T02:11:00.000Z",
          subjectUrl: null,
        },
        {
          kind: "workflow-run",
          key: "run:pr-watch-1",
          code: "R3",
          runId: "pr-watch-1",
          workflow: "guagua-pr-watch",
          workflowKind: "pr_watch",
          title: "PR #2021",
          subtitle: null,
          detail: "wait checks",
          stepKind: "watching",
          statusTone: "info",
          shadowMode: true,
          status: "waiting",
          updatedAt: "2026-12-10T02:12:00.000Z",
          subjectUrl: null,
        },
        {
          kind: "child-thread",
          key: "thread:child-1",
          code: "R4",
          threadId: ThreadId.make("child-work-1"),
          environmentId: ENV_ID,
          title: "修复登录态",
          updatedAt: "2026-12-10T02:13:00.000Z",
        },
        {
          kind: "workflow-run",
          key: "run:other-1",
          code: "R5",
          runId: "other-1",
          workflow: "guagua-custom-job",
          workflowKind: "other",
          title: "杂项任务",
          subtitle: null,
          detail: "wait",
          stepKind: "watching",
          statusTone: "info",
          shadowMode: false,
          status: "waiting",
          updatedAt: "2026-12-10T02:14:00.000Z",
          subjectUrl: null,
        },
      ],
      briefs: [],
      alerts: [],
      counts: {
        needs: 2,
        workflowNeeds: 2,
        orphanNeeds: 0,
        working: 5,
        brief: 0,
        alerts: 0,
        unlistedOpenQuestions: 0,
        total: 7,
      },
    };

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={vi.fn(async () => true)}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    const blockquote = screen.container.querySelector("blockquote");
    expect(blockquote?.textContent).toBe("看下这个 <视频 13s> 还有 <图片> <文件> <语音> <链接>");
    expect(blockquote?.className).toContain("overflow-x-hidden");
    expect(blockquote?.className).toContain("break-words");

    const prCard = screen.container.querySelector('[data-guagua-card="P1"]');
    expect(prCard?.textContent).toContain("合并");
    expect(prCard?.textContent).not.toContain("试跑");
    expect(prCard?.textContent).not.toContain("Trial");

    const workingTab = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-tab="working"]',
    )!;
    await userEvent.click(workingTab);

    expect(screen.container.querySelector('[data-guagua-working="R1"]')?.textContent).toContain(
      "Drafting reply…",
    );
    expect(screen.container.querySelector('[data-guagua-working="R2"]')?.textContent).toContain(
      "New message arrived, updating draft…",
    );
    expect(screen.container.querySelector('[data-guagua-working="R3"]')?.textContent).toContain(
      "Watching CI & reviews…",
    );
    expect(screen.container.querySelector('[data-guagua-working="R4"]')?.textContent).toContain(
      "Working in background…",
    );
    expect(screen.container.querySelector('[data-guagua-working="R5"]')?.textContent).toContain(
      "Processing in background…",
    );
    expect(screen.container.textContent).not.toContain("Watching in background");
    expect(screen.container.textContent).not.toContain("Trial");
  });

  it("allows dismissing a paused workflow-run card from the In progress tab via Ignore", async () => {
    using _reset = resetGuaguaStore();
    const onCancelWorkflowRun = vi.fn<(runId: string) => Promise<boolean>>(async () => true);
    const model: GuaguaRelayViewModel = {
      needs: [],
      working: [
        {
          key: "run-paused-zekun",
          code: "R1",
          kind: "workflow-run",
          runId: "run-paused-zekun",
          workflow: "guagua-feishu-topic",
          workflowKind: "feishu",
          title: "私聊 · Zekun",
          subtitle: null,
          detail: "paused",
          stepKind: "paused",
          statusTone: "warning",
          shadowMode: false,
          status: "paused",
          subjectUrl: "https://applink.feishu.cn/client/chat/open?openChatId=oc_test",
          updatedAt: "2026-12-10T09:28:00.000Z",
        },
      ],
      briefs: [],
      alerts: [],
      counts: {
        needs: 0,
        workflowNeeds: 0,
        orphanNeeds: 0,
        working: 1,
        brief: 0,
        alerts: 0,
        unlistedOpenQuestions: 0,
        total: 1,
      },
    };

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        canCancelWorkflow
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={vi.fn(async () => true)}
        onCancelWorkflowRun={onCancelWorkflowRun}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    const ignoreBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-guagua-cancel-working="R1"]',
    );
    expect(ignoreBtn).not.toBeNull();
    await userEvent.click(ignoreBtn!);

    expect(onCancelWorkflowRun).toHaveBeenCalledWith("run-paused-zekun");
    await expect
      .poll(() => screen.container.querySelector('[data-guagua-working="R1"]'))
      .toBeNull();
  });

  it("renders Operate Mode 2x2 brief metrics, on-demand alerts, legacy noise-free derivation, standalone quick links, and details toggle", async () => {
    using _reset = resetGuaguaStore();
    const onAnswerQuestion = vi.fn<(input: GuaguaAnswerInput) => Promise<boolean>>(
      async () => true,
    );

    const briefSnapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        {
          runId: "run-brief-v2",
          workflow: "guagua-brief-card",
          version: 3,
          title: "今日开盘 · 12-15",
          status: "waiting",
          detail: null,
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          tags: ["bot:guagua"],
          startedAt: "2026-12-15T01:00:00.000Z",
          updatedAt: "2026-12-15T01:00:00.000Z",
          endedAt: null,
        },
        {
          runId: "run-brief-legacy",
          workflow: "guagua-brief-card",
          version: 2,
          title: "呱呱今日开盘 · 12-14",
          status: "waiting",
          detail: null,
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          tags: ["bot:guagua"],
          startedAt: "2026-12-14T01:00:00.000Z",
          updatedAt: "2026-12-14T01:00:00.000Z",
          endedAt: null,
        },
        {
          runId: "run-linear-1",
          workflow: "guagua-linear-triage",
          version: 1,
          title: "Linear · APP-456",
          status: "waiting",
          detail: null,
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          tags: ["bot:guagua"],
          startedAt: "2026-12-15T01:05:00.000Z",
          updatedAt: "2026-12-15T01:05:00.000Z",
          endedAt: null,
        },
      ],
      questions: [
        {
          runId: "run-brief-v2",
          name: "open-brief",
          kind: "brief",
          askedAt: "2026-12-15T01:00:00.000Z",
          thread: null,
          request: {
            title: "今日开盘 · 12-15",
            choices: ["已知晓，进入收件箱处理"],
            links: [
              {
                label: "PR #2031 fix(startup): preserve warm cache across cold restart",
                url: "https://github.com/acme/demo-app/pull/2031",
              },
            ],
            data: {
              guaguaCardKind: "brief",
              dateLabel: "12-15",
              briefMetrics: [
                {
                  key: "needs",
                  label: "待拍板",
                  value: "2 条",
                  subtext: "待你处理",
                  tone: "warning",
                },
                {
                  key: "open_pr",
                  label: "开放 PR",
                  value: "1 个",
                  subtext: "持续盯守",
                  tone: "info",
                },
                {
                  key: "linear",
                  label: "Linear 活跃",
                  value: "4 条",
                  subtext: "2 进行中",
                  tone: "info",
                },
                { key: "quota", label: "额度", value: "$158", subtext: "总额 $200", tone: "ok" },
              ],
              briefAlerts: [{ label: "内存余量 21% · 低于 25% 红线", tone: "warning" }],
              body: "> **呱呱今日开盘 · 12-15**\n\n### 系统与运行态\n- **安全模式**：真人逐卡确认\n- 完整开盘明细：PR #2031 等待复检。",
            },
          },
        },
        {
          runId: "run-brief-legacy",
          name: "open-brief",
          kind: "brief",
          askedAt: "2026-12-15T01:01:00.000Z",
          thread: null,
          request: {
            title: "呱呱今日开盘 · 12-14",
            choices: ["已知晓"],
            data: {
              guaguaCardKind: "brief",
              dateLabel: "12-14",
              needsYouCount: 0,
              openPrCount: 1,
              linearLine: "3 条活跃（1 进行中 / 2 待办）",
              kaonQuotaLine: "剩余 $180 / $200",
              memoryText: "54% 可用",
              feishuAuthLine: "飞书正常（剩余 96h）",
              body: "旧版开盘正文",
            },
          },
        },
        {
          runId: "run-linear-1",
          name: "triage-linear",
          kind: "triage",
          askedAt: "2026-12-15T01:05:00.000Z",
          thread: null,
          request: {
            title: "APP-456 启动页白屏排查",
            choices: ["已知晓"],
            links: [
              {
                label: "APP-456 启动页冷启动耗时优化与缓存预热",
                url: "https://linear.app/acme/issue/APP-456",
              },
            ],
            data: {
              guaguaCardKind: "linear",
              summaryLines: ["High · In Progress"],
              body: "Linear 详情正文",
            },
          },
        },
      ],
    };

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        snapshot={briefSnapshot}
        timestampFormat="24-hour"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={onAnswerQuestion}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    // Needs & working are empty, so rail auto-lands on Summary tab.
    const b1Card = screen.container.querySelector<HTMLElement>('[data-guagua-summary="B1"]')!;
    expect(b1Card).not.toBeNull();
    // Deduplicated brief header displays code + Daily brief + soft date without repeating "今日开盘 · 12-15".
    expect(b1Card.querySelector('[data-guagua-brief-header="B1"]')?.textContent).toContain("B1");
    expect(b1Card.querySelector('[data-guagua-brief-header="B1"]')?.textContent).toContain(
      "Daily brief",
    );
    expect(b1Card.querySelector('[data-guagua-brief-date="B1"]')?.textContent).toBe("12-15");
    expect(b1Card.textContent).not.toContain("今日开盘 · 12-15");

    // 2x2 metrics grid + on-demand warning alert strip.
    const b1Metrics = b1Card.querySelector<HTMLElement>('[data-guagua-brief-metrics="B1"]')!;
    expect(b1Metrics.className).toContain("grid-cols-2");
    expect(b1Metrics.querySelectorAll("[data-guagua-brief-metric]")).toHaveLength(4);
    expect(
      b1Card.querySelector(
        '[data-guagua-brief-alerts="B1"] [data-guagua-brief-alert-tone="warning"]',
      )?.textContent,
    ).toContain("内存余量 21%");

    // Standalone quick link sits outside the bottom action bar and splits the PR prefix.
    const b1Link = b1Card.querySelector<HTMLAnchorElement>('[data-guagua-summary-link="B1"]')!;
    const b1Actions = b1Card.querySelector<HTMLElement>('[data-guagua-summary-actions="B1"]')!;
    expect(b1Actions.contains(b1Link)).toBe(false);
    expect(b1Card.querySelector('[data-guagua-summary-link-prefix="B1"]')?.textContent).toBe(
      "PR #2031",
    );
    expect(b1Card.querySelector('[data-guagua-summary-link-title="B1"]')?.textContent).toBe(
      "fix(startup): preserve warm cache across cold restart",
    );

    // Legacy healthy brief (B2) derives 4 tiles and renders zero alert strip / zero Feishu/memory clutter.
    const b2Card = screen.container.querySelector<HTMLElement>('[data-guagua-summary="B2"]')!;
    expect(b2Card.querySelectorAll("[data-guagua-brief-metric]")).toHaveLength(4);
    expect(b2Card.querySelector('[data-guagua-brief-alerts="B2"]')).toBeNull();
    expect(b2Card.textContent).not.toContain("飞书正常");
    expect(b2Card.textContent).not.toContain("54%");

    // Linear card (L1) keeps its dedicated title and renders standalone APP-456 quick link outside actions.
    const l1Card = screen.container.querySelector<HTMLElement>('[data-guagua-summary="L1"]')!;
    expect(l1Card.textContent).toContain("APP-456 启动页白屏排查");
    const l1Link = l1Card.querySelector<HTMLAnchorElement>('[data-guagua-summary-link="L1"]')!;
    const l1Actions = l1Card.querySelector<HTMLElement>('[data-guagua-summary-actions="L1"]')!;
    expect(l1Actions.contains(l1Link)).toBe(false);
    expect(l1Card.querySelector('[data-guagua-summary-link-prefix="L1"]')?.textContent).toBe(
      "APP-456",
    );

    // Details toggle expands and renders Markdown cleanly instead of raw syntax markers.
    expect(b1Card.querySelector('[data-guagua-summary-body="B1"]')).toBeNull();
    const toggleBtn = b1Card.querySelector<HTMLButtonElement>('[data-guagua-summary-toggle="B1"]')!;
    await userEvent.click(toggleBtn);
    const expandedBody = b1Card.querySelector<HTMLElement>('[data-guagua-summary-body="B1"]')!;
    expect(expandedBody.textContent).toContain("完整开盘明细：PR #2031 等待复检。");
    expect(expandedBody.textContent).not.toContain("###");
    expect(expandedBody.textContent).not.toContain("**");
    expect(expandedBody.querySelector("h3")?.textContent).toContain("系统与运行态");
    expect(expandedBody.querySelector("strong")?.textContent).toContain("呱呱今日开盘");
    expect(expandedBody.querySelector("blockquote")).not.toBeNull();
    expect(toggleBtn.textContent).toContain("Collapse");
    await userEvent.click(toggleBtn);
    expect(b1Card.querySelector('[data-guagua-summary-body="B1"]')).toBeNull();
    expect(toggleBtn.textContent).toContain("Details");

    // Mark read & hide submits ack choice normally.
    await userEvent.click(
      b1Card.querySelector<HTMLButtonElement>('[data-guagua-summary-ack="B1"]')!,
    );
    expect(onAnswerQuestion).toHaveBeenCalledWith({
      runId: "run-brief-v2",
      name: "open-brief",
      choice: "已知晓，进入收件箱处理",
    });
  });

  it.each(["sent", "unverified", "blocked", "failed"])(
    "waits for the Feishu terminal result %s without offering cancellation",
    async (action) => {
      using _reset = resetGuaguaStore();
      const onCancel = vi.fn(async () => true);
      const at = "2026-12-08T02:00:00.000Z";
      const run = {
        runId: "topic",
        workflow: "guagua-feishu-topic",
        version: 7,
        title: "reply",
        status: "running",
        detail: null,
        result: null,
        pauses: 0,
        retired: false,
        resumesAt: null,
        parentRunId: null,
        parentStep: null,
        startedAt: at,
        updatedAt: at,
        endedAt: null,
      } as const;
      const show = (runs: WorkflowRunsSnapshot["runs"]) => (
        <BackgroundRelayRail
          environmentId={ENV_ID}
          snapshot={{ workflows: [], questions: [], runs }}
          timestampFormat="24-hour"
          focus="feishu"
          mode="inline"
          collapsed={false}
          canAnswer
          onToggleCollapsed={vi.fn()}
          onAnswerQuestion={vi.fn(async () => true)}
          onCancelWorkflowRun={onCancel}
          onBringToChat={vi.fn()}
          onOpenThread={vi.fn()}
        />
      );
      await using screen = await render(show([{ ...run, tags: ["feishu:stage:sending"] }]));
      const root = screen.container;
      expect(root.querySelector("[data-guagua-feishu-sending]")?.textContent).toContain("Sending");
      expect(root.querySelector("[data-guagua-feishu-preview]")).toBeNull();
      expect(root.querySelector("[data-guagua-feishu-sending] button")).toBeNull();
      expect(root.querySelector("[data-feishu-focus-other]")).toBeNull();
      await act(() =>
        useGuaguaRailStore.getState().trackSubmission(ENV_ID, {
          key: "topic:q",
          runId: "topic",
          questionName: "q",
          code: "F1",
          cardKind: "feishu",
          title: "reply",
          choice: "发稳妥版",
          shadowMode: false,
          instantDismiss: false,
          submittedAt: at,
        }),
      );
      await screen.rerender(show([run]));
      expect(root.querySelector("[data-guagua-feishu-sending]")).not.toBeNull();
      expect(root.querySelector('[data-guagua-execution-banner="pending"]')).not.toBeNull();
      expect(onCancel).not.toHaveBeenCalled();
      await screen.rerender(
        show([
          {
            ...run,
            status: "completed",
            endedAt: at,
            result: { action, verified: action === "sent" },
          },
        ]),
      );
      expect(root.querySelector("[data-guagua-feishu-sending]")).toBeNull();
      const banner = root.querySelector("[data-guagua-execution-banner]");
      expect(banner?.getAttribute("data-guagua-execution-banner")).toBe(
        action === "sent" ? "done" : "blocked",
      );
      expect(banner?.textContent).toContain(
        action === "sent" ? "Sent Feishu" : action === "unverified" ? "Check Feishu" : "blocked",
      );
    },
  );

  it.each(["open", "terminal", "legacy"])(
    "retires superseded Feishu decisions on %s snapshots",
    async (phase) => {
      using _reset = resetGuaguaStore();
      const at = "2026-12-08T02:00:00.000Z";
      const run = {
        runId: "topic",
        workflow: "guagua-feishu-topic",
        version: 7,
        title: "reply",
        status: "running",
        detail: null,
        result: null,
        pauses: 0,
        retired: false,
        resumesAt: null,
        parentRunId: null,
        parentStep: null,
        startedAt: at,
        updatedAt: at,
        endedAt: null,
      } as const;
      const show = (snapshot: WorkflowRunsSnapshot) => (
        <BackgroundRelayRail
          environmentId={ENV_ID}
          snapshot={snapshot}
          timestampFormat="24-hour"
          focus="feishu"
          mode="inline"
          collapsed={false}
          canAnswer
          onToggleCollapsed={vi.fn()}
          onAnswerQuestion={vi.fn()}
          onBringToChat={vi.fn()}
          onOpenThread={vi.fn()}
        />
      );
      const track = (name: string) =>
        useGuaguaRailStore.getState().trackSubmission(ENV_ID, {
          key: "topic:" + name,
          runId: "topic",
          questionName: name,
          code: "F1",
          cardKind: "feishu",
          title: name,
          choice: "发稳妥版",
          shadowMode: false,
          instantDismiss: false,
          submittedAt: at,
        });
      const store = () => useGuaguaRailStore.getState();
      track("decide-2");
      const sent = { action: "sent", verified: true };
      const terminal: WorkflowRunsSnapshot = {
        workflows: [],
        questions: [],
        runs: [
          {
            ...run,
            status: "completed",
            endedAt: at,
            result:
              phase === "legacy" ? sent : { ...sent, askName: "decide-10", messageVersion: 42 },
          },
        ],
      };
      if (phase === "open") {
        await using screen = await render(
          show({
            workflows: [],
            runs: [run],
            questions: [
              {
                runId: "topic",
                name: "decide-10",
                askedAt: at,
                thread: null,
                request: { title: "new", choices: ["发稳妥版"] },
              },
            ],
          }),
        );
        expect(store().pendingByEnv[ENV_ID]).toEqual([]);
        expect(store().recentReceiptsByEnv[ENV_ID] ?? []).toEqual([]);
        expect(screen.container.querySelector("[data-guagua-execution-banner]")).toBeNull();
        return;
      }
      track("decide-10");
      await using screen = await render(show(terminal));
      expect(store().pendingByEnv[ENV_ID]).toEqual([]);
      expect(store().recentReceiptsByEnv[ENV_ID]?.map((receipt) => receipt.title)).toEqual([
        "decide-10",
      ]);
      expect(
        screen.container.querySelector('[data-guagua-execution-banner="done"]')?.textContent,
      ).toContain("decide-10");
      await act(() => track("decide-2"));
      expect(store().pendingByEnv[ENV_ID]).toEqual([]);
      expect(store().recentReceiptsByEnv[ENV_ID]?.map((receipt) => receipt.title)).toEqual([
        "decide-10",
      ]);
    },
  );

  it.each([
    { state: "live", detail: null, status: "running" },
    { state: "sleeping", detail: "off-hours sleep", status: "skipped" },
    { state: "paused", detail: "paused by feishu_watch.json", status: "skipped" },
    { state: "unknown", detail: null, status: "stopped" },
  ] as const)(
    "shows only the short empty message when the radar is $state",
    async ({ detail, status }) => {
      using _reset = resetGuaguaStore();
      const at = "2026-12-08T02:00:00.000Z";
      using _timers = fakeTimers({ now: new Date(at) });
      const snapshot: WorkflowRunsSnapshot = {
        workflows: [],
        questions: [],
        runs: [
          {
            runId: "poller",
            workflow: "guagua-feishu",
            version: 7,
            title: "radar",
            status,
            detail,
            result: null,
            pauses: 0,
            retired: false,
            resumesAt: null,
            parentRunId: null,
            parentStep: null,
            startedAt: at,
            updatedAt: at,
            endedAt: status === "running" ? null : at,
          },
        ],
      };
      await using screen = await render(
        <BackgroundRelayRail
          environmentId={ENV_ID}
          snapshot={snapshot}
          timestampFormat="24-hour"
          focus="feishu"
          mode="inline"
          collapsed={false}
          canAnswer
          onToggleCollapsed={vi.fn()}
          onAnswerQuestion={vi.fn()}
          onBringToChat={vi.fn()}
          onOpenThread={vi.fn()}
        />,
      );
      const root = screen.container;
      expect(root.querySelector("[data-feishu-radar-state]")).toBeNull();
      expect(root.querySelector("[data-feishu-focus-empty]")?.textContent).toBe(
        "No pending Feishu messages",
      );
      expect(root.querySelector("[data-feishu-focus-other]")).toBeNull();
    },
  );

  it("in Feishu focus mode shows only Feishu reply cards and a drafting preview without other tabs", async () => {
    using _reset = resetGuaguaStore();
    const base = makeViewModel();
    const model: GuaguaRelayViewModel = {
      ...base,
      working: [
        {
          kind: "workflow-run",
          key: "run-draft-effect",
          code: "R1",
          runId: "run-draft-effect",
          workflow: "guagua-feishu-topic",
          workflowKind: "feishu",
          title: "飞书 topic",
          subtitle: null,
          detail: "drafting",
          stepKind: "running",
          statusTone: "info",
          shadowMode: false,
          status: "running",
          updatedAt: "2026-12-08T01:50:00.000Z",
          subjectUrl: null,
          feishuPreview: {
            stage: "drafting",
            kind: "at_me",
            senderName: "林舟",
            chatName: "Android 原生",
            quote: "1985 已经全绿，麻烦看下合入权限？",
            messageAt: "2026-12-08T01:49:58.000Z",
          },
        },
        {
          kind: "workflow-run",
          key: "run-pr-watch",
          code: "R2",
          runId: "run-pr-watch",
          workflow: "guagua-pr-watch",
          workflowKind: "pr_watch",
          title: "PR watch",
          subtitle: null,
          detail: "watching",
          stepKind: "watching",
          statusTone: "info",
          shadowMode: false,
          status: "running",
          updatedAt: "2026-12-08T01:50:00.000Z",
          subjectUrl: null,
        },
      ],
    };

    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        focus="feishu"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={vi.fn(async () => true)}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );

    const root = screen.container;
    // Only the Feishu card and the drafting preview render; no tab bar, no PR card, no handoff.
    expect(root.querySelector('[data-guagua-tab="needs"]')).toBeNull();
    expect(root.querySelector('[data-guagua-kind="feishu"]')).not.toBeNull();
    expect(root.querySelector('[data-guagua-feishu-preview="drafting"]')).not.toBeNull();
    expect(root.querySelector('[data-guagua-working="R1"]')?.textContent).toContain("林舟");
    expect(root.querySelector('[data-guagua-working="R1"]')?.textContent).toContain(
      "1985 已经全绿",
    );
    expect(root.querySelector('[data-guagua-working="R2"]')).toBeNull();
    expect(root.querySelector('[data-guagua-kind="feishu"]')?.textContent).not.toContain(
      "PR #1988",
    );
    // Other background items stay out of both the badge and the footer.
    const countPill = root.querySelector<HTMLElement>("[data-background-relay-count-pill]");
    expect(countPill?.textContent).toBe("1");
    expect(root.querySelector("[data-feishu-focus-other]")).toBeNull();
  });
});

describe("manager inbox", () => {
  function inbox(
    model: GuaguaRelayViewModel,
    answer: (input: GuaguaAnswerInput) => Promise<boolean> = vi.fn(),
  ) {
    return (
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        focus="inbox"
        mode="inline"
        collapsed={false}
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={answer}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />
    );
  }

  it("collapses to 36px, opens manually and follows new tasks and messages", async () => {
    using _reset = resetGuaguaStore();
    const base = makeViewModel();
    const empty = {
      ...base,
      needs: [],
      working: [],
      counts: { ...base.counts, unlistedOpenQuestions: 0 },
    };
    await using screen = await render(inbox(empty), { locale: "zh" });
    const compact = () =>
      screen.container.querySelector<HTMLButtonElement>("[data-feishu-compact]");
    expect(compact()?.getBoundingClientRect().width).toBe(36);
    await userEvent.click(compact()!);
    expect(screen.container.textContent).toContain("飞书已清空");
    await userEvent.click(screen.getByRole("button", { name: "收起后台动态" }));
    expect(compact()).not.toBeNull();
    await screen.rerender(inbox({ ...empty, working: base.working }));
    expect(compact()).toBeNull();
    expect(screen.container.textContent).toContain("飞书已清空");
    expect(screen.container.textContent).toContain("排查繁体文案回归");
    await screen.rerender(inbox(empty));
    expect(compact()).not.toBeNull();
    await screen.rerender(inbox({ ...base, counts: empty.counts }));
    expect(compact()).toBeNull();
    expect(screen.container.textContent).not.toContain("排查繁体文案回归");
    expect(screen.container.querySelector('[data-guagua-primary-action="F1"]')).not.toBeNull();
  });

  it("never applies edits to a newer message within the same question", async () => {
    using _reset = resetGuaguaStore();
    const base = makeViewModel();
    const card = base.needs[0];
    if (card?.kind !== "feishu") throw new Error("Missing fixture");
    const show = (messageVersion: number) =>
      inbox({
        ...base,
        needs: [
          { ...card, chatId: "group", messageVersion, steadyDraft: "reply " + messageVersion },
        ],
        counts: { ...base.counts, unlistedOpenQuestions: 0 },
      });
    await using screen = await render(show(1));
    const draft = () =>
      screen.container.querySelector<HTMLTextAreaElement>('[data-guagua-draft-input="F1"]')!;
    await userEvent.type(draft(), " old");
    expect(draft().value).toContain("old");
    await screen.rerender(show(2));
    expect(draft().value).toBe("reply 2");
  });

  function draftFixture(messageVersion = 4) {
    const base = makeViewModel();
    const card = base.needs[0];
    if (card?.kind !== "feishu") throw new Error("Missing fixture");
    const group = {
      ...card,
      messageVersion,
      clusterKey: "shared",
      chatId: "team",
      topicKey: "feishu:team:root",
    };
    const dm = {
      ...card,
      clusterKey: "shared",
      runId: "r-dm",
      key: "r-dm:decide-1",
      questionName: "decide-1",
      code: "F2",
      chatId: "dm",
      topicKey: "feishu:dm:p2p",
      targetLabel: "Private",
      quote: "private-body",
      steadyDraft: "private-draft",
    };
    const model = {
      ...base,
      needs: [group, dm],
      working: [],
      counts: { ...base.counts, unlistedOpenQuestions: 0 },
    };
    const preview: GuaguaRelayViewModel = {
      ...model,
      needs: [dm],
      working: [
        {
          kind: "workflow-run",
          runId: group.runId,
          workflow: group.workflow,
          key: "preview",
          workflowKind: "feishu",
          code: "R1",
          title: "Team",
          subtitle: null,
          detail: "drafting",
          stepKind: "running",
          statusTone: "info",
          shadowMode: false,
          status: "running",
          updatedAt: group.askedAt,
          subjectUrl: null,
          feishuPreview: {
            stage: "drafting",
            kind: "at_me",
            senderName: "Sam",
            chatName: "Team",
            messageAt: group.askedAt,
            quote: "new-body",
            messageVersion: group.messageVersion,
            questionName: group.questionName,
            topicKey: group.topicKey,
            chatId: group.chatId,
            clusterKey: group.clusterKey,
          },
        },
      ],
    };
    return { group, dm, model, preview };
  }

  it("clears only the selected revision when two version numbers share a prefix", async () => {
    using _reset = resetGuaguaStore();
    const show = (version: number) => inbox(draftFixture(version).preview);
    await using screen = await render(show(40));
    const area = () =>
      screen.container.querySelector<HTMLTextAreaElement>("[data-guagua-feishu-preview] textarea")!;
    await userEvent.type(area(), "keep");
    await screen.rerender(show(4));
    await userEvent.type(area(), "remove");
    await userEvent.clear(area());
    await screen.rerender(show(40));
    expect(area().value).toBe("keep");
  });

  it("clearing a preview restores the incoming steady reply and its send choice", async () => {
    using _reset = resetGuaguaStore();
    const { group, model, preview } = draftFixture();
    const answer = vi.fn(async (_input: GuaguaAnswerInput) => true);
    await using screen = await render(inbox(preview, answer));
    const root = screen.container;
    const area = root.querySelector<HTMLTextAreaElement>("[data-guagua-feishu-preview] textarea")!;
    await userEvent.type(area, "temporary");
    await userEvent.clear(area);
    expect(useGuaguaRailStore.getState().draftsByKey).toEqual({});
    await screen.rerender(inbox(model, answer));
    expect(root.querySelector<HTMLTextAreaElement>('[data-chat-id="team"] textarea')?.value).toBe(
      group.steadyDraft,
    );
    const send = root.querySelector<HTMLButtonElement>(
      '[data-chat-id="team"] [data-guagua-primary-action]',
    )!;
    expect(send.disabled).toBe(false);
    await userEvent.click(send);
    expect(answer).toHaveBeenCalledWith({
      runId: group.runId,
      name: group.questionName,
      choice: group.steadyChoiceValue,
    });
  });

  it("keeps the inbox open for decisions outside the recent run window", async () => {
    using _reset = resetGuaguaStore();
    const base = makeViewModel();
    await using screen = await render(inbox({ ...base, needs: [], working: [] }));
    expect(screen.container.querySelector("[data-feishu-compact]")).toBeNull();
    expect(screen.container.querySelector("[data-guagua-unlisted-notice]")).not.toBeNull();
  });

  it("counts task decisions on the collapsed live inbox when Feishu is clear", async () => {
    using _reset = resetGuaguaStore();
    const at = "2026-12-08T02:00:00.000Z";
    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [
        {
          runId: "task",
          workflow: "guagua-handoff",
          version: 1,
          title: "Task",
          status: "waiting",
          detail: null,
          result: null,
          pauses: 0,
          retired: false,
          resumesAt: null,
          parentRunId: null,
          parentStep: null,
          startedAt: at,
          updatedAt: at,
          endedAt: null,
        },
      ],
      questions: [
        {
          runId: "task",
          name: "ack",
          askedAt: at,
          thread: null,
          request: { title: "Task", choices: ["已读收起"] },
        },
      ],
    };
    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        snapshot={snapshot}
        timestampFormat="24-hour"
        focus="inbox"
        mode="inline"
        collapsed
        canAnswer
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={vi.fn()}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
      />,
    );
    expect(screen.container.querySelector("[data-background-relay-count-pill]")?.textContent).toBe(
      "1",
    );
  });

  it("keeps edits across enrichment and regrouping and submits each source independently", async () => {
    using _reset = resetGuaguaStore();
    const { group, dm, model, preview } = draftFixture();
    const answer = vi.fn(async (_input: GuaguaAnswerInput) => true);
    await using screen = await render(inbox(preview, answer));
    const root = screen.container;
    const groups = () => root.querySelectorAll("[data-feishu-group]");
    expect(groups()).toHaveLength(1);
    expect(root.textContent).toContain("new-body");
    expect(root.textContent).toContain("Drafting reply");
    const area = root.querySelector<HTMLTextAreaElement>("[data-guagua-feishu-preview] textarea")!;
    await userEvent.type(area, "my edit");
    await screen.rerender(inbox(model, answer));
    expect(root.querySelector("[data-guagua-feishu-preview]")).toBeNull();
    expect(root.textContent).toContain("Related messages");
    await userEvent.click(screen.getByRole("button", { name: "Unlink message" }).first());
    expect(groups()).toHaveLength(2);
    const select = root.querySelector("select")!;
    await act(async () => {
      select.selectedIndex = 1;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(groups()).toHaveLength(1);
    expect(root.querySelector<HTMLTextAreaElement>('[data-chat-id="team"] textarea')?.value).toBe(
      "my edit",
    );
    await userEvent.click(
      root.querySelector<HTMLButtonElement>(
        '[data-topic-key="feishu:team:root"] [data-guagua-primary-action]',
      )!,
    );
    expect(answer).toHaveBeenNthCalledWith(1, {
      runId: group.runId,
      name: group.questionName,
      choice: "edit_send",
      reason: "my edit",
    });
    await userEvent.click(
      root.querySelector<HTMLButtonElement>('[data-chat-id="dm"] [data-guagua-primary-action]')!,
    );
    expect(answer).toHaveBeenNthCalledWith(2, {
      runId: dm.runId,
      name: dm.questionName,
      choice: "发稳妥版",
    });
  });
});

function expectExpandedWorkCard(row: HTMLElement) {
  const card = row.getBoundingClientRect();
  const style = getComputedStyle(row);
  expect(style.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(style.backgroundColor).not.toBe(getComputedStyle(row.closest("aside")!).backgroundColor);
  expect(parseFloat(style.borderRadius)).toBeGreaterThan(0);
  for (const width of [
    style.borderTopWidth,
    style.borderRightWidth,
    style.borderBottomWidth,
    style.borderLeftWidth,
  ]) {
    expect(width).toBe("1px");
  }
  expect(style.borderTopColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(row.querySelector("button")!.getBoundingClientRect().top).toBeGreaterThan(card.top);
  expect(row.textContent).toContain("Steps and evidence");
  expect(row.lastElementChild!.getBoundingClientRect().bottom).toBeLessThan(card.bottom);
}

it.each([false, true])(
  "guards stop inside expanded work details (permission %s)",
  async (allowed) => {
    using _reset = resetGuaguaStore();
    const stop = vi.fn(async () => true);
    const model: GuaguaRelayViewModel = {
      ...makeViewModel(),
      needs: [],
      alerts: [],
      briefs: [],
      working: [
        {
          kind: "workflow-run",
          key: "run:follow",
          code: "R1",
          runId: "follow",
          workflow: "guagua-pr-watch",
          workflowKind: "pr_watch",
          title: "PR #42",
          subtitle: null,
          detail: "checks",
          stepKind: "ci_checks",
          statusTone: "info",
          shadowMode: false,
          status: "waiting",
          updatedAt: "2026-12-23T02:00:00Z",
          subjectUrl: "https://github.com/test/project/pull/42",
        },
      ],
    };
    await using screen = await render(
      <BackgroundRelayRail
        environmentId={ENV_ID}
        model={model}
        timestampFormat="24-hour"
        focus="inbox"
        mode="inline"
        collapsed={false}
        canAnswer={false}
        canCancelWorkflow={allowed}
        onCancelWorkflowRun={stop}
        onToggleCollapsed={vi.fn()}
        onAnswerQuestion={vi.fn()}
        onBringToChat={vi.fn()}
        onOpenThread={vi.fn()}
        renderActivity={(inbox, relay) => (
          <GuaguaActivity
            visible
            tasks={[]}
            open={vi.fn()}
            toggle={vi.fn()}
            onBringToChat={vi.fn()}
            threadRef={{
              environmentId: ENV_ID,
              threadId: ThreadId.make("manager-" + String(allowed)),
            }}
            inbox={inbox}
            relay={relay}
          />
        )}
      />,
      { locale: "en" },
    );
    const root = screen.container;
    await act(() =>
      root.querySelector<HTMLButtonElement>('[data-manager-todos="waiting"] button')!.click(),
    );
    const row = root.querySelector<HTMLElement>('[data-work-phase="waiting"]')!;
    await userEvent.click(row.querySelector("button")!);
    expectExpandedWorkCard(row);
    const button = Array.from(root.querySelectorAll("button")).find(
      (node) => node.textContent === "Stop",
    );
    expect(!!button).toBe(allowed);
    if (button) {
      await userEvent.click(button);
      expect(stop).toHaveBeenCalledExactlyOnceWith("follow");
      await vi.waitFor(() => expect(root.querySelector('[data-work-phase="waiting"]')).toBeNull());
    } else expect(stop).not.toHaveBeenCalled();
  },
);

it.each(["light", "dark", "reduced"])(
  "collapses removed manager goals in place (%s)",
  async (theme) => {
    const model = makeViewModel();
    const first = {
      kind: "child-thread" as const,
      key: "first",
      code: "R1",
      environmentId: ENV_ID,
      threadId: WORKING_THREAD_ID,
      title: "[Clean up worktrees](t3-thread://v2/env/one)",
      updatedAt: "2026-12-23T02:00:00Z",
    };
    const next = { ...first, key: "next", threadId: CHILD_THREAD_ID, title: "Verify changes" };
    const open = vi.fn();
    const ui = (show: boolean) => (
      <div className="bg-background text-foreground" style={{ width: 360 }}>
        <GuaguaActivity
          visible
          tasks={[]}
          open={open}
          toggle={vi.fn()}
          onBringToChat={vi.fn()}
          threadRef={{ environmentId: ENV_ID, threadId: ThreadId.make("exit") }}
          inbox={null}
          relay={{
            ...model,
            needs: [],
            alerts: [],
            counts: { ...model.counts, unlistedOpenQuestions: 0 },
            working: show ? [first, next] : [next],
          }}
        />
      </div>
    );
    const original = document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", theme === "dark");
    await cdp().send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-reduced-motion", value: theme === "reduced" ? "reduce" : "no-preference" },
      ],
    });
    try {
      await using screen = await render(ui(true), { locale: "en" });
      const [a, b] = Array.from(
        screen.container.querySelectorAll<HTMLElement>('[data-work-phase="running"]'),
      );
      expect(a!.querySelector("[data-work-title]")!.textContent).toBe("Clean up worktrees");
      const button = b!.querySelector("button")!;
      const collapsedHeight = b!.getBoundingClientRect().height;
      const collapsedBackground = getComputedStyle(b!).backgroundColor;
      await act(() => button.click());
      expect(button.ariaExpanded).toBe("true");
      expectExpandedWorkCard(b!);
      const start = b!.getBoundingClientRect().top;
      const height = a!.getBoundingClientRect().height;
      await screen.rerender(ui(false));
      if (theme !== "reduced") {
        expect(a!.inert).toBe(true);
        if (theme === "dark") {
          await screen.rerender(ui(true));
          expect(a!.inert).toBe(false);
          expect(a!.getAnimations()).toHaveLength(0);
          await screen.rerender(ui(false));
        }
        const animation = a!.getAnimations()[0]!;
        animation.pause();
        animation.currentTime = Number(animation.effect!.getTiming().duration) / 3;
        const opacity = Number(getComputedStyle(a!).opacity);
        expect(opacity).toBeGreaterThan(0);
        expect(opacity).toBeLessThan(1);
        const middle = b!.getBoundingClientRect().top;
        expect(middle).toBeLessThan(start);
        expect(middle).toBeGreaterThan(start - height);
        expect(a!.getBoundingClientRect().height).toBeLessThan(height);
        animation.play();
        await vi.waitFor(() => expect(a!.isConnected).toBe(false));
      } else expect(a!.isConnected).toBe(false);
      expect(b!.getBoundingClientRect().top).toBeCloseTo(start - height, 0);
      expect(button.ariaExpanded).toBe("true");
      await act(() => button.click());
      expect(button.ariaExpanded).toBe("false");
      expect(getComputedStyle(b!).backgroundColor).toBe(collapsedBackground);
      expect(b!.getBoundingClientRect().height).toBe(collapsedHeight);
    } finally {
      document.documentElement.classList.toggle("dark", original);
      await cdp().send("Emulation.setEmulatedMedia", { features: [] });
    }
  },
);
