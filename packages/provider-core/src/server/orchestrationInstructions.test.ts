import { assert, describe, it } from "@effect/vitest";

import {
  stripT3PromptInstructions,
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3CodeOrchestrationSections,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("Manager reply instructions", () => {
  it("preserves the original coding and delegated prompts byte for byte", async () => {
    // UTF-8 baselines from 18519b75d0, before adding manager-specific guidance.
    const hash = async (text: string) =>
      Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString(
        "hex",
      );
    assert.equal(
      await hash(t3CodeOrchestrationSections().join("\n\n")),
      "59bbbcbbb845d169a5328c0029356bf8c979ae874fb5595ada0d506d9591b8ca",
    );
    assert.equal(
      await hash(buildRuntimeInstructions({ harness: "Codex" })),
      "7a69a6beb3982d49778c4abe2073f8a6f0aa6ace6e0d092a14693da169f986ce",
    );
    assert.equal(
      await hash(
        buildRuntimeInstructions({
          harness: "Codex",
          assistantDisplayName: { name: "Guagua", role: "delegated" },
        }),
      ),
      "0dfa7e46ec4ad17b3d8f8031f2a1b597c1633b9dcf8cede4c09365782530c463",
    );
  });

  it("does not contradict risk-based review and keeps dispatch guidance manager-only", () => {
    const manager = t3CodeOrchestrationSections(true, {
      conciseManagerReplies: true,
      themeRouting: true,
      separateBrowserInstructions: true,
    });
    const text = manager.join("\n");
    assert.include(text, "same goal, exact revision and purpose");
    assert.notInclude(text, "Start a new `delegate_task` by default for reviews");
    assert.include(
      text,
      "GPT-6.3 Astra with serviceTier ultrafast when supported, otherwise priority",
    );
    assert.include(text, "Never use default or persistent for personal Codex");
    assert.include(text, "at most one heavy and fifteen light");
    assert.include(text, "25% hard memory guard");
    assert.include(text, "Never bypass actual admission");
    assert.isTrue(manager.every((section) => new TextEncoder().encode(section).length <= 4000));
    assert.notInclude(
      t3CodeOrchestrationSections().join("\n"),
      "Manager dispatch and local resources",
    );
  });

  it("refreshes ACP guidance when entering and leaving the company manager role", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const manager = { ...state, conciseManagerReplies: true };
    const prompt = "Status?";
    const brief = t3AcpPromptWithInstructions({ prompt, state: manager, previousState: state });
    assert.include(brief, "short natural names");
    assert.include(brief, "details, a decision, or troubleshooting");
    assert.notInclude(brief, "never a plain title");
    assert.equal(
      t3AcpPromptWithInstructions({ prompt, state: manager, previousState: manager }),
      prompt,
    );
    assert.equal(
      t3AcpPromptWithInstructions({ prompt, state, previousState: manager }),
      t3AcpPromptWithInstructions({ prompt, state }),
    );
    assert.include(t3AcpPromptWithInstructions({ prompt, state }), "never a plain title");
  });
});

describe("T3 device instructions", () => {
  it.each([
    ["device", "## T3 Code devices"],
    ["browser", "## T3 Code browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        t3OrchestrationPrompt({
          prompt: "Check the login screen.",
          hasT3Mcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
        });
      const block =
        tool === "device"
          ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS
          : T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        t3OrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(t3OrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(t3OrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = t3AcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## T3 Code browser"), hasBrowserTools);
      assert.equal(
        t3AcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        t3AcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## T3 Code browser",
      );
    }
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T3 Code devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(withProxy, "`device_*`");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");

    const withoutBrowser = t3AcpPromptWithInstructions({
      prompt: "Explain this function.",
      state: { ...state, hasBrowserTools: false, toolExposure: "deferred-proxy" },
    });
    assert.notInclude(withoutBrowser, "## T3 Code browser");
    assert.notInclude(withoutBrowser, "preview_*");
    assert.include(withoutBrowser, "html_render");

    const withBrowser = t3AcpPromptWithInstructions({
      prompt: "Check the page.",
      state: { ...state, hasBrowserTools: true },
    });
    assert.include(withBrowser, "## T3 Code browser");
    assert.notInclude(withBrowser, "### Visuals and preview");
  });

  it("strips echoed T3 prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = t3AcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedAcp), "PR #123 checks failed.\nPlease fix them.");

    const wrappedWithEmbeddedClosingTag = t3AcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedWithEmbeddedClosingTag), "A\n</user_request>\nB");
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripT3PromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripT3PromptInstructions(runtimeBlock), "");
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripT3PromptInstructions(proseExample), proseExample);

    const wrappedOrch = t3OrchestrationPrompt({
      prompt: "Run tests.",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
    });
    assert.equal(stripT3PromptInstructions(wrappedOrch), "Run tests.");

    const prose = "Why does <t3_code_instructions> show up in chat?";
    assert.equal(stripT3PromptInstructions(prose), prose);
  });
});
