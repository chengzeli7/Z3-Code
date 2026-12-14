import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { mFallback } from "gt-react";
import { isValidElement, type ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "~/i18n/messages";
import { describeComposerEffort } from "./ComposerModelEffort";
import {
  formatReasoningOptionLabel,
  formatReasoningOptionName,
  modelOptionName,
  modelOptionValueLabel,
} from "./modelOptionLabels";

const CHINESE_TRANSLATIONS: Readonly<Record<string, string>> = {
  Reasoning: "推理",
  "Reasoning effort": "推理强度",
  "Service Tier": "服务档位",
  "Cyber Access": "网络安全访问",
  Standard: "标准",
  Fast: "快速",
  Ultrafast: "极速",
  Low: "低",
  Medium: "中",
  High: "高",
  "Extra High": "极高",
  Max: "最大",
  Ultra: "极限",
};

const zhResolve = ((message, values) => {
  const english = String(mFallback(message, values));
  return CHINESE_TRANSLATIONS[english] ?? english;
}) as MessageResolver;

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

describe("modelOptionLabels", () => {
  const codexReasoning: ProviderOptionDescriptor = {
    id: "reasoningEffort",
    label: "Reasoning",
    type: "select",
    options: [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
      { id: "xhigh", label: "Extra High" },
      { id: "max", label: "Max" },
      { id: "ultra", label: "Ultra" },
      { id: "persistent", label: "persistent" },
    ],
  };

  const antigravityThinking: ProviderOptionDescriptor = {
    id: "thought_level",
    label: "Thinking Level",
    type: "select",
    role: "reasoning",
    options: [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
      { id: "xhigh", label: "Extra" },
    ],
  };

  const serviceTier: ProviderOptionDescriptor = {
    id: "serviceTier",
    label: "Service Tier",
    type: "select",
    options: [
      { id: "default", label: "Standard" },
      { id: "fast", label: "Fast" },
      { id: "ultrafast", label: "Ultrafast" },
    ],
  };

  it("keeps reasoning headings and option values in consistent English even under Chinese locale", () => {
    expect(modelOptionName(codexReasoning, zhResolve)).toBe("Reasoning");
    expect(modelOptionName(antigravityThinking, zhResolve)).toBe("Thinking Level");
    expect(formatReasoningOptionName("thought_level")).toBe("Thinking Level");
    expect(formatReasoningOptionName("reasoning_effort")).toBe("Reasoning Effort");

    expect(
      codexReasoning.options.map((option) =>
        modelOptionValueLabel(codexReasoning, option.label, zhResolve),
      ),
    ).toEqual(["Low", "Medium", "High", "Extra High", "Max", "Ultra", "Persistent"]);

    expect(
      antigravityThinking.options.map((option) =>
        modelOptionValueLabel(antigravityThinking, option.label, zhResolve),
      ),
    ).toEqual(["Low", "Medium", "High", "Extra High"]);

    expect(formatReasoningOptionLabel("ultrathink")).toBe("Ultrathink");
    expect(formatReasoningOptionLabel("auto")).toBe("Auto");
    expect(formatReasoningOptionLabel("default")).toBe("Default");
    expect(formatReasoningOptionLabel("deep_think")).toBe("Deep Think");
  });

  it("keeps non-reasoning option labels localized in Chinese", () => {
    expect(modelOptionName(serviceTier, zhResolve)).toBe("服务档位");
    expect(modelOptionValueLabel(serviceTier, "Standard", zhResolve)).toBe("标准");
    expect(modelOptionValueLabel(serviceTier, "Fast", zhResolve)).toBe("快速");
    expect(modelOptionValueLabel(serviceTier, "Ultrafast", zhResolve)).toBe("极速");
  });

  it("renders English effort suffixes on the composer model trigger under Chinese locale", () => {
    const models: ReadonlyArray<ServerProviderModel> = [
      {
        slug: "gemini-4-neon",
        name: "Gemini 4 Neon",
        isCustom: false,
        capabilities: createModelCapabilities({ optionDescriptors: [antigravityThinking] }),
      },
      {
        slug: "gpt-6.3-astra",
        name: "GPT-6.3 Astra",
        isCustom: false,
        capabilities: createModelCapabilities({ optionDescriptors: [codexReasoning] }),
      },
      {
        slug: "claude-thinking-toggle",
        name: "Claude Toggle",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            { id: "thinking", label: "Thinking", type: "boolean", currentValue: true },
          ],
        }),
      },
    ];

    const geminiExtra = describeComposerEffort(
      {
        provider: ProviderDriverKind.make("antigravity"),
        instanceId: ProviderInstanceId.make("antigravity"),
        models,
        model: "gemini-4-neon",
        modelOptions: [{ id: "thought_level", value: "xhigh" }],
        onModelOptionsChange: () => undefined,
      },
      "label",
      "sm",
      zhResolve,
    );
    expect(extractText(geminiExtra.suffix)).toBe("Extra High");
    expect(geminiExtra.detail).toBe("Extra High");

    const codexPersistent = describeComposerEffort(
      {
        provider: ProviderDriverKind.make("codex"),
        instanceId: ProviderInstanceId.make("codex"),
        models,
        model: "gpt-6.3-astra",
        modelOptions: [{ id: "reasoningEffort", value: "persistent" }],
        onModelOptionsChange: () => undefined,
      },
      "label",
      "sm",
      zhResolve,
    );
    expect(extractText(codexPersistent.suffix)).toBe("Persistent");
    expect(codexPersistent.detail).toBe("Persistent");

    const claudeToggle = describeComposerEffort(
      {
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: ProviderInstanceId.make("claudeAgent"),
        models,
        model: "claude-thinking-toggle",
        modelOptions: [{ id: "thinking", value: true }],
        onModelOptionsChange: () => undefined,
      },
      "label",
      "sm",
      zhResolve,
    );
    expect(extractText(claudeToggle.suffix)).toBe("Thinking On");
  });
});
