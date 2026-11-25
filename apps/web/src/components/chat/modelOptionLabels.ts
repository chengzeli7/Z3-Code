import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

const reasoningLevels: Readonly<Partial<Record<string, string>>> = {
  None: msg("None", { $context: "reasoning level" }),
  Minimal: msg("Minimal", { $context: "reasoning level" }),
  Low: msg("Low", { $context: "reasoning level" }),
  Medium: msg("Medium", { $context: "reasoning level" }),
  High: msg("High", { $context: "reasoning level" }),
  "Extra High": msg("Extra High", { $context: "reasoning level" }),
  Max: msg("Max", { $context: "reasoning level" }),
  Ultra: msg("Ultra", { $context: "reasoning level" }),
};

const speedTiers: Readonly<Partial<Record<string, string>>> = {
  Standard: msg("Standard", { $context: "speed tier" }),
  Fast: msg("Fast", { $context: "speed tier" }),
  Ultrafast: msg("Ultrafast"),
};

export function modelOptionName(descriptor: ProviderOptionDescriptor, resolve: MessageResolver) {
  if (isReasoningControl(descriptor) && descriptor.label === "Reasoning") {
    return resolve(msg("Reasoning", { $context: "model option name" }));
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
  const message = isReasoningControl(descriptor)
    ? reasoningLevels[label]
    : descriptor.id === "serviceTier" || descriptor.id === "fastMode"
      ? speedTiers[label]
      : descriptor.id === "cyberAccessProgram" && label === "Standard"
        ? msg("Standard", { $context: "speed tier" })
        : undefined;
  return typeof message === "string" ? resolve(message) : label;
}
