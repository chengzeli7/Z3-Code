import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([
      { browser: false, device: false },
      { browser: true, device: false },
      { browser: false, device: true },
      { browser: true, device: true },
    ])("keeps every entry within Codex's per-entry cap with tools %j", (availability) => {
      const context = buildCodexAdditionalContext(runtime, availability);

      for (const [key, entry] of Object.entries(context)) {
        // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
        const bytes = Buffer.byteLength(entry.value, "utf8");
        const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
        NodeAssert.ok(
          bytes <= limit,
          `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
        );
      }
    });

    it("prunes disabled tool sections and avoids duplicating browser preview instructions", () => {
      const noTools = buildCodexAdditionalContext(runtime, { browser: false, device: false });
      const noToolsText = Object.values(noTools)
        .map((entry) => entry.value)
        .join("\n");
      NodeAssert.equal(noTools.t3_code_tools, undefined);
      NodeAssert.ok(!noToolsText.includes("preview_*"));
      NodeAssert.ok(!noToolsText.includes("## T3 Code browser"));
      NodeAssert.ok(!noToolsText.includes("## T3 Code devices"));
      NodeAssert.ok(noToolsText.includes("html_render"));

      const browserOnly = buildCodexAdditionalContext(runtime, { browser: true, device: false });
      const orchestrationText = Object.entries(browserOnly)
        .filter(([key]) => key.startsWith("t3_code_orchestration_"))
        .map(([, entry]) => entry.value)
        .join("\n");
      NodeAssert.ok(!orchestrationText.includes("preview_*"));
      NodeAssert.ok(browserOnly.t3_code_tools?.value.includes("## T3 Code browser"));
      NodeAssert.ok(browserOnly.t3_code_tools?.value.includes("preview_status"));
      NodeAssert.ok(!browserOnly.t3_code_tools?.value.includes("## T3 Code devices"));

      const deviceOnly = buildCodexAdditionalContext(runtime, { browser: false, device: true });
      NodeAssert.ok(!deviceOnly.t3_code_tools?.value.includes("## T3 Code browser"));
      NodeAssert.ok(deviceOnly.t3_code_tools?.value.includes("## T3 Code devices"));
    });
  });
});
