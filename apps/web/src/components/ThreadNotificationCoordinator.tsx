import { getMessages, msg, mSource } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { AnyRouter } from "@tanstack/react-router";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { scopeProjectRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { ClientSettings } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import { Atom, AsyncResult, type AtomRegistry } from "effect/reactivity";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { isWindowsPlatform } from "../lib/utils";
import { environmentSummaries } from "../state/presentation";
import { indexBoundScheduledTaskIds, serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";
import { resolveGuaguaThreadDisplayTitle } from "../guaguaAvatarStore";
import { isGuaguaManagerThread } from "@t3tools/shared/guaguaManagerThread";
import { dockUnreadCount, useUnreadStore } from "../unreadStore";
import { managerResults, observeCards } from "./managerUnread";
import { environmentThreadDetails, environmentThreadShells } from "../state/threads";
import {
  isThreadMuted,
  removeMutedThread,
  resolveThreadMuteOptions,
  type ResolvedThreadMuteOptions,
} from "../threadMuteStore";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { resolveBackgroundThreadRequest } from "./backgroundThreadAnnouncement";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";
import { isThreadPoppedOut, isThreadPopoutFocused, revealThreadPopout } from "../threadPopoutStore";
import { toastManager } from "./ui/toast";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectSnapshots,
  resolveSidebarProjectScope,
} from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import { environmentProjects } from "../state/projects";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly status: ThreadListStatus;
}

type ToastId = ReturnType<typeof toastManager.add>;

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  boundScheduledTaskIdsByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<ScheduledTaskId>>;
  reconnecting: boolean;
  managerId?: ThreadId;
  stopManager?: () => void;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
}

/**
 * Turns thread status transitions in every connected environment into sounds, in-app toasts,
 * and desktop notifications, and keeps the dock badge in step with the unread ones.
 */
export function startThreadNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const desktopNotifications = new Map<
    string,
    {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      muteOptions: ResolvedThreadMuteOptions;
      notification: Notification;
      visitedAtMs: number;
    }
  >();
  const watched = new Map<EnvironmentId, WatchedEnvironment>();
  let notificationSequence = 0;
  let scopedProjectKeys: ReadonlySet<string> | null = null;
  const inProjectScope = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) =>
    scopedProjectKeys === null || scopedProjectKeys.has(`${environmentId}:${thread.projectId}`);

  const resolveMuteOptions = (
    environmentId: EnvironmentId,
    rawThread: OrchestrationV2ThreadShell,
  ): ResolvedThreadMuteOptions => {
    const threadProject = registry.get(
      environmentProjects.projectAtom(scopeProjectRef(environmentId, rawThread.projectId)),
    );
    const managerIdentity =
      registry.get(serverEnvironment.configValueAtom(environmentId))?.guaguaManagerIdentity ?? null;
    const watchedEntry = watched.get(environmentId);
    const boundScheduledTaskIds = watchedEntry
      ? watchedEntry.boundScheduledTaskIdsByThreadId.get(rawThread.id)
      : indexBoundScheduledTaskIds(
          AsyncResult.getOrElse(
            registry.get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} })),
            () => null,
          )?.tasks,
        ).get(rawThread.id);
    return resolveThreadMuteOptions({
      thread: rawThread,
      project: threadProject,
      managerIdentity,
      boundScheduledTaskIds,
    });
  };

  // OS presentation is disposable. Reading and muting control the badge independently.
  const ordinary = new Map<string, number>();
  let lastBadge = -1;
  const refreshBadge = () => {
    const managers = new Set<string>();
    for (const [environmentId, entry] of watched) {
      const threadId = entry.managerId;
      const state = threadId && entry.previous.get(threadId);
      if (!threadId || !state || state.thread.archivedAt || state.raw.deletedAt) continue;
      const ref = { environmentId, threadId };
      if (!isThreadMuted(ref, resolveMuteOptions(environmentId, state.raw)))
        managers.add(scopedThreadKey(ref));
    }
    const count =
      ordinary.size + dockUnreadCount(useUnreadStore.getState().tasks, (key) => managers.has(key));
    if (count !== lastBadge) {
      lastBadge = count;
      setNotificationBadge(count);
    }
  };
  const stopUnread = useUnreadStore.subscribe(refreshBadge);
  const startedAt = Date.now();
  const syncManager = (environmentId: EnvironmentId, entry: WatchedEnvironment) => {
    const identity = registry.get(
      serverEnvironment.configValueAtom(environmentId),
    )?.guaguaManagerIdentity;
    const manager = (
      identity?.threadId
        ? [entry.previous.get(identity.threadId)]
        : Array.from(entry.previous.values())
    ).find(
      (state) =>
        state?.thread.pinnedAt &&
        isGuaguaManagerThread({
          thread: state.thread,
          managerIdentity: identity,
          project: registry.get(
            environmentProjects.projectAtom(scopeProjectRef(environmentId, state.thread.projectId)),
          ),
        }),
    );
    if (entry.managerId === manager?.thread.id) return;
    entry.stopManager?.();
    delete entry.stopManager;
    delete entry.managerId;
    if (!manager) return;
    const threadId = manager.thread.id;
    entry.managerId = threadId;
    const ref = { environmentId, threadId };
    ordinary.delete(threadKey(ref));
    const key = scopedThreadKey(ref);
    const muted = () =>
      isThreadMuted(
        ref,
        resolveMuteOptions(environmentId, entry.previous.get(threadId)?.raw ?? manager.raw),
      );
    // Keep only the manager's structural stream mounted. Token deltas do not
    // invalidate it, and cached history must never manufacture new arrivals.
    const detail = Atom.make((get) =>
      get(environmentThreadDetails.statusAtom(ref)) === "live"
        ? (get(environmentThreadDetails.quietThreadAtom(ref))?.projection ?? null)
        : null,
    );
    const stopDetails = registry.subscribe(
      detail,
      (projection) => {
        if (!projection) return;
        const visited = entry.previous.get(threadId)?.thread.lastVisitedAt;
        const since = visited ? Date.parse(visited) : startedAt;
        const tasks = managerResults(key, projection, since, muted());
        useUnreadStore.getState().observe(tasks, { threadKey: key, source: "messages" });
      },
      { immediate: true },
    );
    const stopCards = registry.subscribe(
      serverEnvironment.workflowsLive({ environmentId, input: {} }),
      (result) => {
        if (AsyncResult.isSuccess(result)) observeCards(key, result.value, muted());
      },
      { immediate: true },
    );
    entry.stopManager = () => {
      stopDetails();
      stopCards();
    };
  };

  const visitedAtMs = (thread: EnvironmentThreadShell) =>
    thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : Number.NEGATIVE_INFINITY;
  const trackNotification = (
    environmentId: EnvironmentId,
    thread: EnvironmentThreadShell,
    muteOptions: ResolvedThreadMuteOptions,
    notification: Notification,
  ) => {
    const tag = threadNotificationTag(environmentId, thread.id);
    desktopNotifications.get(tag)?.notification.close();
    desktopNotifications.set(tag, {
      environmentId,
      threadId: thread.id,
      muteOptions,
      notification,
      visitedAtMs: visitedAtMs(thread),
    });
  };
  // Visits are only recorded while a window is focused, so a later visit means another client read it.
  const closeVisitedPending = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) => {
    const tag = threadNotificationTag(environmentId, thread.id);
    const entry = desktopNotifications.get(tag);
    if (entry === undefined || !(visitedAtMs(thread) > entry.visitedAtMs)) return;
    entry.notification.close();
    desktopNotifications.delete(tag);
  };
  // Toast ids by thread key, so hiding or opening a thread, or removing its environment, closes them.
  const openToasts = new Map<
    string,
    {
      muteOptions: ResolvedThreadMuteOptions;
      ids: Array<ToastId>;
    }
  >();
  const forgetToast = (key: string, toastId: ToastId) => {
    const toasts = openToasts.get(key);
    if (toasts === undefined) return;
    toasts.ids = toasts.ids.filter((id) => id !== toastId);
    if (toasts.ids.length === 0) openToasts.delete(key);
  };
  const closeToasts = (
    shouldClose: (key: string, muteOptions: ResolvedThreadMuteOptions) => boolean,
  ) => {
    for (const [key, toasts] of openToasts) {
      if (!shouldClose(key, toasts.muteOptions)) continue;
      for (const toastId of toasts.ids) toastManager.close(toastId);
      openToasts.delete(key);
    }
  };
  const activeThread = () =>
    (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
    };
  const closeOpenedThreadToasts = () => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return;
    const opened = threadKey({ environmentId, threadId });
    closeToasts((key) => key === opened);
  };
  // A notification shown before the tag filter turned on must not stay on screen. While hiding,
  // one whose thread left the live list (archived) cannot be judged, so it closes too.
  const closeHiddenPending = () => {
    for (const key of ordinary.keys()) {
      const ref = parseThreadKey(key);
      const state = watched.get(ref.environmentId)?.previous.get(ref.threadId);
      if (
        !state ||
        state.thread.archivedAt ||
        !inProjectScope(ref.environmentId, state.thread) ||
        isThreadMuted(ref, resolveMuteOptions(ref.environmentId, state.raw)) ||
        registry.get(environmentThreadShells.hiddenThreadKeysAtom).has(key)
      )
        ordinary.delete(key);
    }
    refreshBadge();
    if (desktopNotifications.size === 0 && openToasts.size === 0) return;
    const hidden = registry.get(environmentThreadShells.hiddenThreadKeysAtom);
    const live = registry.get(environmentThreadShells.anyEnvironmentHidingAtom)
      ? new Set(registry.get(environmentThreadShells.threadRefsAtom).map(threadKey))
      : null;
    const shouldClose = (key: string, fallbackMuteOptions: ResolvedThreadMuteOptions) => {
      const ref = parseThreadKey(key);
      const state = watched.get(ref.environmentId)?.previous.get(ref.threadId);
      const muteOptions = state
        ? resolveMuteOptions(ref.environmentId, state.raw)
        : fallbackMuteOptions;
      return (
        hidden.has(key) ||
        (live !== null && !live.has(key)) ||
        isThreadMuted(ref, muteOptions) ||
        (scopedProjectKeys !== null && (!state || !inProjectScope(ref.environmentId, state.thread)))
      );
    };
    closeToasts(shouldClose);
    for (const [tag, entry] of desktopNotifications) {
      if (!shouldClose(threadKey(entry), entry.muteOptions)) continue;
      entry.notification.close();
      desktopNotifications.delete(tag);
    }
  };
  const closeDesktopNotifications = () => {
    for (const { notification } of desktopNotifications.values()) notification.close();
    desktopNotifications.clear();
  };

  const present = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: ThreadNotificationKind,
    m: MessageResolver,
  ) => {
    const { thread, status } = state;
    const threadProject = registry.get(
      environmentProjects.projectAtom(scopeProjectRef(environmentId, thread.projectId)),
    );
    const managerIdentity =
      registry.get(serverEnvironment.configValueAtom(environmentId))?.guaguaManagerIdentity ?? null;
    const threadDisplayTitle = resolveGuaguaThreadDisplayTitle({
      project: threadProject,
      thread,
      managerIdentity,
      resolve: m,
    });
    const threadRef = { environmentId, threadId: thread.id };
    const muteOptions = resolveMuteOptions(environmentId, state.raw);
    if (
      isThreadMuted(threadRef, muteOptions) ||
      !inProjectScope(environmentId, thread) ||
      registry.get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(threadRef))
    )
      return;
    const manager = watched.get(environmentId)?.managerId === thread.id;
    if (
      !manager &&
      !state.backgroundWake &&
      !muteOptions.originScheduledTaskId &&
      !muteOptions.boundScheduledTaskIds?.length &&
      !state.raw.lineage.parentThreadId &&
      !state.raw.workflowRun
    ) {
      ordinary.set(threadKey(threadRef), visitedAtMs(thread));
      refreshBadge();
    }
    const { notificationMode: mode, inAppNotificationsEnabled } = getClientSettings();
    const active = activeThread();
    const title =
      kind === "completion"
        ? m(msg("Thread completed"))
        : status === "approval"
          ? m(msg("Approval needed"))
          : status === "limited"
            ? m(msg("Usage limit reached"))
            : status === "failed"
              ? m(msg("Thread failed"))
              : status === "request"
                ? m(msg("Guest request"))
                : m(msg("Input needed"));
    if (hasNotificationSound(mode)) {
      void playNotificationSound(
        kind,
        () =>
          hasNotificationSound(getClientSettings().notificationMode) &&
          !isThreadMuted(threadRef, resolveMuteOptions(environmentId, state.raw)),
      );
    }
    // A thread watched in its own focused window needs no toast or OS notification.
    if (isThreadPopoutFocused(threadRef)) return;
    if (
      !manager &&
      inAppNotificationsEnabled &&
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      // The main window has only a placeholder for a popped-out thread.
      (active.environmentId !== environmentId ||
        active.threadId !== thread.id ||
        isThreadPoppedOut(threadRef))
    ) {
      const toastKey = threadKey({ environmentId, threadId: thread.id });
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => forgetToast(toastKey, toastId),
        type: kind === "completion" ? "success" : status === "failed" ? "error" : "warning",
        title,
        description: threadDisplayTitle,
        data: {
          hideCopyButton: true,
          leadingIcon:
            kind === "completion" ? (
              <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
            ) : status === "approval" ? (
              <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "limited" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "failed" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />
            ) : (
              <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
            ),
        },
        actionProps: {
          children: m(msg("Open thread")),
          onClick: () => {
            toastManager.close(toastId);
            if (revealThreadPopout(threadRef)) return;
            void router.navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId: thread.id },
            });
          },
        },
      });
      const toasts = openToasts.get(toastKey);
      if (toasts) {
        toasts.muteOptions = muteOptions;
        toasts.ids.push(toastId);
      } else openToasts.set(toastKey, { muteOptions, ids: [toastId] });
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      (document.visibilityState === "visible" && document.hasFocus()) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    const windows = isWindowsPlatform(navigator.platform);
    const tag = threadNotificationTag(environmentId, thread.id);
    try {
      const notification = new Notification(title, {
        body: threadDisplayTitle,
        // Windows closes a toast that reuses a tag as soon as it shows, so its click never fires;
        // trackNotification closes the thread's previous one instead.
        tag: windows ? `${tag}-${(notificationSequence += 1)}` : tag,
        silent: true,
        // Windows drops clicks after a toast moves into Notification Center.
        requireInteraction: kind === "completion" && windows,
      });
      trackNotification(environmentId, thread, muteOptions, notification);
      notification.addEventListener("click", () => {
        notification.close();
        if (revealThreadPopout(threadRef)) return;
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: thread.id },
        });
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) => {
    const previous = entry.previous;
    const next = new Map<ThreadId, NotificationState>();
    // A parent here also hears of what its tasks on linked environments ask.
    const subagentRequests = registry.get(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
    );
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const changed: Array<[NotificationState | undefined, NotificationState]> = [];
    for (const rawThread of threads) {
      if (rawThread.deletedAt !== null) {
        void removeMutedThread({ environmentId, threadId: rawThread.id });
      }
      if (
        isShownUnderParent(
          { environmentId, threadId: rawThread.id },
          rawThread.lineage,
          delegatedUnderParent,
        )
      ) {
        continue;
      }
      const prior = previous.get(rawThread.id);
      const subagentRequest = subagentRequests.get(rawThread.id) ?? null;
      if (
        !entry.reconnecting &&
        prior?.raw === rawThread &&
        prior.subagentRequest === subagentRequest
      ) {
        next.set(rawThread.id, prior);
        continue;
      }
      const thread = presentThreadShell(environmentId, rawThread, subagentRequest);
      let status = resolveThreadListStatus(thread);
      if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
      const needsAttention =
        status === "input" ||
        status === "action" ||
        status === "request" ||
        status === "approval" ||
        status === "failed" ||
        status === "limited";
      const requestId = needsAttention ? resolveBackgroundThreadRequest(thread).requestId : null;
      // Queued messages become the latest run while a request stays pending, so a request
      // with an id is keyed by that id alone and announces once.
      const attention = !needsAttention
        ? null
        : requestId !== null
          ? `${status}:${requestId}`
          : `${thread.latestRun?.runId ?? ""}:${status}`;
      const completed = status === "ready" && thread.latestRun?.status === "completed";
      const settled = completed && !monitorHoldsWakeCompletion(rawThread);
      const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completedAt = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : null;
      const state = {
        raw: rawThread,
        subagentRequest,
        thread,
        status,
        attention,
        requestId,
        settled,
        completedAt: settled ? completedAt : null,
        backgroundWake: rawThread.latestRunBackgroundWake === true,
      };
      next.set(thread.id, state);
      changed.push([prior, state]);
      closeVisitedPending(environmentId, thread);
      const key = threadKey({ environmentId, threadId: thread.id });
      if (visitedAtMs(thread) > (ordinary.get(key) ?? Infinity)) ordinary.delete(key);
    }
    entry.reconnecting = false;
    entry.previous = next;
    syncManager(environmentId, entry);
    refreshBadge();
    entry.gate.retain(new Set(next.keys()));
    const now = Date.now();
    for (const [prior, state] of changed) {
      entry.gate.observe(state.thread.id, prior, state, {
        archived: state.thread.archivedAt !== null,
        quiet:
          state.raw.latestRunStopRequested === true ||
          state.raw.latestRunQuiet === true ||
          !inProjectScope(environmentId, state.thread),
        snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
        muted: isThreadMuted(
          { environmentId, threadId: state.thread.id },
          resolveMuteOptions(environmentId, state.raw),
        ),
      });
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      boundScheduledTaskIdsByThreadId: new Map(),
      reconnecting: false,
      unsubscribe: () => {},
      gate: createThreadNotificationGate<ThreadId>((threadId, kind) => {
        const state = entry.previous.get(threadId);
        if (!state) return;
        void getMessages().then((m) => {
          if (watched.get(environmentId) !== entry) return;
          const current = entry.previous.get(threadId);
          if (current && visitedAtMs(current.thread) <= visitedAtMs(state.thread)) {
            present(environmentId, state, kind, m);
          }
        });
      }),
    };
    const unsubscribeScheduledTasks = registry.subscribe(
      serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
      (result) => {
        entry.boundScheduledTaskIdsByThreadId = indexBoundScheduledTaskIds(
          AsyncResult.getOrElse(result, () => null)?.tasks,
        );
        closeHiddenPending();
      },
      { immediate: true },
    );
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        const nextThreads =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (nextThreads !== null) {
          // Cursor and project events keep the thread snapshot. Requests and delegated
          // visibility are subscribed separately, so changes there still get observed.
          if (threads === nextThreads) return;
          threads = nextThreads;
          observeThreads(environmentId, entry, threads);
          return;
        }
        // Clear the comparison on disconnect so a reconnect observes even the same rows.
        threads = null;
        entry.reconnecting = true;
        entry.gate.pause();
      },
      { immediate: true },
    );
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads);
    };
    const unsubscribeRequests = registry.subscribe(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
      reobserve,
    );
    const unsubscribeDelegated = registry.subscribe(
      environmentThreadShells.delegatedUnderParentAtom,
      reobserve,
    );
    const unsubscribeConfig = registry.subscribe(
      serverEnvironment.configValueAtom(environmentId),
      () => {
        syncManager(environmentId, entry);
        closeHiddenPending();
      },
    );
    entry.unsubscribe = () => {
      entry.stopManager?.();
      unsubscribeScheduledTasks();
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      unsubscribeConfig();
      entry.gate.clear();
    };
    return entry;
  };

  const syncEnvironments = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const enabled = notificationMode !== "off" || inAppNotificationsEnabled;
    if (!enabled) closeToasts(() => true);
    const environmentIds = registry.get(environmentSummaries.environmentIdsAtom);
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
    closeHiddenPending();
  };

  const pruneRemovedEnvironments = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    closeToasts((key) => !activeIds.has(parseThreadKey(key).environmentId));
    for (const [tag, entry] of desktopNotifications) {
      if (activeIds.has(entry.environmentId)) continue;
      entry.notification.close();
      desktopNotifications.delete(tag);
    }
  };

  // Listeners that only exist for some notification modes, rebuilt when the mode changes.
  let appliedMode: ClientSettings["notificationMode"] | null = null;
  let stopModeListeners = () => {};
  const applyMode = () => {
    const nextMode = getClientSettings().notificationMode;
    if (nextMode === appliedMode) return;
    appliedMode = nextMode;
    stopModeListeners();
    closeDesktopNotifications();
    const stops: Array<() => void> = [];
    if (hasDesktopNotifications(nextMode)) {
      const unsubscribeBadgeClear =
        window.desktopBridge?.onNotificationBadgeClear(closeDesktopNotifications);
      window.addEventListener("focus", closeDesktopNotifications);
      stops.push(() => {
        unsubscribeBadgeClear?.();
        window.removeEventListener("focus", closeDesktopNotifications);
        closeDesktopNotifications();
      });
    }
    if (hasNotificationSound(nextMode)) {
      // Electron's default autoplay policy needs no gesture, unlike browsers.
      if (window.desktopBridge) unlockNotificationAudio();
      document.addEventListener("pointerdown", unlockNotificationAudio);
      document.addEventListener("keydown", unlockNotificationAudio);
      stops.push(() => {
        document.removeEventListener("pointerdown", unlockNotificationAudio);
        document.removeEventListener("keydown", unlockNotificationAudio);
      });
    }
    stopModeListeners = () => {
      for (const stop of stops) stop();
    };
  };

  const syncProjectScope = () => {
    const settings = selectProjectGroupingSettings(getClientSettings());
    const groups = buildSidebarProjectSnapshots(
      {
        projects: registry.get(environmentProjects.projectsAtom),
        settings,
        groupScratchProjects: true,
        primaryEnvironmentId: registry.get(primaryEnvironmentIdAtom),
        resolveEnvironmentLabel: () => null,
      },
      mSource,
    );
    const scope = resolveSidebarProjectScope({
      groups,
      keys: useUiStateStore.getState().sidebarProjectScopeKeys,
      settings,
    });
    scopedProjectKeys = scope.scopedProjectKeys;
    closeHiddenPending();
  };
  const unsubscribeProjectScope = useUiStateStore.subscribe((state, previous) => {
    if (state.sidebarProjectScopeKeys !== previous.sidebarProjectScopeKeys) syncProjectScope();
  });
  const unsubscribeProjects = [
    registry.subscribe(environmentProjects.projectsAtom, syncProjectScope),
    registry.subscribe(primaryEnvironmentIdAtom, syncProjectScope),
  ];
  const onSettings = () => {
    syncProjectScope();
    applyMode();
    closeHiddenPending();
    syncEnvironments();
  };
  const unsubscribeSettings = subscribeClientSettings(onSettings);
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    () => {
      pruneRemovedEnvironments();
      syncEnvironments();
    },
  );
  const unsubscribeHidden = [
    registry.subscribe(environmentThreadShells.hiddenThreadKeysAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.anyEnvironmentHidingAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.threadRefsAtom, closeHiddenPending),
  ];
  const unsubscribeRoute = router.subscribe("onResolved", closeOpenedThreadToasts);
  onSettings();

  return () => {
    stopUnread();
    unsubscribeSettings();
    unsubscribeProjectScope();
    for (const unsubscribe of unsubscribeProjects) unsubscribe();
    unsubscribeEnvironmentIds();
    for (const unsubscribe of unsubscribeHidden) unsubscribe();
    unsubscribeRoute();
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    stopModeListeners();
    closeToasts(() => true);
  };
}
