import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

const reasoningLevels: Readonly<Partial<Record<string, string | Msg>>> = {
  None: msg({ context: "reasoning level" })`None`,
  Minimal: msg({ context: "reasoning level" })`Minimal`,
  Low: msg({ context: "reasoning level" })`Low`,
  Medium: msg({ context: "reasoning level" })`Medium`,
  High: msg({ context: "reasoning level" })`High`,
  "Extra High": msg({ context: "reasoning level" })`Extra High`,
  Max: msg({ context: "reasoning level" })`Max`,
  Ultra: msg({ context: "reasoning level" })`Ultra`,
};

const speedTiers: Readonly<Partial<Record<string, string | Msg>>> = {
  Standard: msg({ context: "speed tier" })`Standard`,
  Fast: msg({ context: "speed tier" })`Fast`,
  Ultrafast: msg("Ultrafast"),
};

export function modelOptionName(descriptor: ProviderOptionDescriptor, resolve: MessageResolver) {
  if (isReasoningControl(descriptor) && descriptor.label === "Reasoning") {
    return resolve(msg({ context: "model option name" })`Reasoning`);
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
        ? msg({ context: "speed tier" })`Standard`
        : undefined;
  return message !== undefined ? resolve(message) : label;
}
