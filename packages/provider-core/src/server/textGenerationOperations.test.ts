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
  const runSuggestion = (options?: { readonly enforcesOutputSchema?: boolean }) => {
    let prompt = "";
    const textGeneration = fromRunner(
      "test",
      (request) => {
        prompt = request.prompt;
        return decodeJsonReply(request, "test", '{"suggestion":"  Run the targeted tests  "}');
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
    }).pipe(
      Effect.map((suggestion) => ({ suggestion, prompt })),
      Effect.runPromise,
    );
  };

  it("builds a concise next-message prompt with language, anti-repeat, and quoted data rules", async () => {
    const { suggestion, prompt } = await runSuggestion({ enforcesOutputSchema: true });
    expect(suggestion).toBe("Run the targeted tests");
    expect(prompt).toContain("Match the user's language");
    expect(prompt).toContain("under 20 words");
    expect(prompt).toContain("attachments, images, or files");
    expect(prompt).toContain("return an empty string");
    expect(prompt).toContain("<conversation>");
    expect(prompt).not.toContain('Return only a JSON object with a single "suggestion"');
  });

  it("asks prompt-only runners for the JSON object shape", async () => {
    const { prompt } = await runSuggestion();
    expect(prompt).toContain('Return only a JSON object with a single "suggestion"');
  });
});
