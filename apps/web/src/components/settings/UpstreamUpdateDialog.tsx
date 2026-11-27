import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  repositoryGroupingKeyOf,
  type ServerCheckUpstreamUpdateResult,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowRightIcon, ExternalLinkIcon, CircleArrowUpIcon } from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { newMessageId, newThreadId } from "~/lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProjects } from "~/state/entities";
import { environmentServerConfigsAtom, serverEnvironment } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";

const ZE_CODE_REPOSITORY_KEY = "github.com/chengzeli7/ze-code";

const stripTag = (tag: string) => tag.replace(/^v/, "");

/** What the agent in the new Ze Code thread is asked to do; agent prompts stay as written. */
function buildUpstreamUpdatePrompt(result: ServerCheckUpstreamUpdateResult): string {
  const version = stripTag(result.latestTag);
  return [
    `T3 Code 官方发布了稳定版 ${result.latestTag}，Ze Code 当前是 ${result.currentVersion}。请按 .zecode/UPSTREAM.md 把这一版同步到 Ze Code：`,
    "",
    `1. 先评估：读发布说明 ${result.releaseUrl}，以及 ~/.ze-code/upstream-watch/reports/${result.latestTag}.md（如果有）。逐条过一遍上游提交，对照 Ze Code 的定制，按优先级列出建议同步的清单（分批，每条写清用户能感受到的变化和上游 PR 编号）。先把清单给我确认，不要直接改代码。`,
    "2. 我确认后，在新分支上用 `git cherry-pick -x` 按批次移植。冲突时保留 Ze Code 的定制（品牌、中文文案、Antigravity CLI 额度、隐藏的更新通道和额度竖线等），依赖缺失时补上前置提交并说明。",
    "3. 每批跑 `vp run typecheck`、`vp run i18n:check` 和受影响的定向测试；失败项要和基线对比，区分原有问题和新问题。",
    `4. 删除上游提交信息里的 AI 署名尾注，把 Ze Code 的版本号同步到 ${version}，推送分支并开 PR 到 main，跟进 CI 直到全绿。`,
    "",
    "每一步结束后用中文简要汇报：做了什么、跳过了什么、冲突怎么处理的。",
  ].join("\n");
}

function findZeCodeProject(environmentId: EnvironmentId, repositoryRoot: string | null) {
  const candidates = readProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.archivedAt &&
      (project.workspaceRoot === repositoryRoot ||
        (project.repositoryIdentity != null &&
          repositoryGroupingKeyOf(project.repositoryIdentity) === ZE_CODE_REPOSITORY_KEY)),
  );
  // Prefer the checkout this server runs from, then a project rooted at a repository's top.
  return (
    candidates.find((project) => project.workspaceRoot === repositoryRoot) ??
    candidates.find((project) => project.workspaceRoot === project.repositoryIdentity?.rootPath) ??
    candidates[0]
  );
}

/** Opens a new thread in the Ze Code project and sends the sync prompt for `result`. */
function useStartUpstreamUpdate() {
  const gt = useGT();
  const navigate = useNavigate();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  return async (environmentId: EnvironmentId, result: ServerCheckUpstreamUpdateResult) => {
    const project = findZeCodeProject(environmentId, result.repositoryRoot);
    if (!project) {
      throw new Error(gt("Add the Ze Code repository as a project first, then try again."));
    }
    const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
    const serverSettings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
    const projectSettings = resolveProjectSettings(serverSettings, project.id, project).settings;
    const modelSelection =
      projectSettings.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(
        config?.providers ?? [],
        serverSettings,
        project.id,
      );
    if (modelSelection === null) {
      throw new Error(gt("No provider is ready to start a thread on this machine."));
    }
    const threadId = newThreadId();
    const title = gt("Sync T3 Code {tag}", { tag: result.latestTag });
    const createdAt = new Date().toISOString();
    const runtimeMode = projectSettings.defaultRuntimeMode;
    const started = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: buildUpstreamUpdatePrompt(result),
          attachments: [],
        },
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: project.id,
            title,
            modelSelection,
            runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    if (started._tag === "Failure") throw squashAtomCommandFailure(started);
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };
}

/** Checks T3 Code's latest stable release and shows what changed when Ze Code is behind. */
export function useUpstreamUpdateCheck(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const check = useAtomCommand(serverEnvironment.checkUpstreamUpdate, { reportFailure: false });
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<ServerCheckUpstreamUpdateResult | null>(null);

  const run = async () => {
    if (environmentId === null || checking) return;
    setChecking(true);
    // Notes for a new release are written on first check, which can take a minute.
    let slowToastId: ReturnType<typeof toastManager.add> | undefined;
    const slowTimer = setTimeout(() => {
      slowToastId = toastManager.add({
        type: "loading",
        title: gt("Preparing the update notes…"),
        timeout: 0,
      });
    }, 2_000);
    const checked = await check({ environmentId, input: {} }).finally(() => {
      clearTimeout(slowTimer);
      if (slowToastId !== undefined) toastManager.close(slowToastId);
      setChecking(false);
    });
    if (checked._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not check for updates"),
          description:
            thrownErrorMessage(squashAtomCommandFailure(checked), m) ?? gt("Update check failed."),
        }),
      );
      return;
    }
    if (!checked.value.updateAvailable) {
      toastManager.add({
        type: "success",
        title: gt("Ze Code is up to date"),
        description: gt("Version {current}. The latest T3 Code stable release is {latest}.", {
          current: checked.value.currentVersion,
          latest: checked.value.latestTag,
        }),
      });
      return;
    }
    setResult(checked.value);
  };

  return { checking, run, result, close: () => setResult(null) };
}

export function UpstreamUpdateDialog({
  environmentId,
  result,
  onClose,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly result: ServerCheckUpstreamUpdateResult | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const startUpdate = useStartUpstreamUpdate();
  const [starting, setStarting] = useState(false);
  const publishedOn =
    result?.publishedAt == null ? null : new Date(result.publishedAt).toLocaleDateString();

  const update = async () => {
    if (environmentId === null || result === null || starting) return;
    setStarting(true);
    try {
      await startUpdate(environmentId, result);
      onClose();
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not start the update"),
          description: thrownErrorMessage(error, m) ?? String(error),
        }),
      );
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog open={result !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="sm:max-w-2xl">
        {result ? (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <span className="flex size-8 items-center justify-center rounded-lg bg-primary/12 text-primary">
                  <CircleArrowUpIcon className="size-4" />
                </span>
                <Badge variant="outline">{gt("T3 Code stable release")}</Badge>
              </div>
              <DialogTitle>
                {gt("New version {tag} available", { tag: result.latestTag })}
              </DialogTitle>
              <DialogDescription render={<div />}>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                    {result.currentVersion}
                  </span>
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                  <span className="rounded-md bg-primary/12 px-1.5 py-0.5 font-mono text-xs text-primary">
                    {stripTag(result.latestTag)}
                  </span>
                  {publishedOn ? <span>{gt("Released {date}", { date: publishedOn })}</span> : null}
                </span>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel className="max-h-[min(60vh,32rem)]">
              <div className="rounded-xl border bg-muted/40 px-4 py-3 text-sm leading-relaxed">
                {result.notes ? (
                  <ChatMarkdown text={result.notes} cwd={undefined} isStreaming={false} />
                ) : (
                  <p className="text-muted-foreground">
                    {gt(
                      "Ze Code could not prepare notes for this release. Open the release page to read what changed.",
                    )}
                  </p>
                )}
              </div>
              <p className="text-muted-foreground text-xs">
                {gt(
                  "Update opens a new thread in the Ze Code project, where an agent reviews this release and lists what to sync before it changes anything.",
                )}
              </p>
            </DialogPanel>
            <DialogFooter>
              <Button
                variant="ghost"
                className="sm:mr-auto"
                render={<a href={result.releaseUrl} target="_blank" rel="noreferrer" />}
              >
                <ExternalLinkIcon />
                {gt("Release page")}
              </Button>
              <Button variant="outline" onClick={onClose}>
                {gt("Cancel")}
              </Button>
              <Button onClick={() => void update()} disabled={starting}>
                {starting ? <Spinner /> : null}
                {gt("Update", { $context: "button, starts syncing a new release" })}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
