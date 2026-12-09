import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  ClientSettingsPatch,
  EnvironmentId,
  ServerPreviewGitConfigImportResult,
} from "@t3tools/contracts";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { FolderGit2Icon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { m } from "~/i18n/messages";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  buildSelectedGitConfigPatch,
  GIT_CONFIG_CATEGORY_LABELS,
  groupGitConfigImportEntries,
} from "./gitConfigImport.logic";

export function GitConfigImportDialog({
  open,
  environmentId,
  onOpenChange,
  onApplyPatch,
}: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onApplyPatch: (patch: ClientSettingsPatch) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canPreview = useAtomValue(
    serverEnvironment.previewGitConfigImport.permissionAtom(environmentId ?? null),
  );
  const previewCommand = useAtomCommand(serverEnvironment.previewGitConfigImport, {
    reportFailure: false,
  });

  const [source, setSource] = useState("");
  const [branch, setBranch] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ServerPreviewGitConfigImportResult | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());

  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange(nextOpen);
    if (!nextOpen) {
      setError(null);
      setIsLoading(false);
    }
  };

  const runPreview = async () => {
    const trimmedSource = source.trim();
    if (!trimmedSource || environmentId === null || !canPreview || isLoading) return;
    setIsLoading(true);
    setError(null);
    const trimmedBranch = branch.trim();
    const result = await previewCommand({
      environmentId,
      input: {
        source: trimmedSource,
        ...(trimmedBranch.length > 0 ? { branch: trimmedBranch } : {}),
      },
    });
    setIsLoading(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        setError(
          cause instanceof Error
            ? (thrownErrorMessage(cause, m) ?? cause.message)
            : gt`Could not preview configuration from this repository.`,
        );
      }
      return;
    }
    setPreview(result.value);
    setSelectedKeys(new Set(result.value.importedEntries.map((entry) => entry.key)));
  };

  const toggleKey = (key: string, checked: boolean) => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const applySelected = () => {
    if (preview === null) return;
    const patch = buildSelectedGitConfigPatch(preview, selectedKeys);
    const count = Object.keys(patch).length;
    if (count === 0) return;
    onApplyPatch(patch);
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Configuration imported`,
        description: gt`${plural(
          { count },
          {
            one: part`Applied ${{ count }} preference from the repository.`,
            other: part`Applied ${{ count }} preferences from the repository.`,
          },
        )}`,
      }),
    );
    handleOpenChange(false);
  };

  const groupedEntries = preview ? groupGitConfigImportEntries(preview.importedEntries) : [];
  const selectedCount = preview
    ? preview.importedEntries.filter((entry) => selectedKeys.has(entry.key)).length
    : 0;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Import config from Git repository</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Inspect safe UI and notification preferences from a Git repository or local folder
              before applying them. Repository scripts are never executed automatically.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            <form
              className="space-y-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                void runPreview();
              }}
            >
              <div className="space-y-1.5">
                <label
                  htmlFor="git-config-import-source"
                  className="block text-xs font-medium text-foreground"
                >
                  <T>Repository URL or local folder</T>
                </label>
                <Input
                  id="git-config-import-source"
                  size="sm"
                  value={source}
                  disabled={isLoading || environmentId === null}
                  placeholder={gt`https://github.com/you/z3-config.git or ~/z3-config`}
                  onChange={(event) => setSource(event.target.value)}
                />
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <label
                    htmlFor="git-config-import-branch"
                    className="block text-xs font-medium text-muted-foreground"
                  >
                    <T>Branch (optional)</T>
                  </label>
                  <Input
                    id="git-config-import-branch"
                    size="sm"
                    value={branch}
                    disabled={isLoading || environmentId === null}
                    placeholder={gt`Default branch`}
                    onChange={(event) => setBranch(event.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={
                    isLoading || environmentId === null || !canPreview || source.trim().length === 0
                  }
                >
                  {isLoading ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <FolderGit2Icon className="size-3.5" />
                  )}
                  {isLoading ? gt`Inspecting…` : gt`Preview`}
                </Button>
              </div>
            </form>

            {error ? (
              <Alert variant="error" size="compact">
                <AlertTitle>
                  <T>Could not inspect source</T>
                </AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}

            {preview ? (
              <div className="space-y-3">
                {preview.detectedScripts.length > 0 ? (
                  <Alert variant="warning" size="compact">
                    <ShieldAlertIcon />
                    <AlertTitle>
                      <T>Scripts detected: not executed automatically</T>
                    </AlertTitle>
                    <AlertDescription>
                      <p>
                        <T>
                          Z3 Code never runs scripts from imported repositories. Review these files
                          manually if you need them:
                        </T>
                      </p>
                      <ul className="mt-1 space-y-0.5 font-mono text-2xs">
                        {preview.detectedScripts.slice(0, 8).map((scriptPath) => (
                          <li key={scriptPath} className="truncate">
                            {scriptPath}
                          </li>
                        ))}
                        {preview.detectedScripts.length > 8 ? (
                          <li className="font-sans text-muted-foreground">
                            {gt`+${{ count: preview.detectedScripts.length - 8 }} more`}
                          </li>
                        ) : null}
                      </ul>
                    </AlertDescription>
                  </Alert>
                ) : null}

                {preview.manifest ? (
                  <div className="rounded-lg border border-border/70 bg-muted/25 p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">
                        {preview.manifest.name ?? preview.manifest.path}
                      </span>
                      {preview.manifest.version ? (
                        <Badge variant="outline" size="sm">
                          {preview.manifest.version}
                        </Badge>
                      ) : null}
                      {preview.resolvedRef ? (
                        <Badge variant="secondary" size="sm">
                          {preview.resolvedRef}
                        </Badge>
                      ) : null}
                    </div>
                    {preview.manifest.description ? (
                      <p className="mt-1 text-muted-foreground">{preview.manifest.description}</p>
                    ) : null}
                    {preview.manifest.roles.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {preview.manifest.roles.map((role) => (
                          <Badge key={role.id ?? role.name} variant="secondary" size="sm">
                            {role.name}
                          </Badge>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {groupedEntries.length > 0 ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {preview.clientSettingsPath ? (
                          <T>
                            Safe preferences from <Var>{preview.clientSettingsPath}</Var>
                          </T>
                        ) : (
                          <T>Safe preferences ready to import</T>
                        )}
                      </span>
                      <span>
                        {gt`${{ selected: selectedCount }} / ${{ total: preview.importedEntries.length }} selected`}
                      </span>
                    </div>
                    <div className="max-h-56 space-y-3 overflow-y-auto rounded-lg border border-border/70 p-3">
                      {groupedEntries.map((group) => (
                        <div key={group.category} className="space-y-1.5">
                          <div className="text-2xs font-medium text-muted-foreground">
                            {messages(GIT_CONFIG_CATEGORY_LABELS[group.category])}
                          </div>
                          <div className="space-y-1">
                            {group.entries.map((entry) => {
                              const checkboxId = `git-config-entry-${entry.key}`;
                              return (
                                <label
                                  key={entry.key}
                                  htmlFor={checkboxId}
                                  className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-1.5 py-1 text-xs hover:bg-muted/40"
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <Checkbox
                                      id={checkboxId}
                                      aria-label={entry.key}
                                      checked={selectedKeys.has(entry.key)}
                                      onCheckedChange={(checked) =>
                                        toggleKey(entry.key, Boolean(checked))
                                      }
                                    />
                                    <span className="truncate font-mono text-foreground">
                                      {entry.key}
                                    </span>
                                  </span>
                                  <span className="max-w-44 shrink-0 truncate font-mono text-2xs text-muted-foreground">
                                    {entry.valuePreview}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-border/70 bg-muted/20 p-3 text-xs text-muted-foreground">
                    <T>
                      No supported whitelisted settings were found in this source. Add a
                      client-settings.json file with safe display, notification, or workbench
                      preferences.
                    </T>
                  </div>
                )}

                {preview.skippedKeys.length > 0 ? (
                  <p className="text-2xs text-muted-foreground">
                    {gt`${plural(
                      { count: preview.skippedKeys.length },
                      {
                        one: part`Skipped ${{ count: preview.skippedKeys.length }} non-whitelisted or invalid field.`,
                        other: part`Skipped ${{ count: preview.skippedKeys.length }} non-whitelisted or invalid fields.`,
                      },
                    )}`}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            disabled={preview === null || selectedCount === 0}
            onClick={applySelected}
          >
            <T>Apply selected settings</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
