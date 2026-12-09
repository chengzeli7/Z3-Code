import { Schema } from "effect";
import { UnknownContextRecord } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";
import { useGuaguaRailStore } from "../../backgroundRelayStore";
import { snapshotComposerSend } from "../ChatView.logic";
import {
  buildGuaguaCardContextId,
  buildGuaguaCardContextRecord,
  formatGuaguaCardBannerSummary,
  GUAGUA_CARD_CONTEXT_KIND,
  parseGuaguaCardContextRecord,
  withGuaguaCardReference,
  type GuaguaBringToChatInput,
} from "./guaguaCardQuote";

const decodeUnknownContextRecord = Schema.decodeUnknownSync(UnknownContextRecord);

const SAMPLE_CARD: GuaguaBringToChatInput = {
  code: "F1",
  cardKind: "feishu",
  title: "@Rian 发来新消息：请确认 Android 发布窗口",
  runId: "run:feishu/2026-12-09",
  questionName: "decide-0",
  targetLabel: "飞书 · Android 群",
  summary: "@Rian 询问今晚是否能发版",
  quote: "@Chengze 今晚 8 点能合 PR #1985 吗？",
  body: "完整飞书上下文：@Rian 与 @Zekun 讨论发布时间",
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
      title: "@Rian 发来新消息：请确认 Android 发布窗口",
      runId: "run:feishu/2026-12-09",
      questionName: "decide-0",
      targetLabel: "飞书 · Android 群",
      summary: "@Rian 询问今晚是否能发版",
      quote: "@Chengze 今晚 8 点能合 PR #1985 吗？",
      body: "完整飞书上下文：@Rian 与 @Zekun 讨论发布时间",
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
});
