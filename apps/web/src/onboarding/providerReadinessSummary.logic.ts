import type {
  ExecutionEnvironmentPlatformOs,
  ServerProvider,
  ServerSettings,
} from "@t3tools/contracts";
import { vendorCliInstallCommand } from "@t3tools/shared/vendorCliInstall";

import { resolveOnboardingProviderLoginCommand } from "./providerReadiness.logic";
import { isFirstClassAgentDriver, welcomeAgentState } from "./welcomePage.logic";

export type OnboardingReadinessTone =
  | "ready"
  | "signIn"
  | "install"
  | "checking"
  | "disabled"
  | "attention";

export interface OnboardingProviderReadiness {
  readonly tone: OnboardingReadinessTone;
  readonly installed: boolean;
  readonly authenticated: boolean;
  readonly loginCommand: string | null;
  readonly installCommand: string | null;
}

type ReadinessSettings = Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;

export function resolveOnboardingProviderReadiness(
  provider: ServerProvider,
  settings: ReadinessSettings | null | undefined,
  platform: ExecutionEnvironmentPlatformOs,
): OnboardingProviderReadiness {
  const state = welcomeAgentState(provider, settings);
  const authenticated = provider.auth.status === "authenticated";
  const loginCommand =
    provider.installed && settings
      ? resolveOnboardingProviderLoginCommand(provider, settings as ServerSettings, platform)
      : null;
  const installCommand =
    !provider.installed && isFirstClassAgentDriver(provider.driver)
      ? vendorCliInstallCommand(provider.driver, platform)
      : null;

  let tone: OnboardingReadinessTone;
  if (state === "ready") {
    tone = "ready";
  } else if (state === "checking") {
    tone = "checking";
  } else if (!provider.installed || state === "install") {
    tone = "install";
  } else if (state === "disabled") {
    tone = "disabled";
  } else if (
    state === "signIn" ||
    provider.auth.status === "unauthenticated" ||
    (state === "attention" && !authenticated)
  ) {
    tone = "signIn";
  } else {
    tone = "attention";
  }

  return {
    tone,
    installed: provider.installed,
    authenticated,
    loginCommand,
    installCommand,
  };
}
