import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";

const cleanupPromptSentBy = (options?: { readonly enforcesOutputSchema?: boolean }) => {
  let prompt = "";
  const textGeneration = fromRunner(
    "test",
    (request) => {
      prompt = request.prompt;
      return decodeJsonReply(request, "test", '{"transcription":"Hello world."}');
    },
    options,
  );
  return textGeneration
    .generateTranscriptionPostProcessing({
      cwd: "/",
      prompt: "Clean up the transcript.",
      modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
    })
    .pipe(
      Effect.map(() => prompt),
      Effect.runPromise,
    );
};

describe("generateTranscriptionPostProcessing", () => {
  it("asks prompt-only runners for the JSON reply they decode", async () => {
    expect(await cleanupPromptSentBy()).toContain(
      'Return only a JSON object with a single "transcription"',
    );
  });

  it("does not ask for JSON when the runner enforces the output schema", async () => {
    expect(await cleanupPromptSentBy({ enforcesOutputSchema: true })).toBe(
      "Clean up the transcript.",
    );
  });
});

describe("generatePromptSuggestion", () => {
  const runSuggestion = (
    options?: { readonly enforcesOutputSchema?: boolean },
    extra?: {
      readonly threadGoal?: string;
      readonly userStyleSamples?: ReadonlyArray<string>;
      readonly turnSummary?: string;
      readonly workspaceState?: string;
      readonly workspaceContext?: string;
    },
    reply = "  Run the targeted tests  ",
  ) => {
    let prompt = "";
    const textGeneration = fromRunner(
      "test",
      (request) => {
        prompt = request.prompt;
        return decodeJsonReply(request, "test", JSON.stringify({ suggestion: reply }));
      },
      options,
    );
    return textGeneration.generatePromptSuggestion!({
      cwd: "/",
      projectId: ProjectId.make("project-1"),
      modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
      conversation: [
        { role: "user", text: "修复一下构建脚本" },
        { role: "assistant", text: "已修复，接下来要跑一下单测验证吗？" },
      ],
      ...extra,
    }).pipe(
      Effect.map((suggestion) => ({ suggestion, prompt })),
      Effect.runPromise,
    );
  };

  it.each([
    "文档整理好了，这是链接: [动态开场技术方案](https://lark.com/docs/...), 请查阅。",
    "文档整理好了",
    "已为你完成修改",
    "请查阅",
    "已完成并提交",
    "这是链接",
    "检查 http://example.com",
    "打开[方案](https://lark.com/docs/...)",
    "打开[方案](...)",
    "检查 https://example.com/abc",
    "检查 https://example.com/a 和 https://example.com/b",
  ])("drops unsafe suggestion %s", async (reply) => {
    const result = await runSuggestion(
      undefined,
      { threadGoal: "检查 https://example.com/a" },
      reply,
    );
    expect(result.suggestion).toBe("");
  });

  it.each(["跑一下单测", "把文档链接发我", "检查[方案](https://example.com/a)"])(
    "keeps %s",
    async (reply) => {
      const result = await runSuggestion(
        undefined,
        { threadGoal: "检查 https://example.com/a" },
        reply,
      );
      expect(result.suggestion).toBe(reply);
    },
  );

  it("builds a strict next-message prompt and omits optional sections when absent", async () => {
    const { suggestion, prompt } = await runSuggestion({ enforcesOutputSchema: true });
    expect(suggestion).toBe("Run the targeted tests");
    expect(prompt).toContain("Only output a suggestion when");
    expect(prompt).toContain("already proceeding automatically or waiting on background work");
    expect(prompt).toContain("Never output generic filler acknowledgments");
    expect(prompt).toContain("Never invent file names, PR numbers, entities");
    expect(prompt).toContain("under 20 words");
    expect(prompt).toContain("attachments, images, or files");
    expect(prompt).toContain("return an empty string");
    expect(prompt).toContain("<conversation>");
    expect(prompt).not.toContain("<user_context>");
    expect(prompt).not.toContain("<user_style_samples>");
    expect(prompt).not.toContain("<thread_goal>");
    expect(prompt).not.toContain("<workspace_state>");
    expect(prompt).not.toContain("<turn_summary>");
    expect(prompt).not.toContain("When <thread_goal> is provided");
    expect(prompt).not.toContain("When <workspace_state> is provided");
    expect(prompt).not.toContain('Return only a JSON object with a single "suggestion"');
  });

  it("injects <user_context> with boundary guidance when workspaceContext is provided and omits blank values", async () => {
    const withContext = await runSuggestion(
      { enforcesOutputSchema: true },
      {
        workspaceContext:
          "沟通与边界: 禁止未经确认自动合 PR；禁止代发飞书消息\n等你拍板: 确认发布窗口",
        userStyleSamples: ["按方案 A 改"],
        turnSummary: "Thread: Fix build script",
      },
    );
    const contextIndex = withContext.prompt.indexOf("<user_context>");
    const styleIndex = withContext.prompt.indexOf("<user_style_samples>");
    const summaryIndex = withContext.prompt.indexOf("<turn_summary>");
    const conversationIndex = withContext.prompt.indexOf("<conversation>");
    expect(contextIndex).toBeGreaterThan(-1);
    expect(styleIndex).toBeGreaterThan(contextIndex);
    expect(summaryIndex).toBeGreaterThan(styleIndex);
    expect(conversationIndex).toBeGreaterThan(summaryIndex);
    expect(withContext.prompt).toContain("never suggest actions that violate those boundaries");
    expect(withContext.prompt).toContain("禁止未经确认自动合 PR");
    expect(withContext.prompt).toContain("等你拍板: 确认发布窗口");

    const withBlank = await runSuggestion(
      { enforcesOutputSchema: true },
      { workspaceContext: "   \n  " },
    );
    expect(withBlank.prompt).not.toContain("<user_context>");
    expect(withBlank.prompt).not.toContain("When <user_context> is provided");
  });

  it("assembles separate user style samples and one-line turn summary sections when provided", async () => {
    const { prompt } = await runSuggestion(
      { enforcesOutputSchema: true },
      {
        userStyleSamples: ["按方案 A 改", "  ", "跑下单测"],
        turnSummary: "Thread: Fix build script | PR #88 (open) | Latest run: edited 2 files",
      },
    );
    const styleIndex = prompt.indexOf("<user_style_samples>");
    const summaryIndex = prompt.indexOf("<turn_summary>");
    const conversationIndex = prompt.indexOf("<conversation>");
    expect(styleIndex).toBeGreaterThan(-1);
    expect(summaryIndex).toBeGreaterThan(styleIndex);
    expect(conversationIndex).toBeGreaterThan(summaryIndex);
    expect(prompt).toContain(JSON.stringify(["按方案 A 改", "跑下单测"]));
    expect(prompt).toContain(
      "Thread: Fix build script | PR #88 (open) | Latest run: edited 2 files",
    );
  });

  it("injects <thread_goal> and <workspace_state> with instructions and omits blank values", async () => {
    const { prompt } = await runSuggestion(
      { enforcesOutputSchema: true },
      {
        workspaceContext: "沟通与边界: 禁止未经确认自动合 PR",
        userStyleSamples: ["跑下单测"],
        threadGoal: "重构 prompt suggestion 上下文窗口并接入实时 Git 状态感知",
        workspaceState:
          "Git: branch feat/prompt-ctx (+1), 1 staged, 2 unstaged | files: ProviderSessionManager.ts | last command failed",
        turnSummary:
          "Thread: Prompt context | Latest run: ran 1 cmd (1 failed) | Prior recent: edited 2 files",
      },
    );
    const contextIndex = prompt.indexOf("\n<user_context>\n");
    const styleIndex = prompt.indexOf("\n<user_style_samples>\n");
    const goalIndex = prompt.indexOf("\n<thread_goal>\n");
    const stateIndex = prompt.indexOf("\n<workspace_state>\n");
    const summaryIndex = prompt.indexOf("\n<turn_summary>\n");
    const conversationIndex = prompt.indexOf("\n<conversation>\n");
    expect(contextIndex).toBeGreaterThan(-1);
    expect(styleIndex).toBeGreaterThan(contextIndex);
    expect(goalIndex).toBeGreaterThan(styleIndex);
    expect(stateIndex).toBeGreaterThan(goalIndex);
    expect(summaryIndex).toBeGreaterThan(stateIndex);
    expect(conversationIndex).toBeGreaterThan(summaryIndex);
    expect(prompt).toContain(
      "Prioritize combining the latest assistant reply with unresolved tasks",
    );
    expect(prompt).toContain("When <thread_goal> is provided");
    expect(prompt).toContain("When <workspace_state> is provided");
    expect(prompt).toContain("重构 prompt suggestion 上下文窗口并接入实时 Git 状态感知");
    expect(prompt).toContain("Git: branch feat/prompt-ctx (+1)");
    expect(prompt).toContain("last command failed");

    const withBlank = await runSuggestion(
      { enforcesOutputSchema: true },
      { threadGoal: "  \n ", workspaceState: "   " },
    );
    expect(withBlank.prompt).not.toContain("<thread_goal>");
    expect(withBlank.prompt).not.toContain("<workspace_state>");
    expect(withBlank.prompt).not.toContain("When <thread_goal> is provided");
    expect(withBlank.prompt).not.toContain("When <workspace_state> is provided");
  });

  it("asks prompt-only runners for the JSON object shape", async () => {
    const { prompt } = await runSuggestion();
    expect(prompt).toContain('Return only a JSON object with a single "suggestion"');
  });
});
