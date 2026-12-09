import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  type ClientSettingsPatch,
  type ServerPreviewGitConfigImportResult,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  canPreview: null as unknown,
  previewToken: { tag: "previewGitConfigImport" as const },
  previewGitConfigImport: vi.fn(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      previewGitConfigImport: Object.assign(state.previewToken, {
        permissionAtom: () => state.canPreview,
      }) as never,
    },
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) =>
    command === state.previewToken
      ? state.previewGitConfigImport
      : vi.fn().mockResolvedValue(AsyncResult.success(undefined))) as never,
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { GitConfigImportDialog } from "./GitConfigImportDialog";

const PRIMARY_ENV_ID = EnvironmentId.make("primary");

it("previews whitelisted settings, warns about detected scripts without executing them, and applies selected entries", async () => {
  const previewResult: ServerPreviewGitConfigImportResult = {
    source: "https://github.com/example/z3-config.git",
    sourceKind: "git",
    resolvedRef: "abc1234",
    clientSettingsPath: "client-settings.json",
    clientSettingsPatch: {
      language: "zh",
      inAppNotificationsEnabled: true,
      sendShortcut: "mod-enter",
    },
    importedEntries: [
      { key: "language", category: "display", valuePreview: "zh" },
      { key: "inAppNotificationsEnabled", category: "notifications", valuePreview: "true" },
      { key: "sendShortcut", category: "workbench", valuePreview: "mod-enter" },
    ],
    skippedKeys: ["apiSecretToken"],
    manifest: {
      path: "manifest.json",
      name: "Shared Dev Setup",
      description: "Safe display and mute defaults",
      version: "1.0.0",
      roles: [{ id: "engineer", name: "Engineer" }],
    },
    detectedScripts: ["scripts/bootstrap.sh"],
  };

  state.canPreview = Atom.make(true).pipe(Atom.keepAlive);
  state.previewGitConfigImport.mockReset().mockResolvedValue(AsyncResult.success(previewResult));
  const appliedPatches: Array<ClientSettingsPatch> = [];
  const onOpenChange = vi.fn();

  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <GitConfigImportDialog
        open
        environmentId={PRIMARY_ENV_ID}
        onOpenChange={onOpenChange}
        onApplyPatch={(patch) => appliedPatches.push(patch)}
      />
    </RegistryContext.Provider>,
  );

  const sourceInput = page.getByLabelText("Repository URL or local folder");
  await userEvent.fill(sourceInput, "https://github.com/example/z3-config.git");
  await userEvent.click(page.getByRole("button", { name: "Preview" }));

  await expect
    .element(page.getByText("Scripts detected: not executed automatically"))
    .toBeVisible();
  await expect.element(page.getByText("scripts/bootstrap.sh")).toBeVisible();
  await expect.element(page.getByText("Shared Dev Setup")).toBeVisible();
  await expect.element(page.getByText("Engineer")).toBeVisible();
  await expect.element(page.getByText("Skipped 1 non-whitelisted or invalid field.")).toBeVisible();

  // Deselect one preference before applying.
  await userEvent.click(page.getByRole("checkbox", { name: "sendShortcut" }));
  await userEvent.click(page.getByRole("button", { name: "Apply selected settings" }));

  expect(appliedPatches).toEqual([
    {
      language: "zh",
      inAppNotificationsEnabled: true,
    },
  ]);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});
