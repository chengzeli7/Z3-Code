import { memo } from "react";

import { cn } from "~/lib/utils";
import { GuaguaAvatar } from "../chat/GuaguaAvatar";

/**
 * Standalone fixed sidebar entry for Guagua (呱呱), pinned directly below Search.
 * Intentionally shows only a prominent avatar + title—no shortcut pill, no counts,
 * no PR badges, and no nested ops log foldout.
 */
export const SidebarGuaguaEntry = memo(function SidebarGuaguaEntry({
  title,
  isActive,
  shortcutLabel,
  onSelect,
}: {
  readonly title: string;
  readonly isActive: boolean;
  readonly shortcutLabel?: string | undefined;
  readonly onSelect: () => void;
}) {
  return (
    <div className="mt-2 border-b border-sidebar-border/60 pb-2">
      <button
        type="button"
        data-guagua-sidebar-entry="true"
        data-active={isActive ? "true" : "false"}
        aria-current={isActive ? "page" : undefined}
        aria-label={shortcutLabel ? `${title} (${shortcutLabel})` : title}
        onClick={onSelect}
        className={cn(
          "group/guagua-entry flex h-14 w-full cursor-pointer items-center gap-3 rounded-xl px-3 text-left transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-foreground/90 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <GuaguaAvatar size="lg" className="size-9" />
        <span className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">
          {title}
        </span>
      </button>
    </div>
  );
});
