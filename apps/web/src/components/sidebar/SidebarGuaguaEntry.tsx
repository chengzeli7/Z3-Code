import { memo } from "react";

import { cn } from "~/lib/utils";
import { GuaguaAvatar } from "../chat/GuaguaAvatar";

/**
 * Minimalist standalone fixed sidebar entry for Guagua (呱呱), pinned directly below Search.
 * Intentionally shows only avatar + title + subtle shortcut hint—no counts, no PR badges,
 * and no nested ops log foldout.
 */
export const SidebarGuaguaEntry = memo(function SidebarGuaguaEntry({
  title,
  isActive,
  shortcutLabel,
  onSelect,
}: {
  readonly title: string;
  readonly isActive: boolean;
  readonly shortcutLabel: string;
  readonly onSelect: () => void;
}) {
  return (
    <div className="mt-1.5 border-b border-sidebar-border/60 pb-1.5">
      <button
        type="button"
        data-guagua-sidebar-entry="true"
        data-active={isActive ? "true" : "false"}
        aria-current={isActive ? "page" : undefined}
        onClick={onSelect}
        className={cn(
          "group/guagua-entry flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-foreground/90 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <GuaguaAvatar size="sm" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{title}</span>
        <kbd
          aria-hidden="true"
          data-guagua-shortcut-hint="true"
          className="shrink-0 font-sans text-2xs font-medium text-sidebar-muted-foreground/60 tabular-nums"
        >
          {shortcutLabel}
        </kbd>
      </button>
    </div>
  );
});
