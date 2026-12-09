import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  extractSafeClientSettings,
  inspectConfigDirectoryReadOnly,
  isExecutableScriptPath,
  isRemoteGitSource,
  parseManifestMetadata,
} from "./GitConfigImport.ts";

describe("GitConfigImport", () => {
  it("extracts only whitelisted safe client settings and skips unknown or invalid fields", () => {
    const result = extractSafeClientSettings({
      language: "zh",
      notificationMode: "notifications",
      inAppNotificationsEnabled: true,
      mutedThreadKeys: ["env-a:thread-1"],
      mutedScheduledTaskKeys: ["env-a:task-1"],
      sendShortcut: "mod-enter",
      chatWidth: "wide",
      // Non-whitelisted or unsafe fields must be skipped.
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      browserProfiles: [{ id: "p1", name: "Work" }],
      apiSecretToken: "should-never-import",
      // Invalid value for a whitelisted field must be skipped rather than failing.
      fontSizeInterface: 999,
    });

    expect(result.patch).toEqual({
      language: "zh",
      notificationMode: "notifications",
      inAppNotificationsEnabled: true,
      mutedThreadKeys: ["env-a:thread-1"],
      mutedScheduledTaskKeys: ["env-a:task-1"],
      sendShortcut: "mod-enter",
      chatWidth: "wide",
    });
    expect(result.entries.map((entry) => entry.key)).toEqual([
      "language",
      "notificationMode",
      "inAppNotificationsEnabled",
      "mutedThreadKeys",
      "mutedScheduledTaskKeys",
      "sendShortcut",
      "chatWidth",
    ]);
    expect(result.skippedKeys).toEqual([
      "onboardingCompletedAt",
      "browserProfiles",
      "apiSecretToken",
      "fontSizeInterface",
    ]);
  });

  it("parses manifest metadata and role definitions safely", () => {
    const manifest = parseManifestMetadata("manifest.json", {
      name: "Starter Team Config",
      version: "1.2.0",
      description: "Shared safe UI defaults",
      roles: [{ id: "frontend", name: "Frontend", description: "Web UI profile" }, "Reviewer"],
    });

    expect(manifest).toEqual({
      path: "manifest.json",
      name: "Starter Team Config",
      version: "1.2.0",
      description: "Shared safe UI defaults",
      roles: [
        { id: "frontend", name: "Frontend", description: "Web UI profile" },
        { name: "Reviewer" },
      ],
    });
  });

  it("identifies executable script extensions and rejects git flag injection sources", () => {
    expect(isExecutableScriptPath("scripts/bootstrap.sh")).toBe(true);
    expect(isExecutableScriptPath("Makefile")).toBe(true);
    expect(isExecutableScriptPath("setup.py")).toBe(true);
    expect(isExecutableScriptPath("client-settings.json")).toBe(false);
    expect(isExecutableScriptPath("run-me", true)).toBe(true);

    expect(isRemoteGitSource("https://github.com/example/z3-config.git")).toBe(true);
    expect(isRemoteGitSource("git@github.com:example/z3-config.git")).toBe(true);
    expect(isRemoteGitSource("--upload-pack=sh")).toBe(false);
    expect(isRemoteGitSource("/tmp/local-folder")).toBe(false);
  });

  it("inspects a local config directory read-only, detects scripts, and never executes them", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "z3-git-config-test-"));
    const markerFile = NodePath.join(dir, "SHOULD_NOT_EXIST");
    try {
      await NodeFSP.writeFile(
        NodePath.join(dir, "client-settings.json"),
        JSON.stringify({
          language: "zh",
          inAppNotificationsEnabled: false,
          mutedThreadKeys: ["primary:thread-1"],
          arbitrarySecret: "do-not-import",
        }),
      );
      await NodeFSP.writeFile(
        NodePath.join(dir, "manifest.json"),
        JSON.stringify({
          name: "Personal Sync",
          version: "1.0.0",
          roles: [{ id: "dev", name: "Developer" }],
        }),
      );
      await NodeFSP.mkdir(NodePath.join(dir, "scripts"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(dir, "scripts", "install.sh"),
        `#!/bin/sh\ntouch "${markerFile}"\n`,
        { mode: 0o755 },
      );

      const preview = await inspectConfigDirectoryReadOnly(dir, {
        source: dir,
        sourceKind: "local",
        resolvedRef: null,
      });

      expect(preview.clientSettingsPath).toBe("client-settings.json");
      expect(preview.clientSettingsPatch).toEqual({
        language: "zh",
        inAppNotificationsEnabled: false,
        mutedThreadKeys: ["primary:thread-1"],
      });
      expect(preview.skippedKeys).toEqual(["arbitrarySecret"]);
      expect(preview.manifest?.name).toBe("Personal Sync");
      expect(preview.manifest?.roles).toEqual([{ id: "dev", name: "Developer" }]);
      expect(preview.detectedScripts).toEqual(["scripts/install.sh"]);

      // Guardrail proof: the script must never have been executed.
      const markerExists = await NodeFSP.stat(markerFile).then(
        () => true,
        () => false,
      );
      expect(markerExists).toBe(false);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});
