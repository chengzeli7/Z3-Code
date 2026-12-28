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
    options?: { readonly enforcesOutputSchema?: boolean; readonly supportsSystemPrompt?: boolean },
    extra?: {
      readonly userStyleSamples?: ReadonlyArray<string>;
      readonly workspaceState?: string;
    },
    reply = "  Run the targeted tests  ",
  ) => {
    let prompt = "";
    let system: string | undefined;
    const textGeneration = fromRunner(
      "test",
      (request) => {
        prompt = request.prompt;
        system = request.system;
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
      Effect.map((suggestion) => ({ suggestion, prompt, system })),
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
      { userStyleSamples: ["检查 https://example.com/a"] },
      reply,
    );
    expect(result.suggestion).toBe("");
  });

  it.each(["跑一下单测", "把文档链接发我"])("keeps %s", async (reply) => {
    const result = await runSuggestion(
      undefined,
      { userStyleSamples: ["检查 https://example.com/a"] },
      reply,
    );
    expect(result.suggestion).toBe(reply);
  });

  it("isolates five fixed rules from conversation, recent style, and optional Git state", async () => {
    const options = { supportsSystemPrompt: true };
    const { suggestion, system, prompt } = await runSuggestion(options, {
      userStyleSamples: ["old", "A", "B", "C", "D", "E", "  ", "跑下单测"],
      workspaceState: "Git: branch main (clean)",
    });
    expect(suggestion).toBe("Run the targeted tests");
    expect(system!.split("\n")).toHaveLength(6);
    expect(system).toContain("4–12");
    expect(system).toContain("空字符串");
    expect(system).toContain("JSON");
    expect(system).not.toContain("跑下单测");
    expect(prompt).toContain('<user_style_samples>\n["A","B","C","D","E","跑下单测"]');
    expect(prompt).toContain("<workspace_state>\nGit: branch main (clean)");
    expect(prompt).toContain("<conversation>");
    expect(prompt).not.toContain("JSON");
    const minimal = await runSuggestion(options);
    expect(minimal.system).toBe(system);
    expect(minimal.prompt.startsWith("<conversation>")).toBe(true);
    const enforced = await runSuggestion({ ...options, enforcesOutputSchema: true });
    expect(enforced.system!.split("\n")).toHaveLength(5);
    expect(enforced.system).not.toContain("JSON");
  });

  it("asks prompt-only runners for the JSON object shape", async () => {
    const { prompt } = await runSuggestion();
    expect(prompt).toContain('Return only a JSON object with a single "suggestion"');
  });
});
