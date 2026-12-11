import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { isGuaguaOpsThread } from "@t3tools/shared/guaguaManagerThread";
import { useGT, useMessages } from "gt-react";
import { PlusIcon, UploadIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  GUAGUA_AVATAR_PRESETS,
  guaguaAvatarPresetMeta,
  normalizeGuaguaAvatarDataUrl,
  useGuaguaAvatarStore,
  type GuaguaAvatarPreset,
} from "~/guaguaAvatarStore";
import { cn } from "~/lib/utils";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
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
}

export function selectGuaguaOpsThreads(input: {
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: string;
    readonly title: string;
    readonly updatedAt: string;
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

  return (
    <div
      role="tabpanel"
      data-guagua-details-panel="ops"
      className="max-h-[min(56dvh,24rem)] overflow-y-auto overscroll-contain p-1.5"
    >
      {opsThreads.length === 0 ? (
        <p className="px-2.5 py-5 text-center text-xs text-muted-foreground">
          {gt`No background ops threads yet.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {opsThreads.map((item) => (
            <li key={`${item.environmentId}:${item.id}`}>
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
            </li>
          ))}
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
  readonly opsThreadsOverride?: ReadonlyArray<GuaguaOpsThreadItem>;
  readonly initialTab?: GuaguaDetailsTab;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [activeTab, setActiveTab] = useState<GuaguaDetailsTab>(props.initialTab ?? "ops");
  const [uploading, setUploading] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const preset = useGuaguaAvatarStore((state) => state.preset);
  const customImage = useGuaguaAvatarStore((state) => state.customImage);
  const setPreset = useGuaguaAvatarStore((state) => state.setPreset);
  const setCustomImage = useGuaguaAvatarStore((state) => state.setCustomImage);

  const onClose = props.onClose;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Escape and outside-pointer dismissal while the floating details popover is open
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest('[data-guagua-details-toggle="true"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [onClose]);

  const activePresetMeta = guaguaAvatarPresetMeta(preset);
  const activeAvatarLabel = customImage !== null ? gt`Custom image` : m(activePresetMeta.label);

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

  return (
    <section
      ref={panelRef}
      role="dialog"
      aria-label={gt`Guagua details`}
      data-guagua-details-popover="true"
      className="pointer-events-auto fixed top-[calc(var(--workspace-topbar-height)+0.5rem)] right-3 z-40 flex w-[min(20.5rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-border/80 bg-popover text-foreground shadow-lg"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-2">
        <div
          role="tablist"
          aria-label={gt`Guagua details sections`}
          className="grid flex-1 grid-cols-2 gap-1 rounded-lg bg-muted/55 p-0.5"
        >
          {(
            [
              { id: "ops", label: gt`Ops log` },
              { id: "avatar", label: gt`Avatar` },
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
                onClick={() => setActiveTab(entry.id)}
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
          aria-label={gt`Close Guagua details`}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>

      {activeTab === "ops" ? (
        <GuaguaOpsLogPanel
          primaryEnvironmentId={props.primaryEnvironmentId}
          primaryThreadId={props.primaryThreadId}
          timestampFormat={props.timestampFormat}
          {...(props.opsThreadsOverride !== undefined
            ? { opsThreadsOverride: props.opsThreadsOverride }
            : {})}
          onOpenThread={props.onOpenThread}
          onClose={onClose}
        />
      ) : (
        <div role="tabpanel" data-guagua-details-panel="avatar" className="p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <GuaguaAvatarWithModelBadge size="lg" brand={props.previewBrand ?? "gemini"} />
              <div className="min-w-0">
                <div className="truncate text-xs font-medium text-foreground">
                  {activeAvatarLabel}
                </div>
              </div>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={uploading}
              data-guagua-avatar-upload-button="true"
              onClick={() => fileInputRef.current?.click()}
            >
              <UploadIcon className="size-3" aria-hidden="true" />
              {gt`Upload image`}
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

          <div className="mt-3 grid grid-cols-4 gap-2">
            {GUAGUA_AVATAR_PRESETS.map((entry) => {
              const selected = customImage === null && preset === entry.id;
              const label = m(entry.label);
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-label={label}
                  aria-pressed={selected}
                  data-guagua-avatar-preset={entry.id}
                  onClick={() => handleSelectPreset(entry.id)}
                  className={cn(
                    "aspect-square cursor-pointer overflow-hidden rounded-xl border bg-card transition-all outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    selected
                      ? "border-primary ring-2 ring-inset ring-primary/80"
                      : "border-border/80 hover:border-foreground/30",
                  )}
                >
                  <img
                    src={resolveStaticAvatarImageSrc(entry.src)}
                    alt={label}
                    width={64}
                    height={64}
                    decoding="async"
                    className="block size-full object-cover"
                  />
                </button>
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
                "flex aspect-square cursor-pointer items-center justify-center rounded-xl border border-dashed bg-muted/40 text-muted-foreground transition-colors outline-hidden hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50",
                customImage !== null
                  ? "border-primary text-primary ring-2 ring-inset ring-primary/80"
                  : "border-border/80",
              )}
            >
              <PlusIcon className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
