import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveOnboardingProviderReadiness } from "./providerReadinessSummary.logic";

function makeProvider(
  id: "claudeAgent" | "codex" | "antigravity",
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(id),
    displayName: id,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const emptySettings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides"> = {
  providerInstances: {},
  projectSettingsOverrides: {},
};

describe("resolveOnboardingProviderReadiness", () => {
  it("classifies ready, installed-unauthenticated (amber), and not-installed (neutral) states", () => {
    const ready = resolveOnboardingProviderReadiness(
      makeProvider("claudeAgent"),
      emptySettings,
      "darwin",
    );
    expect(ready.tone).toBe("ready");
    expect(ready.installed).toBe(true);
    expect(ready.authenticated).toBe(true);

    const needsSignIn = resolveOnboardingProviderReadiness(
      makeProvider("codex", {
        installed: true,
        status: "error",
        auth: { status: "unauthenticated" },
      }),
      emptySettings,
      "darwin",
    );
    expect(needsSignIn.tone).toBe("signIn");
    expect(needsSignIn.installed).toBe(true);
    expect(needsSignIn.authenticated).toBe(false);
    expect(needsSignIn.loginCommand).toBe("codex login");

    const notInstalled = resolveOnboardingProviderReadiness(
      makeProvider("antigravity", {
        installed: false,
        status: "error",
        auth: { status: "unknown" },
      }),
      emptySettings,
      "darwin",
    );
    expect(notInstalled.tone).toBe("install");
    expect(notInstalled.installed).toBe(false);
    expect(notInstalled.loginCommand).toBeNull();
    expect(notInstalled.installCommand).toContain("antigravity.google/cli/install.sh");
  });
});
