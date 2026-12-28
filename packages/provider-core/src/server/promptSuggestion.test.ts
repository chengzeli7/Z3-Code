import { assert, describe, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import {
  filterPromptSuggestion,
  shouldSkipPromptSuggestion,
  offerablePromptSuggestion,
  repeatsAttachmentPrompt,
} from "./promptSuggestion.ts";

describe("repeatsAttachmentPrompt", () => {
  it("rejects the attachment-only placeholder after a text-only turn", () => {
    const turn = {
      message: {
        messageId: MessageId.make("message:follow-up"),
        text: "Thanks, now fix the bug.",
        attachments: [],
        createdBy: "user",
        creationSource: "server",
      },
    } as const;
    assert.isTrue(repeatsAttachmentPrompt(turn, ATTACHMENT_ONLY_BOOTSTRAP_PROMPT));
    assert.isTrue(
      repeatsAttachmentPrompt(turn, `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`),
    );
    assert.isTrue(
      repeatsAttachmentPrompt(turn, "[User attached one or more files without additional text.]"),
    );
    assert.isFalse(repeatsAttachmentPrompt(turn, "Run the tests."));
  });
});

describe("offerablePromptSuggestion", () => {
  it("checks native suggestions against the source message", () => {
    const turn = {
      message: {
        messageId: MessageId.make("source"),
        text: "检查 https://example.com/a 和 https://example.com/...",
        attachments: [],
        createdBy: "user",
        creationSource: "server",
      },
      inlineContextLength: 0,
      appThread: {
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: ThreadId.make("t"),
        },
      },
    } as const;
    for (const command of [
      "ze-todo T387 status: in-progress",
      "`~/.local/bin/ze-todo list`",
      "python3 scripts/mem.py show",
      "handoff_registry update",
      "status: in-progress",
      "T387 status=done",
    ]) {
      assert.isNull(offerablePromptSuggestion(turn, command), command);
    }
    const reminder = { ...turn, message: { ...turn.message, text: "[台账提醒] 更新状态" } };
    assert.isNull(offerablePromptSuggestion(reminder, "再查一次"));
    assert.equal(
      offerablePromptSuggestion(turn, "帮我看下 ze-todo 的用法"),
      "帮我看下 ze-todo 的用法",
    );
    assert.isNull(offerablePromptSuggestion(turn, "文档整理好了"));
    assert.isNull(offerablePromptSuggestion(turn, "检查 https://example.com/..."));
    assert.isNull(offerablePromptSuggestion(turn, "检查 https://example.com/b"));
    assert.equal(offerablePromptSuggestion(turn, "跑一下测试"), "跑一下测试");
  });
});

describe("layered prompt suggestions", () => {
  const turn = (text: string, prompt = "看看") =>
    [
      { role: "user", text: prompt },
      { role: "assistant", text },
    ] as const;

  it("stays silent for automated, ongoing or finished work", () => {
    assert.isTrue(shouldSkipPromptSuggestion([]));
    assert.isTrue(
      shouldSkipPromptSuggestion([...turn("要继续吗？"), { role: "user", text: "上" }]),
    );
    for (const prompt of [
      "[系统通知] 检查",
      "[定时巡检]",
      "[workflow 回执]",
      "[台账提醒]",
      "[T3 Code: scheduled task x]",
    ]) {
      assert.isTrue(shouldSkipPromptSuggestion(turn("要继续吗？", prompt)), prompt);
    }
    for (const reply of [
      "正在后台执行",
      "等待子任务返回",
      "后台仍在运行",
      "完成后会自动继续。",
      "已完成，测试全部通过。",
      "已修复，无报错。",
      "任务完成。",
      "Done.",
      "已同步台账。",
      "NO_REPLY",
    ]) {
      assert.isTrue(shouldSkipPromptSuggestion(turn(reply)), reply);
    }
    for (const reply of [
      "已完成，但还有报错",
      "已完成，未测真机",
      "已完成，下一步要验证",
      "已修复，跑测试吗？",
      "已完成，等你拍板",
      "已完成，测试失败",
      "代码已提交，等你验收。",
      "不用等子任务了，要看 diff 吗？",
    ]) {
      assert.isFalse(shouldSkipPromptSuggestion(turn(reply)), reply);
    }
  });

  it("requires exact evidence in the last two exchanges, including the final reply", () => {
    const neutral = turn("要再看下吗？");
    for (const token of [
      "git push",
      "pnpm test",
      "ze-release",
      "T383",
      "#123",
      "APP-423",
      "--dry",
      "mode:fast",
      "src/a.ts",
      "/tmp/file",
      "./run.sh",
      "~/work",
      "https://a.cn/b",
    ]) {
      const candidate = "检查 " + token;
      const evidence = turn("可以检查 " + token + " 吗？");
      assert.equal(filterPromptSuggestion(candidate, evidence), candidate, token);
      assert.equal(filterPromptSuggestion(candidate, [...evidence, ...neutral]), candidate, token);
      assert.equal(
        filterPromptSuggestion(candidate, [...evidence, ...neutral, ...neutral]),
        "",
        token,
      );
      assert.equal(filterPromptSuggestion(candidate, turn(token + "2")), "", token);
    }
    assert.equal(filterPromptSuggestion("跑一下 git push", turn("git status 失败")), "");
    assert.equal(filterPromptSuggestion("执行 foobar", neutral), "");
    assert.equal(filterPromptSuggestion("修 T390 和 #210", turn("已定位 T390")), "");
    assert.equal(filterPromptSuggestion("检查 APP-1", turn("app-1")), "");
    assert.equal(
      filterPromptSuggestion("看下 T390", turn("还有疑问吗？", "检查 T390")),
      "看下 T390",
    );
  });

  it("filters only whole filler replies when there is no invitation", () => {
    for (const text of ["收到", "好的", "嗯", "明白", "知道了", "继续", "ok", "OK。"]) {
      assert.equal(filterPromptSuggestion(text, turn("改动还没测")), "", text);
      assert.equal(filterPromptSuggestion(text, turn("要继续吗？")), text);
      assert.equal(filterPromptSuggestion(text, turn("请确认是否继续")), text);
    }
    for (const text of [
      "上",
      "过",
      "过滤",
      "按 A 走",
      "圆桌一下",
      "继续排查",
      "好的，再测一轮",
      "Go ahead",
      "Make it simpler",
      "Find the root cause",
      "A/B 都测下",
    ]) {
      assert.equal(filterPromptSuggestion(text, turn("改动还没测")), text);
    }
  });

  it("rejects newlines, overlong replies, assistant delivery and unauthorized approvals", () => {
    const conversation = turn("现在要执行吗？");
    const limit = "字".repeat(24) + "𠮷";
    assert.equal(filterPromptSuggestion("  " + limit + " ", conversation), limit);
    for (const text of [
      limit + "字",
      "再\n看看",
      "上\n",
      "a\rb",
      "文档整理好了",
      "我来帮你处理",
      "已完成",
      "批准执行",
      "同意创建",
      "直接合并",
      "自动上线",
      "批准",
      "ze-todo list",
      "status:done",
    ]) {
      assert.equal(filterPromptSuggestion(text, conversation), "", text);
    }
  });
});
