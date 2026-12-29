import { Schema } from "effect";
import { UnknownContextRecord } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it, vi } from "vite-plus/test";
import { useGuaguaRailStore } from "../../backgroundRelayStore";
import { snapshotComposerSend } from "../ChatView.logic";
import {
  buildGuaguaCardContextId,
  buildGuaguaCardContextRecord,
  buildManagerTodoQuote,
  dismissQuotedGuaguaCardAfterSend,
  formatGuaguaCardBannerSummary,
  GUAGUA_CARD_CONTEXT_KIND,
  parseGuaguaCardContextRecord,
  resolveGuaguaAutoDismissChoice,
  withGuaguaCardReference,
  type GuaguaBringToChatInput,
} from "./guaguaCardQuote";

const decodeUnknownContextRecord = Schema.decodeUnknownSync(UnknownContextRecord);

const SAMPLE_CARD: GuaguaBringToChatInput = {
  code: "F1",
  cardKind: "feishu",
  title: "@Alex 发来新消息：请确认 Android 发布窗口",
  runId: "run:feishu/2026-12-09",
  questionName: "decide-0",
  targetLabel: "飞书 · Android 群",
  summary: "@Alex 询问今晚是否能发版",
  quote: "@Taylor 今晚 8 点能合 PR #1985 吗？",
  body: "完整飞书上下文：@Alex 与 @Sam 讨论发布时间",
  choices: ["发稳妥版", "发简短版", "暂不回复"],
  shadowMode: false,
};

describe("guaguaCardQuote", () => {
  it("builds a valid UnknownContextRecord and round-trips its payload", () => {
    const record = buildGuaguaCardContextRecord(SAMPLE_CARD);
    expect(record.kind).toBe(GUAGUA_CARD_CONTEXT_KIND);
    expect(record.contextId).toBe(buildGuaguaCardContextId(SAMPLE_CARD));
    expect(() => decodeUnknownContextRecord(record)).not.toThrow();

    const parsed = parseGuaguaCardContextRecord(record);
    expect(parsed).toEqual({
      code: "F1",
      cardKind: "feishu",
      title: "@Alex 发来新消息：请确认 Android 发布窗口",
      runId: "run:feishu/2026-12-09",
      questionName: "decide-0",
      targetLabel: "飞书 · Android 群",
      summary: "@Alex 询问今晚是否能发版",
      quote: "@Taylor 今晚 8 点能合 PR #1985 吗？",
      body: "完整飞书上下文：@Alex 与 @Sam 讨论发布时间",
      choices: ["发稳妥版", "发简短版", "暂不回复"],
      shadowMode: false,
    });
  });

  it("attaches card context via structured envelope on send and strips reference on failed-send restore", () => {
    const record = buildGuaguaCardContextRecord(SAMPLE_CARD);
    const composed = withGuaguaCardReference("帮我回复说今晚 8 点可以", record);

    expect(composed).toContain(`t3-context://v1/${GUAGUA_CARD_CONTEXT_KIND}/${record.contextId}`);
    // Calling twice never duplicates the reference.
    expect(withGuaguaCardReference(composed, record)).toBe(composed);

    // Server-side projection expands the UnknownContextRecord into structured <t3_context>.
    const projected = projectComposerContextForProvider({
      text: composed,
      records: [record],
    });
    expect(projected).toContain('<t3_context version="1">');
    expect(projected).toContain(`kind="${GUAGUA_CARD_CONTEXT_KIND}"`);
    expect(projected).toContain('"runId":"run:feishu/2026-12-09"');
    expect(projected).toContain('"questionName":"decide-0"');
    expect(projected).toContain("帮我回复说今晚 8 点可以");

    // Failed-send snapshot restores only the clean user text without injecting the card reference.
    const snapshot = snapshotComposerSend({
      prompt: composed,
      images: [],
      files: [],
      terminalContexts: [],
      sendableTerminalContexts: [],
      previewAnnotations: [],
      reviewComments: [],
      threadContexts: [],
      environmentContexts: [],
      replyTo: null,
      guaguaCardContextId: record.contextId,
    });
    expect(snapshot.draftText).toBe("帮我回复说今晚 8 点可以");
  });

  it("formats multiline card titles cleanly into a single banner line and isolates quoted cards by thread", () => {
    expect(formatGuaguaCardBannerSummary({ title: "  第一行\n\n  第二行\t内容  " })).toBe(
      "第一行 第二行 内容",
    );

    const store = useGuaguaRailStore.getState();
    store.setQuotedCard("thread-a", SAMPLE_CARD);
    expect(useGuaguaRailStore.getState().quotedCardByThreadKey["thread-a"]).toEqual(SAMPLE_CARD);
    expect(useGuaguaRailStore.getState().quotedCardByThreadKey["thread-b"]).toBeUndefined();

    store.clearQuotedCard("thread-a");
    expect(useGuaguaRailStore.getState().quotedCardByThreadKey["thread-a"]).toBeUndefined();
  });

  it("keeps a todo snapshot distinct from actionable workflow cards, even without an ID", () => {
    const item = {
      id: null,
      group: "waiting" as const,
      title: "【Android】检查发布时间：12:30 https://example.org",
      status: null,
      threadId: null,
    };
    const quote = buildManagerTodoQuote(item);
    const record = decodeUnknownContextRecord(buildGuaguaCardContextRecord(quote));
    expect(record.label).toBe("Android · 检查发布时间");
    expect(parseGuaguaCardContextRecord(record)).toEqual(quote);
    expect(quote.todo).toEqual({
      ...item,
      project: "Android",
      title: "检查发布时间：12:30 https://example.org",
    });
    expect(resolveGuaguaAutoDismissChoice(quote)).toBeNull();
    expect(
      buildGuaguaCardContextId(buildManagerTodoQuote({ ...item, title: "另一个任务" })),
    ).not.toBe(record.contextId);
  });

  it("keeps Feishu open and preserves drafts until explicitly handled", async () => {
    const card = { ...SAMPLE_CARD, dismissChoiceValue: "暂不回复" };
    const answerQuestion = vi.fn();
    const clearDraftsForQuestion = vi.fn();
    const requestCardExit = vi.fn();
    expect(
      await dismissQuotedGuaguaCardAfterSend({
        card,
        environmentId: "env-1",
        answerQuestion,
        requestCardExit,
        cancelCardExit: vi.fn(),
        clearDraftsForQuestion,
        completeSubmissions: vi.fn(),
        formatReceiptSummary: vi.fn(),
        draftQuestionPrefix: "env-1:key:",
      }),
    ).toBe("skipped");
    expect(answerQuestion).not.toHaveBeenCalled();
    expect(clearDraftsForQuestion).not.toHaveBeenCalled();
    expect(requestCardExit).not.toHaveBeenCalled();
    expect(buildGuaguaCardContextRecord(card).payload).toMatchObject({
      referenceOnly: true,
      authorization: "none",
    });
    useGuaguaRailStore.getState().setDiscussion("env-1:key:", true);
    expect(useGuaguaRailStore.getState().discussions["env-1:key:"]).toBe("active");
    useGuaguaRailStore.getState().setDiscussion("env-1:key:", false);
    expect(useGuaguaRailStore.getState().discussions["env-1:key:"]).toBeUndefined();
  });

  it("auto-dismisses a quoted non-Feishu card after front-desk send succeeds, triggering exit before answering", async () => {
    const events: string[] = [];
    const requestCardExit = vi.fn((envId: string, key: string) => {
      events.push(`exit:${envId}:${key}`);
    });
    const cancelCardExit = vi.fn();
    const clearDraftsForQuestion = vi.fn();
    const completeSubmissions = vi.fn();
    const answerQuestion = vi.fn(async () => {
      events.push("answer");
      return true;
    });

    const outcome = await dismissQuotedGuaguaCardAfterSend({
      environmentId: "env-1",
      card: { ...SAMPLE_CARD, cardKind: "other", dismissChoiceValue: "暂不回复" },
      answerQuestion,
      requestCardExit,
      cancelCardExit,
      clearDraftsForQuestion,
      completeSubmissions,
      formatReceiptSummary: (kind, title) => `${kind}:${title}`,
      draftQuestionPrefix: "env-1:run:feishu/2026-12-09:decide-0:",
      now: () => "2026-12-09T09:00:00.000Z",
    });

    expect(outcome).toBe("dismissed");
    expect(events).toEqual(["exit:env-1:run:feishu/2026-12-09:decide-0", "answer"]);
    expect(answerQuestion).toHaveBeenCalledWith({
      runId: "run:feishu/2026-12-09",
      name: "decide-0",
      choice: "暂不回复",
    });
    expect(cancelCardExit).not.toHaveBeenCalled();
    expect(clearDraftsForQuestion).toHaveBeenCalledWith("env-1:run:feishu/2026-12-09:decide-0:");
    expect(completeSubmissions).toHaveBeenCalledWith("env-1", [
      {
        key: "run:feishu/2026-12-09:decide-0",
        receipt: {
          id: "run:feishu/2026-12-09:decide-0:2026-12-09T09:00:00.000Z",
          runId: "run:feishu/2026-12-09",
          code: "F1",
          title: "@Alex 发来新消息：请确认 Android 发布窗口",
          outcome: "done",
          summary: "dismissed:@Alex 发来新消息：请确认 Android 发布窗口",
          completedAt: "2026-12-09T09:00:00.000Z",
        },
      },
    ]);
  });

  it("skips auto-dismiss gracefully when a card has no dismissChoiceValue", async () => {
    expect(resolveGuaguaAutoDismissChoice({ dismissChoiceValue: null })).toBeNull();
    expect(resolveGuaguaAutoDismissChoice({ dismissChoiceValue: "   " })).toBeNull();

    const answerQuestion = vi.fn(async () => true);
    const requestCardExit = vi.fn();
    const outcome = await dismissQuotedGuaguaCardAfterSend({
      environmentId: "env-1",
      card: { ...SAMPLE_CARD, dismissChoiceValue: null },
      answerQuestion,
      requestCardExit,
      cancelCardExit: vi.fn(),
      clearDraftsForQuestion: vi.fn(),
      completeSubmissions: vi.fn(),
      formatReceiptSummary: (kind, title) => `${kind}:${title}`,
      draftQuestionPrefix: "env-1:run:feishu/2026-12-09:decide-0:",
    });

    expect(outcome).toBe("skipped");
    expect(requestCardExit).not.toHaveBeenCalled();
    expect(answerQuestion).not.toHaveBeenCalled();
  });

  it("rolls back card exit if workflow dismissal fails", async () => {
    const cancelCardExit = vi.fn();
    const clearDraftsForQuestion = vi.fn();
    const completeSubmissions = vi.fn();

    const outcome = await dismissQuotedGuaguaCardAfterSend({
      environmentId: "env-1",
      card: { ...SAMPLE_CARD, cardKind: "other", dismissChoiceValue: "暂不回复" },
      answerQuestion: vi.fn(async () => false),
      requestCardExit: vi.fn(),
      cancelCardExit,
      clearDraftsForQuestion,
      completeSubmissions,
      formatReceiptSummary: (kind, title) => `${kind}:${title}`,
      draftQuestionPrefix: "env-1:run:feishu/2026-12-09:decide-0:",
    });

    expect(outcome).toBe("failed");
    expect(cancelCardExit).toHaveBeenCalledWith("env-1", "run:feishu/2026-12-09:decide-0");
    expect(clearDraftsForQuestion).not.toHaveBeenCalled();
    expect(completeSubmissions).not.toHaveBeenCalled();
  });
});
