import {
  groupOps,
  opsSource,
  opsState,
  type ManagerActivity,
  type OpsSource,
  type OpsState,
} from "./guaguaActivity.logic";
import { GuaguaOpsGroup } from "./GuaguaOpsGroup";
import { useNowMinute } from "../../hooks/useNowMinute";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { isGuaguaOpsThread } from "@t3tools/shared/guaguaManagerThread";
import { useGT, useMessages } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  DEFAULT_GUAGUA_AVATAR_PRESET,
  GUAGUA_AVATAR_PRESETS,
  xiaomiStillSrc,
  normalizeGuaguaAvatarDataUrl,
  useGuaguaAvatarStore,
  useGuaguaDefaultDisplayName,
  useGuaguaDisplayName,
  type GuaguaAvatarPreset,
} from "~/guaguaAvatarStore";
import { saveGuaguaCustomName } from "~/guaguaNameSync";
import { cn } from "~/lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { GuaguaAvatarWithModelBadge } from "./GuaguaAvatar";
import {
  compressAvatarImageFile,
  resolveStaticAvatarImageSrc,
  type ChatAvatarBrand,
} from "./chatAvatar.logic";

export type GuaguaDetailsTab = "ops" | "avatar";

export interface GuaguaOpsThreadItem {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly updatedAt: string;
  readonly environmentLabel?: string | null;
  readonly source?: OpsSource | null;
  readonly state?: OpsState | null;
  readonly receiptId?: string;
  readonly evidence?: string | undefined;
}

export function selectGuaguaOpsThreads(input: {
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: string;
    readonly title: string;
    readonly updatedAt: string;
    readonly hasPendingApprovals?: boolean;
    readonly hasPendingUserInput?: boolean;
    readonly pendingSubagentRequest?: unknown;
    readonly latestRun?: { readonly status: string } | null;
    readonly runtime?: { readonly activeRunId?: string | null } | null;
    readonly pinnedAt?: string | null;
    readonly archivedAt?: string | null;
    readonly lineage?: { readonly relationshipToParent?: string | null } | null;
  }>;
  readonly projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly title?: string | null;
    readonly workspaceRoot?: string | null;
  }>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly primaryEnvironmentId: EnvironmentId;
  readonly primaryThreadId: ThreadId;
}): ReadonlyArray<GuaguaOpsThreadItem> {
  const projectByKey = new Map(
    input.projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const envLabelById = new Map(
    input.environments.map((env) => [env.environmentId, env.label] as const),
  );
  const primaryKey = `${input.primaryEnvironmentId}:${input.primaryThreadId}`;
  const items: Array<GuaguaOpsThreadItem> = [];
  for (const thread of input.threads) {
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    const key = `${thread.environmentId}:${thread.id}`;
    if (
      !isGuaguaOpsThread({
        project,
        thread,
        primaryManagerThreadKey: primaryKey,
        threadKey: key,
      })
    ) {
      continue;
    }
    items.push({
      environmentId: thread.environmentId,
      id: thread.id,
      title: thread.title,
      updatedAt: thread.updatedAt,
      source: opsSource(undefined, thread.title),
      state:
        thread.hasPendingApprovals || thread.hasPendingUserInput || thread.pendingSubagentRequest
          ? "approval_pending"
          : thread.latestRun?.status === "failed"
            ? "failed"
            : thread.runtime?.activeRunId ||
                ["preparing", "queued", "starting", "running", "waiting"].includes(
                  thread.latestRun?.status ?? "",
                )
              ? "running"
              : null,
      environmentLabel:
        thread.environmentId !== input.primaryEnvironmentId
          ? (envLabelById.get(thread.environmentId) ?? null)
          : null,
    });
  }
  items.sort((left, right) =>
    right.updatedAt > left.updatedAt ? 1 : right.updatedAt < left.updatedAt ? -1 : 0,
  );
  return items;
}

function GuaguaOpsLogPanel(props: {
  readonly primaryEnvironmentId: EnvironmentId;
  readonly primaryThreadId: ThreadId;
  readonly timestampFormat: TimestampFormat;
  readonly tasks?: readonly ManagerActivity[] | undefined;
  readonly opsThreadsOverride?: ReadonlyArray<GuaguaOpsThreadItem>;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const useStoreThreads = props.opsThreadsOverride === undefined;
  const allThreads = useQuietThreadShells({ enabled: useStoreThreads });
  const projects = useProjects();
  const environments = useEnvironmentIdentities();

  const opsThreads: ReadonlyArray<GuaguaOpsThreadItem> =
    props.opsThreadsOverride !== undefined
      ? props.opsThreadsOverride
      : selectGuaguaOpsThreads({
          threads: allThreads,
          projects,
          environments,
          primaryEnvironmentId: props.primaryEnvironmentId,
          primaryThreadId: props.primaryThreadId,
        });

  // A completed batch may already be archived and absent from the shell list. Its
  // receipt remains the audit record. Match the environment as well as the thread.
  const byThread = new Map(
    opsThreads.map((item) => [JSON.stringify([item.environmentId, item.id]), item]),
  );
  const history: GuaguaOpsThreadItem[] = [];
  for (const task of props.tasks ?? []) {
    const { receipt } = task;
    const source = opsSource(receipt, task.title);
    if (!source) continue;
    const environmentId = receipt.environmentId ?? props.primaryEnvironmentId;
    const key = JSON.stringify([environmentId, receipt.childThreadId]);
    const shell = byThread.get(key);
    const state = opsState(receipt);
    if (shell) {
      byThread.set(key, { ...shell, source, state: shell.state ?? state });
    } else {
      history.push({
        environmentId,
        id: receipt.childThreadId ?? task.row.item.threadId,
        receiptId: task.id,
        title: task.title || gt`Background task`,
        source,
        state,
        updatedAt: new Date(task.updatedAt).toISOString(),
        evidence: !state || !receipt.childThreadId ? task.evidence || task.title : undefined,
        environmentLabel:
          environmentId !== props.primaryEnvironmentId
            ? (environments.find((env) => env.environmentId === environmentId)?.label ?? null)
            : null,
      });
    }
  }
  const today = new Date(useNowMinute() + "Z").toDateString();
  const logs = groupOps([...byThread.values(), ...history], today, (item) => ({
    source: item.source ?? opsSource(undefined, item.title),
    state: item.state ?? null,
    environmentId: item.environmentId,
    timestamp: Date.parse(item.updatedAt),
  }));
  const labels = {
    running: gt`In progress`,
    failed: gt`Failed`,
    approval_pending: gt`Needs approval or an answer`,
  };
  const render = (item: GuaguaOpsThreadItem) => (
    <li key={item.receiptId ?? JSON.stringify([item.environmentId, item.id])}>
      {item.evidence ? (
        <details className="px-2.5 py-2 text-xs">
          <summary className="cursor-pointer wrap-anywhere">
            {item.state && labels[item.state] + " · "}
            {item.title} · {formatDayAwareTimestamp(item.updatedAt, props.timestampFormat)}
          </summary>
          <p className="mt-1 whitespace-pre-wrap text-muted-foreground wrap-anywhere select-text">
            {item.evidence}
          </p>
        </details>
      ) : (
        <button
          type="button"
          data-guagua-ops-thread={item.id}
          onClick={() => {
            props.onOpenThread(item.id, item.environmentId);
            props.onClose();
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors outline-hidden hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {item.state && <span className="me-1 font-medium">{labels[item.state]} ·</span>}
            {item.title}
          </span>
          {item.environmentLabel ? (
            <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
              {item.environmentLabel}
            </span>
          ) : null}
          <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
            {formatDayAwareTimestamp(item.updatedAt, props.timestampFormat)}
          </span>
        </button>
      )}
    </li>
  );
  return (
    <div
      role="tabpanel"
      data-guagua-details-panel="ops"
      className="max-h-[min(56dvh,24rem)] overflow-y-auto overscroll-contain p-1.5"
    >
      {opsThreads.length === 0 && !history.length ? (
        <p className="px-2.5 py-5 text-center text-xs text-muted-foreground">
          {gt`No background ops threads yet.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {logs.pinned.map(render)}
          {logs.groups.map((group) => (
            <li key={JSON.stringify([group.environmentId, group.source])}>
              <GuaguaOpsGroup
                group={group}
                render={render}
                environment={group.items[0]?.environmentLabel}
              />
            </li>
          ))}
          {logs.other.map(render)}
        </ul>
      )}
    </div>
  );
}

export function GuaguaDetailsPopover(props: {
  readonly primaryEnvironmentId: EnvironmentId;
  readonly primaryThreadId: ThreadId;
  readonly timestampFormat: TimestampFormat;
  readonly previewBrand?: ChatAvatarBrand | null;
  /** Optional explicit ops thread list for isolated tests. */
  readonly tasks?: readonly ManagerActivity[] | undefined;
  readonly opsThreadsOverride?: ReadonlyArray<GuaguaOpsThreadItem>;
  readonly initialTab?: GuaguaDetailsTab;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [activeTab, setActiveTab] = useState<GuaguaDetailsTab>(props.initialTab ?? "ops");
  const [uploading, setUploading] = useState(false);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const pendingNameDraftRef = useRef<string | null>(null);
  const isComposingRef = useRef(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const preset = useGuaguaAvatarStore((state) => state.preset);
  const customImage = useGuaguaAvatarStore((state) => state.customImage);
  const dynamic = customImage === null && preset === DEFAULT_GUAGUA_AVATAR_PRESET;
  const customName = useGuaguaAvatarStore((state) => state.customName);
  const setPreset = useGuaguaAvatarStore((state) => state.setPreset);
  const setCustomImage = useGuaguaAvatarStore((state) => state.setCustomImage);
  const guaguaDisplayName = useGuaguaDisplayName();
  const defaultGuaguaName = useGuaguaDefaultDisplayName();

  const displayedNameInput = nameDraft ?? customName ?? "";

  const commitNameDraft = (rawValue: string) => {
    pendingNameDraftRef.current = null;
    setNameDraft(null);
    void saveGuaguaCustomName({
      rawName: rawValue,
      defaultTitle: defaultGuaguaName,
      environmentId: props.primaryEnvironmentId,
      threadId: props.primaryThreadId,
    });
  };

  const commitPendingNameDraft = () => {
    if (isComposingRef.current) return;
    if (pendingNameDraftRef.current !== null) {
      commitNameDraft(pendingNameDraftRef.current);
    }
  };

  const closeWithCommitStable = useStableCallback(() => {
    commitPendingNameDraft();
    props.onClose();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Escape and outside-pointer dismissal while the floating details popover is open
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeWithCommitStable();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest('[data-guagua-details-toggle="true"]')) return;
      closeWithCommitStable();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [closeWithCommitStable]);

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setUploading(true);
    const preserveGif =
      file.type === "image/gif"
        ? new Promise<string | null>((resolve) => {
            const reader = new FileReader();
            reader.onload = () =>
              resolve(
                typeof reader.result === "string"
                  ? normalizeGuaguaAvatarDataUrl(reader.result)
                  : null,
              );
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(file);
          })
        : Promise.resolve(null);
    void preserveGif.then((gifDataUrl) => {
      if (gifDataUrl !== null) {
        setUploading(false);
        setCustomImage(gifDataUrl);
        return;
      }
      void compressAvatarImageFile(file).then(
        (result) => {
          setUploading(false);
          setCustomImage(result.dataUrl);
        },
        () => {
          setUploading(false);
          toastManager.add({
            type: "error",
            title: gt`Could not use image`,
            description: gt`Choose a PNG, JPEG, WebP, or GIF image.`,
          });
        },
      );
    });
  };

  const handleSelectPreset = (nextPreset: GuaguaAvatarPreset) => {
    setPreset(nextPreset);
  };

  const handleSelectTab = (nextTab: GuaguaDetailsTab) => {
    if (nextTab !== activeTab) {
      commitPendingNameDraft();
    }
    setActiveTab(nextTab);
  };

  return (
    <section
      ref={panelRef}
      role="dialog"
      aria-label={gt`${{ name: guaguaDisplayName }} details`}
      data-guagua-details-popover="true"
      className="pointer-events-auto fixed top-[calc(var(--workspace-topbar-height)+0.5rem)] right-3 z-40 flex max-h-[calc(100dvh-var(--workspace-topbar-height)-1rem)] w-[min(20.5rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-border/80 bg-popover text-foreground shadow-lg"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-2">
        <div
          role="tablist"
          aria-label={gt`${{ name: guaguaDisplayName }} details sections`}
          className="grid flex-1 grid-cols-2 gap-1 rounded-lg bg-muted/55 p-0.5"
        >
          {(
            [
              { id: "ops", label: gt`Ops log` },
              { id: "avatar", label: gt`Profile` },
            ] as const
          ).map((entry) => {
            const selected = activeTab === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-guagua-details-tab={entry.id}
                onClick={() => handleSelectTab(entry.id)}
                className={cn(
                  "cursor-pointer rounded-md px-2 py-1 text-xs font-medium transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  selected
                    ? "bg-card text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {entry.label}
              </button>
            );
          })}
        </div>
        <Button
          type="button"
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt`Close ${{ name: guaguaDisplayName }} details`}
          onClick={closeWithCommitStable}
        >
          <XIcon />
        </Button>
      </div>

      {activeTab === "ops" ? (
        <GuaguaOpsLogPanel
          tasks={props.tasks}
          primaryEnvironmentId={props.primaryEnvironmentId}
          primaryThreadId={props.primaryThreadId}
          timestampFormat={props.timestampFormat}
          {...(props.opsThreadsOverride !== undefined
            ? { opsThreadsOverride: props.opsThreadsOverride }
            : {})}
          onOpenThread={props.onOpenThread}
          onClose={props.onClose}
        />
      ) : (
        <div role="tabpanel" data-guagua-details-panel="avatar" className="overflow-y-auto p-3">
          <div className="flex items-center gap-2.5">
            <GuaguaAvatarWithModelBadge size="lg" brand={props.previewBrand ?? "gemini"} />
            <input
              type="text"
              value={displayedNameInput}
              placeholder={defaultGuaguaName}
              aria-label={gt`Display name`}
              data-guagua-name-input="true"
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={(event) => {
                isComposingRef.current = false;
                const nextValue = event.currentTarget.value;
                pendingNameDraftRef.current = nextValue;
                setNameDraft(nextValue);
              }}
              onChange={(event) => {
                const nextValue = event.currentTarget.value;
                pendingNameDraftRef.current = nextValue;
                setNameDraft(nextValue);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitNameDraft(event.currentTarget.value);
                  event.currentTarget.blur();
                } else if (event.key === "Escape" && nameDraft !== null) {
                  event.preventDefault();
                  event.nativeEvent.stopPropagation();
                  pendingNameDraftRef.current = null;
                  setNameDraft(null);
                  event.currentTarget.blur();
                }
              }}
              onBlur={(event) => {
                isComposingRef.current = false;
                if (pendingNameDraftRef.current !== null) {
                  commitNameDraft(event.currentTarget.value);
                }
              }}
              className="h-8 min-w-0 flex-1 rounded-lg border border-border/80 bg-background/70 px-2.5 text-xs font-medium text-foreground transition-colors outline-hidden placeholder:text-muted-foreground/75 hover:border-foreground/25 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            />
            <Button
              type="button"
              size="compact"
              variant={dynamic ? "default" : "outline"}
              aria-pressed={dynamic}
              title={gt`Follow chat status`}
              onClick={() => handleSelectPreset(DEFAULT_GUAGUA_AVATAR_PRESET)}
            >
              {gt({ context: "avatar changes with chat status" })`Dynamic`}
            </Button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            data-guagua-avatar-file-input="true"
            onChange={handleFileChange}
          />

          <div className="mt-3 grid grid-cols-3 gap-2">
            {GUAGUA_AVATAR_PRESETS.map((entry) => {
              const selected = customImage === null && preset === entry.id;
              const label = m(entry.label);
              const src = resolveStaticAvatarImageSrc(entry.src);
              const still = xiaomiStillSrc(src);
              return (
                <SharedTooltipTrigger
                  key={entry.id}
                  label={label}
                  side="bottom"
                  render={
                    <button
                      type="button"
                      aria-label={label}
                      aria-pressed={selected}
                      data-guagua-avatar-preset={entry.id}
                      onClick={() => handleSelectPreset(entry.id)}
                      className={cn(
                        "aspect-square cursor-pointer overflow-hidden rounded-xl border-2 bg-transparent p-0.5 transition-colors hover:bg-accent/50 outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring",
                        selected
                          ? "border-primary"
                          : "border-transparent hover:border-foreground/30",
                      )}
                    />
                  }
                >
                  <picture className="contents">
                    {still && <source media="(prefers-reduced-motion: reduce)" srcSet={still} />}
                    <img
                      src={src}
                      alt=""
                      width={96}
                      height={96}
                      decoding="async"
                      className="block size-full object-contain"
                    />
                  </picture>
                </SharedTooltipTrigger>
              );
            })}
            <button
              type="button"
              aria-label={gt`Upload custom image`}
              aria-pressed={customImage !== null}
              disabled={uploading}
              data-guagua-avatar-upload-tile="true"
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                "flex aspect-square cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed bg-muted/40 text-muted-foreground transition-colors outline-hidden hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50",
                customImage !== null
                  ? "border-primary text-primary ring-2 ring-inset ring-primary/80"
                  : "border-border/80",
              )}
            >
              <PlusIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="text-3xs leading-none font-medium">
                {gt({ context: "verb, upload custom avatar image" })`Upload`}
              </span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
