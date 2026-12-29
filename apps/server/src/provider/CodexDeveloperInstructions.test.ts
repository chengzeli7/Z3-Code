import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  it("only relaxes references for the opted-in manager, even with the same display name", () => {
    const model = "custom-model";
    const ordinary = buildCodexAdditionalContext({ model });
    const manager = buildCodexAdditionalContext({
      model,
      assistantDisplayName: { role: "manager", name: "Guagua", conciseReplies: true },
    });
    const coordinator = buildCodexAdditionalContext({
      model,
      assistantDisplayName: {
        role: "manager",
        name: "",
        backgroundCoordinator: true,
        conciseReplies: true,
      },
    });
    NodeAssert.match(coordinator.t3_code_runtime!.value, /Set title .*Start task .*@pipeline/);
    NodeAssert.ok(
      Buffer.byteLength(coordinator.t3_code_runtime!.value) <=
        CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
    );
    NodeAssert.doesNotMatch(manager.t3_code_runtime!.value, /@pipeline/);
    const section = "t3_code_orchestration_02";
    NodeAssert.match(manager[section]!.value, /short natural names/);
    NodeAssert.doesNotMatch(manager[section]!.value, /never a plain title/);
    NodeAssert.match(manager.t3_code_runtime!.value, /omit file paths and source symbols/);
    NodeAssert.match(manager.t3_code_runtime!.value, /technical reports and deliverables/);
    NodeAssert.match(manager.t3_code_runtime!.value, /Link every other file you cite or produce/);
    const child = buildCodexAdditionalContext({
      model,
      assistantDisplayName: { role: "delegated", name: "Guagua", conciseReplies: true },
    });
    NodeAssert.deepEqual(
      child,
      buildCodexAdditionalContext({
        model,
        assistantDisplayName: { role: "delegated", name: "Guagua" },
      }),
    );
    for (const entry of Object.values(manager)) {
      NodeAssert.ok(Buffer.byteLength(entry.value) <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES);
    }
    for (const role of ["manager", "delegated"] as const) {
      const other = buildCodexAdditionalContext({
        model,
        assistantDisplayName: { role, name: "Guagua" },
      });
      NodeAssert.deepEqual(other[section], ordinary[section]);
      NodeAssert.match(other.t3_code_runtime!.value, /Link every other file you cite or produce/);
    }
  });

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
