import { useReasoningText } from "../../state/entities";
import { AssistantTurnAvatar } from "./ChatAvatar";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import * as DateTime from "effect/DateTime";
import type { EnvironmentId } from "@t3tools/contracts";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { V2LifecycleRow } from "./V2LifecycleRow";
import {
  deriveThinkingStallState,
  flushThrottledStageState,
  formatLongThinkingLabel,
  formatLongThinkingStageLabel,
  INITIAL_THROTTLED_STAGE_STATE,
  LONG_THINKING_HINT_THRESHOLD_SECONDS,
  LONG_THINKING_INTERRUPT_THRESHOLD_SECONDS,
  nextThrottledStageState,
  resolveReasoningStageTitle,
  type SubagentWaitSummary,
  type ThinkingStallState,
  type ThrottledStageState,
} from "./thinkingStatus.logic";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import {
  type WorkEntryIconName,
  toolGroupSummaryIconName,
  workEntryIconName,
} from "@t3tools/client-runtime/work-log/entry-icon";
import { MANAGER_AVATAR_CLASS_NAME } from "./chatAvatar.logic";
import { WorkLogButton, WorkLogList, WorkLogRow } from "./WorkLog";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts";
import { type ToolActivityIcon } from "@t3tools/contracts";
import {
  resolveViewedImageAsset,
  workEntriesViewedImagePaths,
} from "@t3tools/client-runtime/work-log/presentation";
import { resolveWorkGroupScrollAnchor } from "@t3tools/client-runtime/work-log/scroll-anchor";
import { useAssetUrls } from "~/assets/assetUrls";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { tickTextContent } from "~/lib/tickTextContent";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { memo, use, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { workEntryDisplayIndicatesToolFailure } from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { escapeAsterisksOutsideMath } from "~/markdown/wordsHast";
import { assetMediaActionsSource } from "./ChatMarkdownMedia";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  Minimize2Icon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import {
  SUBAGENT_WAIT_GROUP_ID,
  liveWorkEntryLabel,
  resolveWorkGroupScrollIndex,
  shouldFollowWorkGroupAppend,
  workEntryIsVisibleInGroup,
  streamingReasoningId,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { cn } from "~/lib/utils";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  type WorkGroupViewedImage,
  type TimelineWorkEntry,
  type TimelineRow,
} from "./timelineRowContext";
import { ProviderStartingIcon } from "./ProviderStartingIcon";
import { TimelineRowTimestamp, ActivityShimmerOverlay } from "./TimelineRowParts";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  useThreadReadTarget,
  threadReadLabel,
  ThreadReadLabel,
  ReasoningTraceContent,
  SimpleWorkEntryRow,
} from "./TimelineWorkEntryRow";
import { sliceThoughtPreviewSource, thoughtPreviewMarkdown } from "./TimelineWorkEntryRow.logic";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import { useMcpServerIcon } from "./McpServerIconsContext";

export const WorkGroupSection = memo(function WorkGroupSection({
  anchorKey,
  groupedEntries,
  isExpandedToolGroup,
  displayLabel,
}: {
  anchorKey: string;
  groupedEntries: Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"];
  isExpandedToolGroup: boolean;
  displayLabel?: string | undefined;
}) {
  const { workspaceRoot, routeThreadKey } = use(TimelineRowCtx);
  const gt = useGT();
  const nonEmptyEntries = groupedEntries.filter(
    (entry) => entry.itemType !== "reasoning" || workEntryIsVisibleInGroup(entry),
  );

  if (nonEmptyEntries.length === 0) return null;
  if (isExpandedToolGroup && nonEmptyEntries.every((entry) => entry.itemType === "reasoning")) {
    return <ReasoningTraceContent entries={nonEmptyEntries} />;
  }
  if (isExpandedToolGroup) {
    return (
      <ExpandedWorkGroupEntries
        key={`${routeThreadKey}:${anchorKey}`}
        anchorKey={anchorKey}
        entries={nonEmptyEntries}
        groupedEntries={groupedEntries}
        workspaceRoot={workspaceRoot}
      />
    );
  }

  return (
    <section aria-label={gt`Activity`}>
      {nonEmptyEntries.map((workEntry) => (
        <SimpleWorkEntryRow
          key={workEntry.id}
          workEntry={workEntry}
          workspaceRoot={workspaceRoot}
          displayLabel={displayLabel}
          groupAnchorKey={anchorKey}
        />
      ))}
    </section>
  );
});

function WorkingTimer({ createdAt }: { createdAt: string }) {
  const m = useMessages();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  return (
    <span
      ref={tickTextContent(
        () => formatWorkingTimerNow(createdAt, activeThreadEnvironmentId, m),
        true,
      )}
      className="tabular-nums"
    />
  );
}

const groupedWorkEntryHeight = 28;
const workGroupOverflowAllowance = 2 * groupedWorkEntryHeight;
const workGroupOverflowAllowanceVar = "--work-group-overflow-allowance";

// The thumbnail strip below the group is its own virtualized row, so the gallery an expanded
// entry opens is built from the same entries rather than from the strip's mounted images.
function useWorkGroupViewedImages(
  groupedEntries: ReadonlyArray<TimelineWorkEntry>,
): ReadonlyArray<WorkGroupViewedImage> {
  const { threadRef, workspaceRoot, activeThreadEnvironmentId } = use(TimelineRowCtx);
  const gt = useGT();
  const fallbackName = gt({ context: "fallback name of an image without alt text" })`image`;
  const viewed = threadRef
    ? workEntriesViewedImagePaths(groupedEntries).flatMap((path) => {
        const asset = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return asset ? [{ path, asset }] : [];
      })
    : [];
  const environmentId = threadRef?.environmentId ?? activeThreadEnvironmentId;
  const urls = useAssetUrls(
    environmentId,
    viewed.map(({ asset }) => asset.resource),
  );
  return viewed.map(({ path, asset }, index) => {
    const url = urls[index];
    if (!url) return { path, item: null };
    const src = url + asset.srcFragment;
    const name = asset.alt.trim() || fallbackName;
    return {
      path,
      item: {
        src,
        name,
        actionsSource: assetMediaActionsSource({
          environmentId,
          resource: asset.resource,
          kind: "image",
          name: asset.alt || fallbackName,
          src,
          workspaceRoot,
        }),
      },
    };
  });
}

function ExpandedWorkGroupEntries({
  anchorKey,
  entries,
  groupedEntries,
  workspaceRoot,
}: {
  anchorKey: string;
  entries: TimelineWorkEntry[];
  groupedEntries: ReadonlyArray<TimelineWorkEntry>;
  workspaceRoot: string | undefined;
}) {
  const { workGroupViewState: viewState, onToggleWorkEntry } = use(TimelineRowCtx);
  const gt = useGT();
  const [initialScrollIndex] = useState(() =>
    resolveWorkGroupScrollIndex(entries, viewState.scrollPositions.get(anchorKey)),
  );
  const [restoringPosition, setRestoringPosition] = useState(initialScrollIndex !== undefined);
  const listRef = useRef<LegendListRef>(null);
  const [expandedContentHeight, setExpandedContentHeight] = useState(0);
  const [fades, setFades] = useState({ top: false, bottom: false, viewportHeight: 0 });
  const [appendState, setAppendState] = useState({ entries, follow: false });
  // Capture the pre-change edge once per incoming array, before new layout
  // metrics arrive. Edge/viewport changes never turn a status update into a follow.
  if (appendState.entries !== entries) {
    setAppendState({
      entries,
      follow:
        fades.viewportHeight > 0 &&
        shouldFollowWorkGroupAppend(appendState.entries, entries, fades.bottom ? Infinity : 0),
    });
  }

  const viewedImages = useWorkGroupViewedImages(groupedEntries);
  const groupView = {
    state: viewState,
    viewedImages,
    onToggleEntry: () => onToggleWorkEntry(anchorKey),
  };
  const updateScrollFades = useStableCallback(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    const distanceFromEnd = element.scrollHeight - element.clientHeight - element.scrollTop;
    const viewportHeight = element.clientHeight;
    const top = element.scrollTop > 1;
    const bottom = distanceFromEnd > 1;
    setFades((previous) =>
      previous.top === top &&
      previous.bottom === bottom &&
      previous.viewportHeight === viewportHeight
        ? previous
        : { top, bottom, viewportHeight },
    );
  });

  const handleScroll = () => {
    const state = listRef.current?.getState();
    const position = state && resolveWorkGroupScrollAnchor(state);
    if (position) {
      viewState.scrollPositions.set(anchorKey, {
        entryId: position.rowId,
        offset: position.offsetWithinRow,
      });
    }
    updateScrollFades();
  };

  const handleLoad = () => {
    const list = listRef.current;
    const element = list?.getScrollableNode();
    if (initialScrollIndex && list && element) {
      // Bootstrap can report the restored target before the DOM has applied it.
      // Reconcile once at load, before releasing the measured anchor row.
      const offset = Math.max(
        0,
        Math.min(list.getState().scroll, element.scrollHeight - element.clientHeight),
      );
      if (Math.abs(element.scrollTop - offset) > 1) {
        void list.scrollToOffset({ offset, animated: false });
      }
    }
    setRestoringPosition(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the list and its content to set the height limit and scroll fades
  useLayoutEffect(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    let hasAllowance = false;
    const setAllowance = (allowed: boolean) => {
      hasAllowance = allowed;
      element.style.setProperty(
        workGroupOverflowAllowanceVar,
        `${allowed ? workGroupOverflowAllowance : 0}px`,
      );
    };
    const overflow = () => element.scrollHeight - element.clientHeight;
    const updateLayout = () => {
      // Fractional zoom can round scrollHeight 1px above clientHeight on content that fits.
      if (!hasAllowance && overflow() <= workGroupOverflowAllowance - 1) setAllowance(true);
      // Content can measure taller with the allowance than without it, so it is checked once
      // applied; otherwise each resize it causes would undo it and the list would never settle.
      if (hasAllowance && overflow() > 1) setAllowance(false);
      updateScrollFades();
    };
    updateLayout();
    const content = element.firstElementChild;
    return observeResize(content ? [element, content] : element, updateLayout);
  }, [updateScrollFades]);

  const renderEntry = ({ item }: { item: TimelineWorkEntry }) => (
    <div className="min-h-7">
      <SimpleWorkEntryRow key={item.id} workEntry={item} workspaceRoot={workspaceRoot} />
    </div>
  );

  const updateExpandedContentHeight = () => {
    const state = listRef.current?.getState();
    let height = 0;
    for (const entryId of viewState.expandedEntries) {
      if (state?.indexByKey(entryId) === undefined) continue;
      height += Math.max(
        0,
        (state.sizes.get(entryId) ?? groupedWorkEntryHeight) - groupedWorkEntryHeight,
      );
    }
    setExpandedContentHeight(height);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads expanded row sizes from LegendList's measured state after layout
  useLayoutEffect(updateExpandedContentHeight, [entries, updateExpandedContentHeight]);

  return (
    <WorkGroupViewCtx value={groupView}>
      <WorkLogList>
        <LegendList
          ref={listRef}
          data={entries}
          extraData={workspaceRoot}
          keyExtractor={workEntryKey}
          renderItem={renderEntry}
          estimatedItemSize={groupedWorkEntryHeight}
          drawDistance={240}
          recycleItems
          {...(initialScrollIndex ? { initialScrollIndex } : {})}
          maintainScrollAtEnd={
            appendState.follow ? { animated: false, on: { dataChange: true } } : false
          }
          maintainScrollAtEndThreshold={1 / Math.max(1, fades.viewportHeight)}
          // Measure the restored row even when an intra-row offset puts its
          // estimated bounds outside the list's small bootstrap render window.
          {...(restoringPosition && initialScrollIndex
            ? { alwaysRender: { indices: [initialScrollIndex.index] } }
            : {})}
          maintainVisibleContentPosition
          onLoad={handleLoad}
          onScroll={handleScroll}
          onLayout={updateScrollFades}
          onItemSizeChanged={updateExpandedContentHeight}
          tabIndex={0}
          role="region"
          aria-label={gt`Tool calls`}
          data-tool-group-scroll
          style={{
            maxHeight: `calc(min(18rem, 50dvh) + ${expandedContentHeight}px + var(${workGroupOverflowAllowanceVar}, 0px))`,
          }}
          className={cn(
            "scrollbar-gutter-stable scroll-py-6 overflow-x-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
            getVirtualizedScrollFadeClassName(fades),
          )}
        />
      </WorkLogList>
    </WorkGroupViewCtx>
  );
}

const workEntryKey = (entry: TimelineWorkEntry) => entry.id;

export function WorkDisclosure({
  expanded,
  loading,
  onToggle,
  agents,
  label,
}: {
  expanded: boolean;
  loading?: boolean;
  onToggle: () => void;
  agents: Extract<TimelineRow, { kind: "turn-fold" }>["agents"];
  label: ReactNode;
}) {
  const gt = useGT();
  const count = agents?.running ?? 0;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      data-scroll-anchor-ignore
      onClick={onToggle}
      aria-busy={loading}
      className="flex min-w-0 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm leading-relaxed text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      <span>
        {label}
        {!expanded && count > 0 ? (
          <>
            {" "}
            ·{" "}
            {gt`${plural({ count }, { one: part`${{ count }} active agent`, other: part`${{ count }} active agents` })}`}
          </>
        ) : null}
      </span>
      <Chevron className="size-3.5 shrink-0" />
    </button>
  );
}

export function WorkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "working" }> }) {
  const ctx = use(TimelineRowCtx);
  const { onToggleWorkGroup } = ctx;
  const { isCompacting, isPreparingWorktree, backgroundWorktreeSetup, managerWaitAvatarSrc } =
    use(TimelineRowActivityCtx);
  const compacting = row.compacting === true || isCompacting;
  const shimmer = isPreparingWorktree || compacting;
  const label = isPreparingWorktree ? (
    <T>Setting up worktree…</T>
  ) : compacting ? (
    <CompactingLabel createdAt={row.createdAt} />
  ) : ctx.managerChat ? (
    <T>In progress</T>
  ) : row.createdAt ? (
    <T>
      Working for <WorkingTimer createdAt={row.createdAt} />
    </T>
  ) : (
    <T>Working...</T>
  );
  const agents = row.agents;
  return (
    <div className="relative border-b border-border/60 pb-2 pt-1">
      {ctx.chatAvatars && row.showAssistantAvatar && !compacting ? (
        <AssistantTurnAvatar
          guaguaAvatarSrc={managerWaitAvatarSrc}
          environmentId={ctx.activeThreadEnvironmentId}
          runId={row.runId ?? null}
          runs={ctx.runs}
          isGuaguaManager={ctx.isGuaguaManager === true}
          avatarShape={ctx.chatAvatars.shape}
          className="top-0.5"
        />
      ) : null}
      <div
        className={cn(
          "flex min-w-0 gap-2 text-sm leading-relaxed text-muted-foreground tabular-nums",
          agents ? "min-h-6 items-center" : "h-6 items-baseline px-1",
        )}
      >
        {agents ? (
          <WorkDisclosure
            label={label}
            expanded={agents.expanded}
            agents={ctx.managerChat ? undefined : agents}
            onToggle={() => onToggleWorkGroup(agents.groupId, row.id)}
          />
        ) : (
          <span
            ref={shimmer ? observeVisibleAnimation : undefined}
            className="relative shrink-0 overflow-hidden whitespace-nowrap"
          >
            {label}
            {shimmer ? <ActivityShimmerOverlay>{label}</ActivityShimmerOverlay> : null}
          </span>
        )}
        {backgroundWorktreeSetup ? (
          <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
        ) : null}
      </div>
    </div>
  );
}

function BackgroundWorktreeSetupChip({ snapshot }: { snapshot: WorktreeSetupSnapshot }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const terminalId = snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  const scriptName = snapshot.setupScript?.name ?? gt`Setup script`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="micro"
            className="ml-auto min-w-0 shrink-0"
            aria-label={gt`Background setup is still running: ${{ scriptName }}. Show setup progress.`}
          />
        }
      >
        <Spinner className="size-3 shrink-0" />
        <span className="truncate">
          <T>Background setup</T>
        </span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
        <WorktreeSetupCard
          snapshot={snapshot}
          embedded
          onCancel={null}
          onWorkLocally={null}
          onOpenTerminal={onOpenTerminal}
        />
      </PopoverPopup>
    </Popover>
  );
}

function CompactingLabel({ createdAt }: { createdAt: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Minimize2Icon aria-hidden="true" className="size-3" />
      {createdAt ? (
        <span>
          <T>
            Compacting for <WorkingTimer createdAt={createdAt} />
          </T>
        </span>
      ) : (
        <T>Compacting…</T>
      )}
    </span>
  );
}

function parseServerClampedMs(iso: string | null | undefined, serverNowMs: number): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(parsed, serverNowMs);
}

function useThrottledStageLabel(candidate: string): string {
  const [displayed, setDisplayed] = useState(() => candidate.trim());
  const displayedRef = useRef(displayed);
  const stateRef = useRef<ThrottledStageState | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules wall-clock window.setTimeout throttling (>=1.5s) for live thought stage transitions
  useEffect(() => {
    const nowMs = Date.now();
    const baseState =
      stateRef.current ??
      nextThrottledStageState(INITIAL_THROTTLED_STAGE_STATE, displayedRef.current, nowMs);
    const next = nextThrottledStageState(baseState, candidate, nowMs);
    stateRef.current = next;

    if (next.pendingDueAtMs !== null) {
      const delay = Math.max(0, next.pendingDueAtMs - nowMs);
      const timer = window.setTimeout(() => {
        const current = stateRef.current;
        if (!current) return;
        const flushed = flushThrottledStageState(current, Date.now());
        stateRef.current = flushed;
        displayedRef.current = flushed.displayed;
        setDisplayed(flushed.displayed);
      }, delay);
      return () => window.clearTimeout(timer);
    }

    if (next.displayed === displayedRef.current) {
      return undefined;
    }

    const immediateTimer = window.setTimeout(() => {
      displayedRef.current = next.displayed;
      setDisplayed(next.displayed);
    }, 0);
    return () => window.clearTimeout(immediateTimer);
  }, [candidate]);

  return displayed;
}

const NORMAL_THINKING_STALL_STATE: ThinkingStallState = {
  phase: "normal",
  stallSeconds: 0,
  elapsedSeconds: 0,
};

function useThinkingStallState(input: {
  readonly active: boolean;
  readonly progressKey: string;
  readonly showElapsed: boolean;
  readonly phaseStartedAt: string | null | undefined;
  readonly displayStartedAt: string | null | undefined;
  readonly environmentId: EnvironmentId;
}): ThinkingStallState {
  const { active, progressKey, phaseStartedAt, displayStartedAt, environmentId, showElapsed } =
    input;
  const [stall, setStall] = useState<ThinkingStallState>(NORMAL_THINKING_STALL_STATE);
  const trackerRef = useRef<{
    progressKey: string;
    phaseStartedAt: string | null;
    stallSinceMs: number;
    displayStartedAtMs: number;
  } | null>(null);

  const syncProgress = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish committed progress to the running wall-clock timer without replacing its visibility listener
  useEffect(() => {
    if (!active) return;
    const nowAtMount = toServerClock(environmentId, Date.now());
    const normalizedPhaseStartedAt = phaseStartedAt ?? null;
    const existing = trackerRef.current;
    if (existing === null || existing.phaseStartedAt !== normalizedPhaseStartedAt) {
      const phaseMs = parseServerClampedMs(normalizedPhaseStartedAt, nowAtMount) ?? nowAtMount;
      const displayMs = parseServerClampedMs(displayStartedAt, nowAtMount) ?? phaseMs;
      trackerRef.current = {
        progressKey,
        phaseStartedAt: normalizedPhaseStartedAt,
        stallSinceMs: phaseMs,
        displayStartedAtMs: displayMs,
      };
    } else if (existing.progressKey !== progressKey) {
      const displayMs =
        parseServerClampedMs(displayStartedAt, nowAtMount) ?? existing.displayStartedAtMs;
      trackerRef.current = {
        progressKey,
        phaseStartedAt: normalizedPhaseStartedAt,
        stallSinceMs: nowAtMount,
        displayStartedAtMs: displayMs,
      };
    }

    if (existing !== trackerRef.current) syncProgress.current?.();
  }, [active, progressKey, phaseStartedAt, displayStartedAt, environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to wall-clock timers, secondTick, and document visibilitychange while thinking is active
  useEffect(() => {
    if (!active) return;
    let wakeTimer: number | undefined;
    let unsubscribeTick: (() => void) | undefined;

    const clearSchedules = () => {
      if (wakeTimer !== undefined) {
        window.clearTimeout(wakeTimer);
        wakeTimer = undefined;
      }
      unsubscribeTick?.();
      unsubscribeTick = undefined;
    };

    const publish = (serverNow: number) => {
      const tracker = trackerRef.current;
      if (!tracker) return;
      const next = deriveThinkingStallState({
        stallSinceMs: tracker.stallSinceMs,
        displayStartedAtMs: tracker.displayStartedAtMs,
        nowMs: serverNow,
      });
      setStall((current) =>
        current.phase === next.phase &&
        current.stallSeconds === next.stallSeconds &&
        current.elapsedSeconds === next.elapsedSeconds
          ? current
          : next,
      );
    };

    const sync = (fromEventOrTimer: boolean) => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        clearSchedules();
        return;
      }
      const tracker = trackerRef.current;
      if (!tracker) return;
      const serverNow = toServerClock(environmentId, Date.now());
      const stallMs = serverNow - tracker.stallSinceMs;
      // The manager only needs to wake when interruption becomes available.
      const thresholdMs =
        (showElapsed
          ? LONG_THINKING_HINT_THRESHOLD_SECONDS
          : LONG_THINKING_INTERRUPT_THRESHOLD_SECONDS) * 1_000;
      if (stallMs < thresholdMs) {
        unsubscribeTick?.();
        unsubscribeTick = undefined;
        if (wakeTimer !== undefined) window.clearTimeout(wakeTimer);
        if (fromEventOrTimer) {
          publish(serverNow);
        } else if (!showElapsed) {
          // New progress invalidates a previous interrupt hint immediately.
          setStall(NORMAL_THINKING_STALL_STATE);
        }
        wakeTimer = window.setTimeout(
          () => {
            wakeTimer = undefined;
            sync(true);
          },
          Math.max(50, thresholdMs - stallMs + 25),
        );
        return;
      }
      if (wakeTimer !== undefined) {
        window.clearTimeout(wakeTimer);
        wakeTimer = undefined;
      }
      if (fromEventOrTimer) {
        publish(serverNow);
      } else {
        wakeTimer = window.setTimeout(() => {
          wakeTimer = undefined;
          // Progress since mount may require a new deadline instead of an immediate hint.
          sync(true);
        }, 0);
      }
      if (!showElapsed) return;
      unsubscribeTick =
        unsubscribeTick ??
        secondTick.subscribe(() => {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
          publish(toServerClock(environmentId, Date.now()));
        });
    };

    // An earlier wake will re-read the latest progress and schedule the remaining delay.
    syncProgress.current = () => {
      if (wakeTimer === undefined || unsubscribeTick !== undefined) sync(true);
    };
    const handleVisibilityChange = () => sync(true);
    sync(false);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      syncProgress.current = null;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearSchedules();
    };
  }, [active, environmentId, showElapsed]);

  return active ? stall : NORMAL_THINKING_STALL_STATE;
}

function ThinkingInterruptHint({
  onInterrupt,
  canOperateThread,
}: {
  readonly onInterrupt: (() => void) | undefined;
  readonly canOperateThread: boolean;
}) {
  const gt = useGT();
  if (!onInterrupt || !canOperateThread) {
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
        <T>Taking a while</T>
      </span>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="micro"
      className="shrink-0"
      aria-label={gt`Interrupt thinking`}
      onClick={(event) => {
        event.stopPropagation();
        onInterrupt();
      }}
    >
      <SquareIcon aria-hidden="true" className="size-2.5 fill-current" />
      <T>Interrupt</T>
    </Button>
  );
}

function SubagentWaitTimelineRow({
  rowId,
  expanded,
  label,
  subagentWait,
  live,
}: {
  readonly rowId: string;
  readonly expanded: boolean;
  readonly label: string;
  readonly subagentWait: SubagentWaitSummary;
  readonly live: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <Collapsible
      open={expanded}
      onOpenChange={(open) => {
        if (open !== expanded) ctx.onToggleWorkGroup(SUBAGENT_WAIT_GROUP_ID, rowId);
      }}
      data-subagent-wait-row
    >
      <CollapsibleTrigger
        aria-label={label}
        aria-expanded={expanded}
        className="group/live-work flex min-h-6 w-full max-w-full cursor-pointer items-center gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <LiveActivityRow label={label} iconName="bot" active={live} shimmer={live} />
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
            expanded && "rotate-180",
          )}
        />
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        {expanded ? (
          <div className="mt-1 mb-1 rounded-lg border border-border/60 bg-card/30 p-1">
            {subagentWait.subagents.map(({ item }) => (
              <V2LifecycleRow
                key={item.id}
                environmentId={ctx.activeThreadEnvironmentId}
                item={item}
                runs={ctx.runs}
                onOpenThread={ctx.onOpenThread}
              />
            ))}
          </div>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function ManagerThinking({ showAvatar }: { readonly showAvatar: boolean }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { latestRunId, managerWaitAvatarSrc } = use(TimelineRowActivityCtx);
  const bubble = (
    <span
      ref={observeVisibleAnimation}
      data-manager-thinking=""
      role="img"
      aria-label={gt`Thinking`}
      className="flex h-9 w-fit shrink-0 items-center rounded-full bg-foreground/7 px-4 text-muted-foreground dark:bg-foreground/12"
    >
      <span aria-hidden className="flex gap-1.25">
        <span />
        <span />
        <span />
      </span>
    </span>
  );
  // Laid out like the assistant reply that replaces it: same inset, same gutter avatar, and
  // enough height that the list never clips the 40px avatar.
  return (
    <div className="relative min-h-12 px-1 pt-1.5 pb-0.5">
      {ctx.chatAvatars && showAvatar ? (
        <AssistantTurnAvatar
          guaguaAvatarSrc={managerWaitAvatarSrc}
          environmentId={ctx.activeThreadEnvironmentId}
          runId={latestRunId}
          runs={ctx.runs}
          isGuaguaManager
          avatarShape={ctx.chatAvatars.shape}
          className={MANAGER_AVATAR_CLASS_NAME}
        />
      ) : null}
      {bubble}
    </div>
  );
}

/** Says a turn stopped short, right where its answer should have been. */
export function ManagerUnfinishedNote({
  row,
}: {
  readonly row: Extract<TimelineRow, { kind: "manager-unfinished" }>;
}) {
  const gt = useGT();
  const reason =
    row.outcome === "interrupted"
      ? gt({ context: "why a reply is unfinished" })`Stopped`
      : row.outcome === "usage_limit"
        ? gt`Usage limit reached`
        : row.reason;
  return (
    <p
      className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-muted-foreground"
      {...(row.reason ? { title: row.reason } : {})}
    >
      <CircleAlertIcon
        aria-hidden
        className={cn("size-3.5 shrink-0", row.outcome !== "interrupted" && "text-destructive")}
      />
      <span className="shrink-0">
        <T>This one wasn't finished</T>
      </span>
      {reason ? <span className="min-w-0 truncate opacity-80">· {reason}</span> : null}
    </p>
  );
}

function ActiveThinkingTimelineRow({
  row,
  live,
}: {
  readonly row: Extract<TimelineRow, { kind: "thinking" }>;
  readonly live: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const { liveAnswerPreview, providerStartingLabel, providerStarting } =
    use(TimelineRowActivityCtx);
  const rawStageLabel =
    providerStartingLabel !== null ? "" : (row.label ?? liveAnswerPreview ?? "");
  const throttledStageLabel = useThrottledStageLabel(rawStageLabel);
  const stall = useThinkingStallState({
    showElapsed: !ctx.managerChat,
    active: live && providerStartingLabel === null,
    progressKey: `${row.groupId ?? ""}\0${rawStageLabel}`,
    phaseStartedAt: row.phaseStartedAt ?? row.createdAt,
    displayStartedAt: row.phaseStartedAt ?? row.createdAt,
    environmentId: ctx.activeThreadEnvironmentId,
  });

  const resolvedLabel =
    providerStartingLabel !== null
      ? m(providerStartingLabel)
      : stall.phase !== "normal"
        ? throttledStageLabel.length > 0
          ? formatLongThinkingStageLabel(throttledStageLabel, stall.elapsedSeconds, m)
          : formatLongThinkingLabel(stall.elapsedSeconds, m)
        : throttledStageLabel.length > 0
          ? throttledStageLabel
          : gt`Thinking`;

  const activity = (
    <LiveActivityRow
      label={resolvedLabel}
      iconName="brain"
      iconNode={
        providerStarting === null ? undefined : (
          <ProviderStartingIcon
            environmentId={ctx.activeThreadEnvironmentId ?? null}
            instanceId={providerStarting.instanceId}
            driver={providerStarting.driver}
          />
        )
      }
      active={live}
      shimmer={live}
    />
  );

  const showInterruptHint =
    live && providerStartingLabel === null && stall.phase === "interruptible";
  const { groupId } = row;
  if (groupId === undefined) {
    if (!showInterruptHint) return activity;
    return (
      <div className="flex min-h-6 w-full max-w-full items-center gap-2">
        <div className="min-w-0 max-w-full">{activity}</div>
        <ThinkingInterruptHint
          onInterrupt={ctx.onInterrupt}
          canOperateThread={ctx.canOperateThread}
        />
      </div>
    );
  }
  const disclosureButton = (
    <button
      type="button"
      className="group/live-work flex min-h-6 min-w-0 flex-1 max-w-full cursor-pointer items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      aria-expanded={row.expanded === true}
      onClick={() => ctx.onToggleWorkGroup(groupId, row.id)}
    >
      {activity}
    </button>
  );
  if (!showInterruptHint) return disclosureButton;
  return (
    <div className="flex min-h-6 w-full max-w-full items-center gap-2">
      {disclosureButton}
      <ThinkingInterruptHint
        onInterrupt={ctx.onInterrupt}
        canOperateThread={ctx.canOperateThread}
      />
    </div>
  );
}

export function ThinkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "thinking" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { isCompacting, isPreparingWorktree, providerStartingLabel } = use(TimelineRowActivityCtx);
  if (isPreparingWorktree || isCompacting) return <WorkLogRow label="" />;
  // A failed group keeps this disclosure while an approval waits, but nothing is thinking then.
  const live = ctx.pendingApprovals.size === 0;
  if (row.subagentWait !== undefined && providerStartingLabel === null) {
    return (
      <SubagentWaitTimelineRow
        rowId={row.id}
        expanded={row.expanded === true}
        label={ctx.managerChat ? gt`Details` : (row.label ?? gt`Waiting on a subagent`)}
        subagentWait={row.subagentWait}
        live={live}
      />
    );
  }
  return <ActiveThinkingTimelineRow row={row} live={live} />;
}

function LiveActivityRow({
  label,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  active = false,
  shimmer = false,
}: {
  label: ReactNode;
  iconName?: WorkEntryIconName;
  /** Replaces the named icon. */
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  active?: boolean;
  shimmer?: boolean;
}) {
  const animated = active && !failed;
  const showShimmer = animated && shimmer;
  return (
    <div
      ref={animated ? observeVisibleAnimation : undefined}
      className="relative min-h-6 w-fit max-w-full min-w-0 overflow-hidden rounded-md text-sm leading-relaxed"
    >
      <LiveActivityContent
        label={label}
        iconName={iconName}
        iconNode={iconNode}
        toolIcon={toolIcon}
        failed={failed}
        announceFailure={failed}
        active={animated && !shimmer}
      />
      {showShimmer ? (
        <ActivityShimmerOverlay>
          <LiveActivityContent
            label={label}
            iconName={iconName}
            iconNode={iconNode}
            toolIcon={toolIcon}
            highlighted
          />
        </ActivityShimmerOverlay>
      ) : null}
    </div>
  );
}

function LiveActivityContent({
  label,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  announceFailure = false,
  active = false,
  highlighted = false,
}: {
  label: ReactNode;
  iconName: WorkEntryIconName | undefined;
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  announceFailure?: boolean;
  active?: boolean;
  highlighted?: boolean;
}) {
  const gt = useGT();
  const showTrailingFailureMark =
    failed && iconName !== undefined && !toolIconAcceptsTint(toolIcon);

  return (
    <WorkLogRow
      icon={
        iconName ? (
          <span
            className={cn(
              "flex size-4 items-center justify-center",
              failed
                ? failedToolIconClassName
                : highlighted
                  ? "text-foreground"
                  : "text-icon-muted",
            )}
            role={announceFailure ? "img" : undefined}
            aria-label={announceFailure ? gt`Tool call failed` : undefined}
          >
            {iconNode ? (
              <span className={cn("flex", !highlighted && "opacity-70")}>{iconNode}</span>
            ) : (
              <ToolActivityIconView
                icon={toolIcon}
                fallbackName={iconName}
                className="block size-4 shrink-0 stroke-2"
                muted={!highlighted}
              />
            )}
          </span>
        ) : null
      }
      label={
        <span
          className={cn(
            "block truncate",
            highlighted && "text-foreground",
            active && "live-tool-shine",
          )}
        >
          {label}
        </span>
      }
      trailing={
        showTrailingFailureMark ? (
          <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
        ) : null
      }
    />
  );
}

export function LiveWorkEntryTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-live" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const item = row.entry.projectedItem?.item;
  const pendingApproval =
    item?.type === "approval_request" ? ctx.pendingApprovals.get(item.requestId) : undefined;
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;
  return <ActiveLiveWorkEntryTimelineRow row={row} />;
}

function ActiveLiveWorkEntryTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-live" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(row.entry.toolSource?.key);
  const gt = useGT();
  const m = useMessages();
  const threadTarget = useThreadReadTarget(
    row.entry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const label = liveWorkEntryLabel(row.entry, ctx.workspaceRoot, row.active, m, ctx.windowsHost);
  const threadLabel = threadReadLabel(label, row.entry, threadTarget, m);

  const failed = workEntryDisplayIndicatesToolFailure(row.entry);
  const entryId = streamingReasoningId(row.entry);
  const liveText = useReasoningText(ctx.threadRef, entryId);
  const otherThought = useReasoningText(
    ctx.threadRef,
    !row.expanded && row.thought !== row.entry ? streamingReasoningId(row.thought) : undefined,
  );
  const thoughtText = row.entry === row.thought ? liveText : otherThought;
  const detail = liveText ?? row.entry.detail;
  const rawThoughtLine =
    row.thought && !row.expanded
      ? resolveReasoningStageTitle(
          thoughtText === null ? row.thought : { ...row.thought, detail: thoughtText },
        )
      : "";
  const thoughtLine = useThrottledStageLabel(rawThoughtLine);
  const thoughtIsStatus = thoughtLine !== "" && row.entry === row.thought;
  const isActiveReasoning = row.active && !failed && row.entry.itemType === "reasoning";
  const projectedItem = row.entry.projectedItem?.item;
  const reasoningStartedAt =
    projectedItem?.type === "reasoning" && projectedItem.startedAt !== null
      ? DateTime.formatIso(projectedItem.startedAt)
      : row.entry.createdAt;
  const reasoningUpdatedAt =
    projectedItem?.type === "reasoning"
      ? DateTime.formatIso(projectedItem.updatedAt)
      : row.entry.createdAt;
  const reasoningStall = useThinkingStallState({
    showElapsed: !ctx.managerChat,
    active: isActiveReasoning,
    progressKey: `${row.entry.id}\0${rawThoughtLine}\0${detail?.length ?? 0}`,
    phaseStartedAt: reasoningUpdatedAt,
    displayStartedAt: reasoningStartedAt,
    environmentId: ctx.activeThreadEnvironmentId,
  });

  const showInterruptHint = isActiveReasoning && reasoningStall.phase === "interruptible";
  const statusLabel: ReactNode = thoughtIsStatus ? (
    row.active ? (
      reasoningStall.phase !== "normal" ? (
        formatLongThinkingLabel(reasoningStall.elapsedSeconds, m)
      ) : (
        gt`Thinking`
      )
    ) : (
      gt`Thought`
    )
  ) : row.entry.itemType === "reasoning" ? (
    isActiveReasoning && reasoningStall.phase !== "normal" ? (
      formatLongThinkingLabel(reasoningStall.elapsedSeconds, m)
    ) : (
      <ChatMarkdown
        inline
        text={sliceThoughtPreviewSource(detail ?? label)}
        cwd={ctx.markdownCwd}
        parseRawHtml={false}
        extensions={
          row.active
            ? thoughtPreviewMarkdown(gt`Thinking`, "text")
            : thoughtPreviewMarkdown(gt`Thought`, "text")
        }
      />
    )
  ) : threadLabel ? (
    <ThreadReadLabel label={threadLabel} linked={false} />
  ) : (
    label
  );

  const disclosureButton = (
    <button
      type="button"
      className={cn(
        "group/live-work flex min-w-0 max-w-full cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        showInterruptHint ? "flex-1" : "w-full",
        thoughtLine ? "flex-col items-start" : "min-h-6 items-center",
      )}
      aria-label={
        failed
          ? gt`${{ label: `${thoughtLine ? `${thoughtLine} ` : ""}${threadLabel?.text ?? label}` }}, tool call failed`
          : undefined
      }
      aria-expanded={row.expanded}
      onClick={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
    >
      {thoughtLine ? (
        <WorkLogRow
          icon={
            <span className="flex size-4 items-center justify-center text-icon-muted">
              <ToolActivityIconView
                icon={undefined}
                fallbackName="brain"
                className="block size-4 shrink-0 stroke-2"
                muted
              />
            </span>
          }
          label={
            <span className="line-clamp-4">
              <ChatMarkdown
                inline
                text={escapeAsterisksOutsideMath(thoughtLine)}
                cwd={ctx.markdownCwd}
                parseRawHtml={false}
                extensions={thoughtPreviewMarkdown(gt`Thought`, "text")}
              />
            </span>
          }
          wrapLabel
        />
      ) : null}
      <LiveActivityRow
        label={statusLabel}
        iconName={workEntryIconName(row.entry)}
        toolIcon={row.entry.toolIcon ?? row.entry.toolSource?.icon ?? serverIcon}
        failed={failed}
        active={row.active}
      />
    </button>
  );

  if (!showInterruptHint) return disclosureButton;
  return (
    <div className="flex w-full max-w-full items-end gap-2">
      {disclosureButton}
      <ThinkingInterruptHint
        onInterrupt={ctx.onInterrupt}
        canOperateThread={ctx.canOperateThread}
      />
    </div>
  );
}

export function WorkGroupToggleTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-toggle" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(row.toolSourceKey);
  return (
    <WorkGroupHeader
      label={row.summary}
      iconName={row.toolSurface ?? toolGroupSummaryIconName(row.summaryKind)}
      toolIcon={row.toolIcon ?? serverIcon}
      failed={row.hasFailure}
      expanded={row.expanded}
      createdAt={row.createdAt}
      timestampFormat={ctx.timestampFormat}
      onToggle={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
    />
  );
}

function WorkGroupHeader(props: {
  label: string;
  iconName: WorkEntryIconName;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean | undefined;
  expanded: boolean;
  createdAt: string;
  timestampFormat: TimestampFormat;
  onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <WorkLogButton
      aria-label={props.failed ? gt`${{ label: props.label }}, tool call failed` : props.label}
      aria-expanded={props.expanded}
      onClick={props.onToggle}
      icon={
        <ToolActivityIconView
          icon={props.toolIcon}
          fallbackName={props.iconName}
          className="size-4 shrink-0 stroke-2 text-icon-muted"
          muted
        />
      }
      label={<span className="block truncate">{props.label}</span>}
      trailing={
        <TimelineRowTimestamp createdAt={props.createdAt} timestampFormat={props.timestampFormat} />
      }
    />
  );
}
