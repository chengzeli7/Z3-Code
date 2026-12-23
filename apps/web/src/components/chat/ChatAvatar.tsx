import { useAtomValue } from "@effect/atom-react";
import {
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceId,
  type RunId,
} from "@t3tools/contracts";
import type { ChatAvatarShape, UserAvatarPreset } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { BotIcon, UserRoundIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useGuaguaDisplayNameIf } from "~/guaguaAvatarStore";
import { ANTIGRAVITY_ICON_DATA_URL, ClaudeAI, OpenAI } from "../Icons";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { serverEnvironment } from "../../state/server";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { GuaguaAvatarWithModelBadge } from "./GuaguaAvatar";
import type { HandoffTimelineRun } from "./V2LifecycleRow";
import {
  displayAvatarInitials,
  resolveModelAvatarBrand,
  resolveStaticAvatarImageSrc,
  resolveUserAvatarImageSrc,
  userAvatarPresetMeta,
  type ChatAvatarBrand,
  type ChatAvatarDisplayConfig,
} from "./chatAvatar.logic";

function avatarShapeClassName(shape: ChatAvatarShape): string {
  return shape === "circle" ? "rounded-full" : "rounded-lg";
}

function ChatAvatarFrame({
  shape,
  size = "sm",
  className,
  children,
}: {
  readonly shape: ChatAvatarShape;
  readonly size?: "sm" | "lg";
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 select-none items-center justify-center overflow-hidden border border-border/80 bg-card text-foreground",
        size === "lg" ? "size-10" : "size-7",
        avatarShapeClassName(shape),
        className,
      )}
    >
      {children}
    </span>
  );
}

export function GeometricPresetArtwork({ className }: { readonly className?: string | undefined }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn("block size-full", className)}>
      <rect width="32" height="32" fill="var(--color-slate-800)" />
      <rect x="6" y="6" width="9" height="9" rx="2" fill="var(--color-blue-400)" />
      <rect x="17" y="6" width="9" height="9" rx="2" fill="var(--color-slate-700)" />
      <rect x="6" y="17" width="9" height="9" rx="2" fill="var(--color-slate-700)" />
      <rect x="17" y="17" width="9" height="9" rx="2" fill="var(--color-blue-300)" />
    </svg>
  );
}

function ModelBrandIcon({
  brand,
  driverKind,
  displayName,
  acpRegistryAgentId,
  acpRegistryIconUrl,
  size = "sm",
}: {
  readonly brand: ChatAvatarBrand | null;
  readonly driverKind?: ProviderDriverKind | null | undefined;
  readonly displayName?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly size?: "xs" | "sm" | "lg";
}) {
  const iconSize = size === "lg" ? "size-6" : size === "xs" ? "size-4" : "size-5";
  const antigravitySize = size === "lg" ? "size-7" : size === "xs" ? "size-4.5" : "size-5.5";
  const antigravityPx = size === "lg" ? 28 : size === "xs" ? 18 : 22;

  if (brand === "openai") {
    return <OpenAI className={cn(iconSize, "text-foreground")} aria-hidden="true" />;
  }
  if (brand === "claude") {
    return <ClaudeAI className={iconSize} aria-hidden="true" />;
  }
  if (brand === "gemini") {
    return (
      <img
        src={resolveStaticAvatarImageSrc(ANTIGRAVITY_ICON_DATA_URL)}
        alt=""
        width={antigravityPx}
        height={antigravityPx}
        decoding="async"
        loading="lazy"
        className={cn(antigravitySize, "block object-contain")}
        aria-hidden="true"
      />
    );
  }
  if (driverKind) {
    return (
      <ProviderInstanceIcon
        driverKind={driverKind}
        displayName={displayName ?? driverKind}
        acpRegistryAgentId={acpRegistryAgentId}
        acpRegistryIconUrl={acpRegistryIconUrl}
        size="compact"
        className="z-auto"
        iconClassName={iconSize}
      />
    );
  }
  return <BotIcon className={cn(iconSize, "text-muted-foreground")} aria-hidden="true" />;
}

export function ModelAvatar({
  brand,
  driverKind,
  displayName,
  acpRegistryAgentId,
  acpRegistryIconUrl,
  size = "sm",
  className,
}: {
  readonly brand: ChatAvatarBrand | null;
  readonly driverKind?: ProviderDriverKind | null | undefined;
  readonly displayName?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly size?: "xs" | "sm" | "lg";
  readonly className?: string | undefined;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 select-none items-center justify-center bg-transparent text-foreground",
        size === "lg" ? "size-10" : size === "xs" ? "size-5" : "size-7",
        className,
      )}
    >
      <ModelBrandIcon
        brand={brand}
        driverKind={driverKind}
        displayName={displayName}
        acpRegistryAgentId={acpRegistryAgentId}
        acpRegistryIconUrl={acpRegistryIconUrl}
        size={size}
      />
    </span>
  );
}

export function UserAvatar({
  shape,
  preset,
  initials,
  image,
  size = "sm",
  className,
}: {
  readonly shape: ChatAvatarShape;
  readonly preset: UserAvatarPreset;
  readonly initials: string;
  readonly image: string | null;
  readonly size?: "sm" | "lg";
  readonly className?: string | undefined;
}) {
  const presetMeta = userAvatarPresetMeta(preset);
  const text = displayAvatarInitials(initials);
  const imageSrc = resolveUserAvatarImageSrc(image);
  const pixelSize = size === "lg" ? 40 : 28;

  return (
    <ChatAvatarFrame shape={shape} size={size} className={className}>
      {imageSrc ? (
        <img
          src={imageSrc}
          alt=""
          width={pixelSize}
          height={pixelSize}
          decoding="async"
          loading="lazy"
          className="block size-full object-cover"
        />
      ) : presetMeta.geometric ? (
        <GeometricPresetArtwork />
      ) : (
        <span
          className={cn(
            "flex size-full items-center justify-center font-semibold tracking-tight text-white",
            presetMeta.swatchClassName,
            size === "lg"
              ? text.length > 1
                ? "text-sm"
                : "text-base"
              : text.length > 1
                ? "text-2xs"
                : "text-xs",
          )}
        >
          {text ? (
            text
          ) : (
            <UserRoundIcon className={size === "lg" ? "size-5" : "size-3.5"} aria-hidden="true" />
          )}
        </span>
      )}
    </ChatAvatarFrame>
  );
}

function resolveTurnRun(
  runId: RunId | null,
  runs: ReadonlyArray<HandoffTimelineRun>,
): HandoffTimelineRun | undefined {
  if (runId !== null) {
    const matched = runs.find((candidate) => candidate.id === runId);
    if (matched) return matched;
  }
  return runs.at(-1);
}

function AssistantTurnAvatarWithProvider({
  environmentId,
  providerInstanceId,
  modelSlug,
  guaguaAvatarSrc,
  isGuaguaManager = false,
  avatarShape = "circle",
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly modelSlug: string;
  readonly guaguaAvatarSrc?: string | undefined;
  readonly isGuaguaManager?: boolean;
  readonly avatarShape?: ChatAvatarShape;
  readonly className?: string | undefined;
}) {
  const providersAtom = serverEnvironment.providersValueAtom(environmentId);
  // Collapse provider fields into one primitive string so status pushes with unchanged
  // display metadata skip row re-renders and each visible turn holds only one subscription.
  const providerSummary = useAtomValue(providersAtom, (providers) => {
    const provider = providers?.find((candidate) => candidate.instanceId === providerInstanceId);
    if (!provider) return "";
    const model = provider.models.find((candidate) => candidate.slug === modelSlug);
    const displayModel = model ? getTriggerDisplayModelName(model, provider.driver) : "";
    return [
      provider.driver,
      displayModel,
      model?.subProvider ?? "",
      provider.displayName ?? "",
      provider.iconUrl ?? "",
    ].join("\0");
  });

  const [rawDriver, rawModelName, rawSubProvider, rawDisplayName, rawIconUrl] =
    providerSummary.split("\0");
  const effectiveDriver = rawDriver
    ? ProviderDriverKind.make(rawDriver)
    : ProviderDriverKind.make(providerInstanceId);
  const modelName = rawModelName || undefined;
  const subProvider = rawSubProvider || undefined;
  const providerDisplayName = rawDisplayName || undefined;
  const acpRegistryIconUrl = rawIconUrl || undefined;

  const brand = resolveModelAvatarBrand({
    model: modelSlug,
    modelName,
    subProvider,
    driverKind: effectiveDriver,
  });
  const guaguaDisplayName = useGuaguaDisplayNameIf(isGuaguaManager);
  const modelTooltipLabel = modelName ?? modelSlug ?? providerDisplayName ?? providerInstanceId;
  const tooltipLabel = guaguaDisplayName
    ? `${guaguaDisplayName} · ${modelTooltipLabel}`
    : modelTooltipLabel;

  return (
    <div
      className={cn(
        "absolute -start-9 top-0 hidden in-data-[chat-avatars-fit=true]:block",
        className,
      )}
      data-chat-avatar="assistant"
      data-chat-avatar-brand={brand ?? effectiveDriver}
    >
      <SharedTooltipTrigger
        render={<span className="inline-flex" aria-hidden="true" />}
        label={tooltipLabel}
      >
        {isGuaguaManager ? (
          <GuaguaAvatarWithModelBadge
            src={guaguaAvatarSrc}
            size="md"
            shape={avatarShape}
            brand={brand}
            driverKind={effectiveDriver}
            displayName={providerDisplayName ?? providerInstanceId}
            acpRegistryIconUrl={acpRegistryIconUrl}
          />
        ) : (
          <ModelAvatar
            brand={brand}
            driverKind={effectiveDriver}
            displayName={providerDisplayName ?? providerInstanceId}
            acpRegistryIconUrl={acpRegistryIconUrl}
          />
        )}
      </SharedTooltipTrigger>
    </div>
  );
}

export function AssistantTurnAvatar({
  environmentId,
  runId,
  runs,
  guaguaAvatarSrc,
  isGuaguaManager = false,
  avatarShape = "circle",
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: RunId | null;
  readonly runs: ReadonlyArray<HandoffTimelineRun>;
  readonly guaguaAvatarSrc?: string | undefined;
  readonly isGuaguaManager?: boolean;
  readonly avatarShape?: ChatAvatarShape;
  readonly className?: string | undefined;
}) {
  const run = resolveTurnRun(runId, runs);
  if (!run) {
    return (
      <div
        className={cn(
          "pointer-events-none absolute -start-9 top-0 hidden in-data-[chat-avatars-fit=true]:block",
          className,
        )}
        aria-hidden="true"
        data-chat-avatar="assistant"
      >
        {isGuaguaManager ? (
          <GuaguaAvatarWithModelBadge
            src={guaguaAvatarSrc}
            size="md"
            shape={avatarShape}
            brand={null}
          />
        ) : (
          <ModelAvatar brand={null} />
        )}
      </div>
    );
  }
  return (
    <AssistantTurnAvatarWithProvider
      environmentId={environmentId}
      providerInstanceId={run.providerInstanceId}
      modelSlug={run.modelSelection.model}
      guaguaAvatarSrc={guaguaAvatarSrc}
      isGuaguaManager={isGuaguaManager}
      avatarShape={avatarShape}
      className={className}
    />
  );
}

export function UserTurnAvatar({ config }: { readonly config: ChatAvatarDisplayConfig }) {
  const gt = useGT();
  return (
    <div
      className="absolute -end-10 top-1.5 hidden in-data-[chat-avatars-fit=true]:block"
      data-chat-avatar="user"
    >
      <SharedTooltipTrigger
        render={<span className="inline-flex" aria-hidden="true" />}
        label={gt({ context: "author of the user's own message" })`You`}
      >
        <UserAvatar
          shape={config.shape}
          preset={config.preset}
          initials={config.initials}
          image={config.image}
        />
      </SharedTooltipTrigger>
    </div>
  );
}
