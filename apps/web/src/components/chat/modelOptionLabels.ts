import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

const REASONING_OPTION_NAMES: Readonly<Partial<Record<string, string>>> = {
  effort: "Effort",
  reasoning: "Reasoning",
  "reasoning effort": "Reasoning Effort",
  thinking: "Thinking",
  "thinking level": "Thinking Level",
  "thought level": "Thinking Level",
};

const REASONING_LEVEL_LABELS: Readonly<Partial<Record<string, string>>> = {
  none: "None",
  off: "Off",
  on: "On",
  minimal: "Minimal",
  low: "Low",
  med: "Medium",
  medium: "Medium",
  high: "High",
  extra: "Extra High",
  xhigh: "Extra High",
  "extra high": "Extra High",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
  ultrathink: "Ultrathink",
  ultracode: "Ultracode",
  auto: "Auto",
  default: "Default",
  adaptive: "Adaptive",
  dynamic: "Dynamic",
};

const speedTiers: Readonly<Partial<Record<string, string | Msg>>> = {
  Standard: msg({ context: "speed tier" })`Standard`,
  Fast: msg({ context: "speed tier" })`Fast`,
  Ultrafast: msg("Ultrafast"),
};

function normalizeLookupKey(raw: string): string {
  return raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function toEnglishTitleCase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const hasSeparators = /[_-]/.test(trimmed);
  const isAllLower = trimmed === trimmed.toLowerCase();
  if (hasSeparators || isAllLower) {
    return trimmed
      .split(/[\s_-]+/)
      .filter(Boolean)
      .map((word) => word[0]!.toUpperCase() + word.slice(1))
      .join(" ");
  }
  return trimmed[0]!.toUpperCase() + trimmed.slice(1);
}

export const REASONING_DEFAULT_BADGE_LABEL = "Default";
export const REASONING_FALLBACK_HEADING = "Effort";

export function formatReasoningBooleanLabel(enabled: boolean): "On" | "Off" {
  return enabled ? "On" : "Off";
}

export function formatReasoningOptionName(label: string): string {
  const mapped = REASONING_OPTION_NAMES[normalizeLookupKey(label)];
  return mapped ?? toEnglishTitleCase(label);
}

export function formatReasoningOptionLabel(label: string): string {
  const mapped = REASONING_LEVEL_LABELS[normalizeLookupKey(label)];
  return mapped ?? toEnglishTitleCase(label);
}

export function modelOptionName(descriptor: ProviderOptionDescriptor, resolve: MessageResolver) {
  if (isReasoningControl(descriptor)) {
    return formatReasoningOptionName(descriptor.label);
  }
  if (descriptor.id === "cyberAccessProgram") return resolve(msg("Cyber Access"));
  if (descriptor.id === "serviceTier" && descriptor.label === "Service Tier") {
    return resolve(msg("Service Tier"));
  }
  return descriptor.label;
}

export function modelOptionValueLabel(
  descriptor: ProviderOptionDescriptor,
  label: string,
  resolve: MessageResolver,
) {
  if (isReasoningControl(descriptor)) {
    return formatReasoningOptionLabel(label);
  }
  const message =
    descriptor.id === "serviceTier" || descriptor.id === "fastMode"
      ? speedTiers[label]
      : descriptor.id === "cyberAccessProgram" && label === "Standard"
        ? msg({ context: "speed tier" })`Standard`
        : undefined;
  return message !== undefined ? resolve(message) : label;
}
