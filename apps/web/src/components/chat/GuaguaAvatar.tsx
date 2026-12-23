import type { ProviderDriverKind } from "@t3tools/contracts";
import type { ChatAvatarShape } from "@t3tools/contracts/settings";
import { BotIcon } from "lucide-react";
import { useRef } from "react";

import { useGuaguaAvatarSrc, xiaomiStillSrc } from "~/guaguaAvatarStore";
import { cn } from "~/lib/utils";
import { ANTIGRAVITY_ICON_DATA_URL, ClaudeAI, OpenAI } from "../Icons";
import { resolveStaticAvatarImageSrc, type ChatAvatarBrand } from "./chatAvatar.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

const GUAGUA_AVATAR_DIMENSIONS = {
  xs: { className: "size-4", px: 16 },
  sm: { className: "size-5", px: 20 },
  md: { className: "size-7", px: 28 },
  lg: { className: "size-11", px: 44 },
} as const;

export function GuaguaAvatar({
  size = "sm",
  shape = "circle",
  src,
  animate = false,
  className,
}: {
  readonly size?: "xs" | "sm" | "md" | "lg";
  readonly shape?: ChatAvatarShape;
  /** Optional override for previews; defaults to the persisted Guagua avatar. */
  readonly src?: string | undefined;
  readonly animate?: boolean;
  readonly className?: string | undefined;
}) {
  const storeSrc = useGuaguaAvatarSrc();
  const asset = src ?? storeSrc;
  const still = xiaomiStillSrc(asset);
  const resolvedSrc = animate ? asset : (still ?? asset);
  const previous = useRef(resolvedSrc);
  const chat = still && size === "md";
  const dims = chat ? { className: "size-10", px: 40 } : GUAGUA_AVATAR_DIMENSIONS[size];
  const radiusClass =
    shape === "circle"
      ? "rounded-full"
      : size === "xs" || size === "sm"
        ? "rounded-md"
        : "rounded-lg";

  return (
    <span
      data-guagua-avatar="true"
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center",
        dims.className,
        !still && ["overflow-hidden border border-border/80 bg-card", radiusClass],
        className,
        still && "ring-0",
        chat && "-ms-2.5 -mt-1",
      )}
    >
      <picture className="contents">
        {still && resolvedSrc !== still && (
          <source media="(prefers-reduced-motion: reduce)" srcSet={still} />
        )}
        <img
          src={resolvedSrc}
          alt=""
          width={dims.px}
          height={dims.px}
          decoding="async"
          loading="lazy"
          className={cn("block size-full", still ? "object-contain" : "object-cover")}
          onLoad={(event) => {
            const changed = previous.current !== resolvedSrc;
            previous.current = resolvedSrc;
            const image = event.currentTarget;
            if (
              !changed ||
              !chat ||
              resolvedSrc === still ||
              image.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)")
                .matches
            )
              return;
            image.animate(
              [
                { opacity: 0.65, transform: "scale(0.96)" },
                { opacity: 1, transform: "scale(1)" },
              ],
              { duration: 160, easing: "ease-out" },
            );
          }}
        />
      </picture>
    </span>
  );
}

function MiniModelBadgeIcon({
  brand,
  driverKind,
  displayName,
  acpRegistryAgentId,
  acpRegistryIconUrl,
  large,
}: {
  readonly brand: ChatAvatarBrand | null;
  readonly driverKind?: ProviderDriverKind | null | undefined;
  readonly displayName?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly large: boolean;
}) {
  const iconClass = large ? "size-2" : "size-[7px]";
  const antigravityPx = large ? 8 : 7;

  if (brand === "openai") {
    return <OpenAI className={cn(iconClass, "text-foreground")} aria-hidden="true" />;
  }
  if (brand === "claude") {
    return <ClaudeAI className={iconClass} aria-hidden="true" />;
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
        className={cn(iconClass, "block object-contain")}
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
        iconClassName={iconClass}
      />
    );
  }
  return <BotIcon className={cn(iconClass, "text-muted-foreground")} aria-hidden="true" />;
}

/**
 * Guagua avatar with a crisp mini model corner badge anchored at bottom-right.
 * Used both on assistant messages in the Guagua thread and in the avatar settings preview.
 */
export function GuaguaAvatarWithModelBadge({
  size = "md",
  shape = "circle",
  src,
  brand,
  driverKind,
  displayName,
  acpRegistryAgentId,
  acpRegistryIconUrl,
  className,
}: {
  readonly size?: "md" | "lg";
  readonly shape?: ChatAvatarShape;
  readonly src?: string | undefined;
  readonly brand: ChatAvatarBrand | null;
  readonly driverKind?: ProviderDriverKind | null | undefined;
  readonly displayName?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly className?: string | undefined;
}) {
  const large = size === "lg";
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <GuaguaAvatar size={size} shape={shape} src={src} animate />
      <span
        data-guagua-model-badge="true"
        data-guagua-model-brand={brand ?? driverKind ?? "unknown"}
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute -right-0.5 -bottom-0.5 flex items-center justify-center rounded-full border border-border/70 bg-background ring-1 ring-background",
          large ? "size-3.5" : "size-2.5",
        )}
      >
        <MiniModelBadgeIcon
          brand={brand}
          driverKind={driverKind}
          displayName={displayName}
          acpRegistryAgentId={acpRegistryAgentId}
          acpRegistryIconUrl={acpRegistryIconUrl}
          large={large}
        />
      </span>
    </span>
  );
}
