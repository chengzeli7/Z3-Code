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
      readonly userStyleSamples?: ReadonlyArray<string>;
      readonly turnSummary?: string;
    },
  ) => {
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
      ...extra,
    }).pipe(
      Effect.map((suggestion) => ({ suggestion, prompt })),
      Effect.runPromise,
    );
  };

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
    expect(prompt).not.toContain("<user_style_samples>");
    expect(prompt).not.toContain("<turn_summary>");
    expect(prompt).not.toContain('Return only a JSON object with a single "suggestion"');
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

  it("asks prompt-only runners for the JSON object shape", async () => {
    const { prompt } = await runSuggestion();
    expect(prompt).toContain('Return only a JSON object with a single "suggestion"');
  });
});
