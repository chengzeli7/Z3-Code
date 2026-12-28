import { assert, describe, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import { offerablePromptSuggestion, repeatsAttachmentPrompt } from "./promptSuggestion.ts";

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
