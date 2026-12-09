import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT } from "gt-react";
import { useState } from "react";

import { m } from "~/i18n/messages";
import { issueEnvironment, refreshIssueLists } from "~/state/issues";
import { useAtomCommand } from "~/state/use-atom-command";

import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
import { Button } from "../ui/button";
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
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import type { IssueRowTarget } from "./IssueRow";
import type { LinearScopeTarget } from "./issuesSearch.logic";

function scopeOptionKey(scope: LinearScopeTarget): string {
  return `${scope.environmentId}\u0000${scope.projectId}\u0000${scope.scope}`;
}

export function LinearCreateIssueDialog({
  open,
  onOpenChange,
  scopes,
  defaultScope,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scopes: ReadonlyArray<LinearScopeTarget>;
  defaultScope?: string | null;
  onCreated: (created: IssueRowTarget) => void;
}) {
  const gt = useGT();
  const createIssue = useAtomCommand(issueEnvironment.create, { reportFailure: false });
  const initialScope =
    scopes.find(
      (candidate) =>
        defaultScope != null && candidate.scope.toLowerCase() === defaultScope.toLowerCase(),
    ) ??
    scopes[0] ??
    null;

  const [selectedKey, setSelectedKey] = useState<string>(
    initialScope ? scopeOptionKey(initialScope) : "",
  );
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const selectedScope =
    scopes.find((candidate) => scopeOptionKey(candidate) === selectedKey) ?? initialScope;

  const resetAndClose = () => {
    setTitle("");
    setBody("");
    onOpenChange(false);
  };

  const handleSubmit = async () => {
    const trimmedTitle = title.trim();
    if (!selectedScope || trimmedTitle.length === 0 || submitting) return;
    setSubmitting(true);
    const result = await createIssue({
      environmentId: selectedScope.environmentId,
      input: {
        projectId: selectedScope.projectId,
        tracker: selectedScope.tracker,
        host: selectedScope.host,
        scope: selectedScope.scope,
        title: trimmedTitle,
        body: body.trim(),
        labels: [],
        assignees: [],
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg("Could not create Linear issue")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("Linear refused the request.")),
        ),
      });
      return;
    }
    const created = result.value;
    refreshIssueLists(selectedScope.environmentId);
    toastManager.add({
      type: "success",
      title: m(msg`Created ${{ key: created.displayKey }}`),
    });
    resetAndClose();
    onCreated({
      environmentId: selectedScope.environmentId,
      projectId: selectedScope.projectId,
      tracker: selectedScope.tracker,
      host: selectedScope.host,
      scope: selectedScope.scope,
      key: created.key,
      url: created.url,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) resetAndClose();
        else onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New Linear issue</T>
          </DialogTitle>
          <DialogDescription>
            {selectedScope ? (
              <T>Create an issue directly in your bound Linear team.</T>
            ) : (
              <T>Bind a Linear team to a project in Settings first.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <DialogPanel>
            {scopes.length > 1 ? (
              <div className="space-y-1.5">
                <Label htmlFor="linear-create-team">
                  <T>Team</T>
                </Label>
                <div className="flex flex-wrap gap-1.5" id="linear-create-team">
                  {scopes.map((scope) => {
                    const key = scopeOptionKey(scope);
                    const active = selectedScope !== null && scopeOptionKey(selectedScope) === key;
                    return (
                      <Button
                        key={key}
                        size="xs"
                        variant={active ? "secondary" : "outline"}
                        onClick={() => setSelectedKey(key)}
                      >
                        {scope.scope}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="linear-create-title">
                <T>Title</T>
              </Label>
              <Input
                id="linear-create-title"
                autoFocus
                required
                disabled={submitting || selectedScope === null}
                placeholder={gt`Issue title`}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    void handleSubmit();
                  }
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="linear-create-description">
                <T>Description</T>
              </Label>
              <Textarea
                id="linear-create-description"
                rows={4}
                disabled={submitting || selectedScope === null}
                placeholder={gt`Add details in Markdown (optional)`}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    void handleSubmit();
                  }
                }}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => resetAndClose()}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              disabled={submitting || selectedScope === null || title.trim().length === 0}
            >
              {submitting ? <T>Creating…</T> : <T>Create issue</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
