import { SidebarManagerBadges } from "./SidebarManagerTasks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { memo } from "react";

import { useGuaguaAvatarStore, useGuaguaDisplayName } from "~/guaguaAvatarStore";
import { useIsThreadMuted } from "~/threadMuteStore";
import { useUiStateStore } from "~/uiStateStore";
import { cn } from "~/lib/utils";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { GuaguaAvatar } from "../chat/GuaguaAvatar";
import { useThreadIntentPrefetch } from "./useThreadIntentPrefetch";
import { guaguaSidebarThreadKey } from "./guaguaSidebar.logic";

function UnreadPill({ count }: { readonly count: number }) {
  if (count <= 0) return null;
  const label = count > 99 ? "99+" : String(count);
  return (
    <span
      data-guagua-unread-badge="true"
      aria-label={`${label} unread`}
      className="relative z-10 inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full border border-warning/25 bg-warning/16 px-1 text-3xs font-semibold leading-none text-warning tabular-nums"
    >
      {label}
    </span>
  );
}

/**
 * Isolated subscriber so unread/pending updates only re-render this small badge,
 * never the full Sidebar tree.
 */
const SidebarGuaguaLiveUnreadBadge = memo(function SidebarGuaguaLiveUnreadBadge({
  thread,
}: {
  readonly thread: EnvironmentThreadShell;
}) {
  const key = guaguaSidebarThreadKey(thread);
  const muted = useIsThreadMuted({ environmentId: thread.environmentId, threadId: thread.id });
  const localVisit = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit);
  return <UnreadPill count={Number(!muted && hasUnseenCompletion({ ...thread, lastVisitedAt }))} />;
});

/**
 * Isolated subscriber for Guagua's live working state so running transitions
 * only animate the avatar halo ring without re-rendering the sidebar tree.
 */
const SidebarGuaguaWorkingRing = memo(function SidebarGuaguaWorkingRing({
  thread,
}: {
  readonly thread: EnvironmentThreadShell;
}) {
  const threadKey = guaguaSidebarThreadKey(thread);
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const status = resolveThreadListRowStatus({ ...thread, lastVisitedAt });
  const isWorking =
    status === "preparing" ||
    status === "working" ||
    (status === "waiting" && backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks));
  if (!isWorking) return null;
  return (
    <span data-guagua-working-ring="true" aria-hidden="true" className="guagua-working-ring" />
  );
});

/**
 * Standalone fixed sidebar entry for Guagua (呱呱), pinned directly below Search.
 * Uses a frosted-glass floating island surface, an animated luminous avatar ring
 * while Guagua is actively running, and a compact unread count badge on the right.
 */
export const SidebarGuaguaEntry = memo(function SidebarGuaguaEntry({
  title,
  isActive,
  shortcutLabel,
  thread,
  unreadCount,
  isWorking,
  onSelect,
}: {
  readonly title?: string | undefined;
  readonly isActive: boolean;
  readonly shortcutLabel?: string | undefined;
  readonly thread?: EnvironmentThreadShell | null | undefined;
  /** Optional explicit override (primarily for tests); otherwise derived live from `thread`. */
  readonly unreadCount?: number | undefined;
  /** Optional explicit override (primarily for tests); otherwise derived live from `thread`. */
  readonly isWorking?: boolean | undefined;
  readonly onSelect: () => void;
}) {
  const prefetch = useThreadIntentPrefetch(
    thread && !isActive ? { environmentId: thread.environmentId, threadId: thread.id } : null,
  );
  const guaguaDisplayName = useGuaguaDisplayName();
  const customName = useGuaguaAvatarStore((state) => state.customName);
  const displayTitle = customName ?? title ?? guaguaDisplayName;

  return (
    <div className="mt-2 border-b border-sidebar-border/60 pb-2.5">
      <div
        data-active={isActive ? "true" : "false"}
        className="guagua-glass-island flex h-14 w-full items-center gap-1 rounded-xl pe-2"
      >
        <button
          type="button"
          data-guagua-sidebar-entry="true"
          data-active={isActive ? "true" : "false"}
          aria-current={isActive ? "page" : undefined}
          aria-label={shortcutLabel ? `${displayTitle} (${shortcutLabel})` : displayTitle}
          {...prefetch}
          onClick={onSelect}
          className={cn(
            "group/guagua-entry flex h-14 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl ps-3 pe-1 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isActive
              ? "text-sidebar-foreground"
              : "text-sidebar-foreground/95 hover:text-sidebar-foreground",
          )}
        >
          <span className="relative z-10 inline-flex shrink-0 items-center justify-center rounded-full shadow-sm">
            {isWorking !== undefined ? (
              isWorking ? (
                <span
                  data-guagua-working-ring="true"
                  aria-hidden="true"
                  className="guagua-working-ring"
                />
              ) : null
            ) : thread ? (
              <SidebarGuaguaWorkingRing thread={thread} />
            ) : null}
            <GuaguaAvatar size="lg" className="size-9 ring-1 ring-white/25" />
          </span>
          <span className="relative z-10 min-w-0 flex-1 truncate text-base font-semibold tracking-tight">
            {displayTitle}
          </span>
          {unreadCount !== undefined ? (
            <UnreadPill count={unreadCount} />
          ) : thread ? (
            <SidebarGuaguaLiveUnreadBadge thread={thread} />
          ) : null}
        </button>
        {thread && <SidebarManagerBadges thread={thread} onSelect={onSelect} />}
      </div>
    </div>
  );
});
