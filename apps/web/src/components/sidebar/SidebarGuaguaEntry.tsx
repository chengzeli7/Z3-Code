import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { memo } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useUiStateStore } from "~/uiStateStore";
import { cn } from "~/lib/utils";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { GuaguaAvatar } from "../chat/GuaguaAvatar";
import { summarizeGuaguaRelaySnapshot } from "../chat/guaguaRelayAdapter";
import { guaguaSidebarThreadKey } from "./guaguaSidebar.logic";

function UnreadPill({ count }: { readonly count: number }) {
  if (count <= 0) return null;
  const label = count > 99 ? "99+" : String(count);
  return (
    <span
      data-guagua-unread-badge="true"
      aria-label={`${label} unread`}
      className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full border border-warning/25 bg-warning/16 px-1 text-3xs font-semibold leading-none text-warning tabular-nums"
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
  isActive,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly isActive: boolean;
}) {
  const threadKey = guaguaSidebarThreadKey(thread);
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const hasUnreadReply = !isActive && hasUnseenCompletion({ ...thread, lastVisitedAt });

  const workflowsLive = useEnvironmentQuery(
    serverEnvironment.workflowsLive({ environmentId: thread.environmentId, input: {} }),
  );
  const pendingDecisions = summarizeGuaguaRelaySnapshot(workflowsLive.data).pendingDecisionCount;
  const totalUnread = (hasUnreadReply ? 1 : 0) + pendingDecisions;

  return <UnreadPill count={totalUnread} />;
});

/**
 * Standalone fixed sidebar entry for Guagua (呱呱), pinned directly below Search.
 * Intentionally shows only a prominent avatar + title, plus a clean unread count badge
 * on the right whenever there are unread replies or pending Guagua decisions.
 */
export const SidebarGuaguaEntry = memo(function SidebarGuaguaEntry({
  title,
  isActive,
  shortcutLabel,
  thread,
  unreadCount,
  onSelect,
}: {
  readonly title: string;
  readonly isActive: boolean;
  readonly shortcutLabel?: string | undefined;
  readonly thread?: EnvironmentThreadShell | null | undefined;
  /** Optional explicit override (primarily for tests); otherwise derived live from `thread`. */
  readonly unreadCount?: number | undefined;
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
        {unreadCount !== undefined ? (
          <UnreadPill count={unreadCount} />
        ) : thread ? (
          <SidebarGuaguaLiveUnreadBadge thread={thread} isActive={isActive} />
        ) : null}
      </button>
    </div>
  );
});
