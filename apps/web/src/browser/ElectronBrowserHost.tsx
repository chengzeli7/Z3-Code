import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthPreviewOperateScope,
  type DesktopPreviewBridge,
  type DesktopPreviewOpenLinkEvent,
  type EnvironmentId,
  FILL_PREVIEW_VIEWPORT,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { type ComponentProps, useState } from "react";

import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { isElectron } from "~/env";
import { useClientSettingsHydrated } from "~/hooks/useSettings";
import { useDesktopHostedPreviewSessions } from "~/components/preview/usePreviewSession";
import {
  readActivePreviewSessions,
  type ThreadPreviewState,
  useActivePreviewSessions,
} from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { readPreviewTunnelUrl } from "~/state/previewTunnel";
import { useEnvironmentScope } from "~/state/session";

import { readPreviewAnnotationTheme } from "./annotationTheme";
import { useBrowserDefaults } from "./browserDefaults";
import { useBrowserPointerStore } from "./browserPointerStore";
import { useActiveBrowserRecordingTabIds } from "./browserRecording";
import { useBrowserSurfaceStore } from "./browserSurfaceStore";
import { HostedBrowserWebview } from "./HostedBrowserWebview";
import { openUrlInPreview } from "./openFileInPreview";
import { rendersServerTabNatively } from "./previewRuntime";
import { previewRuntimeTabId } from "./previewRuntimeTabId";

const MAX_IDLE_HOSTED_WEBVIEWS = 2;

/** Every session this window renders as a hosted webview, in a fixed (non-display) order. */
function hostedBrowserSessions(
  previewByThreadKey: Record<string, ThreadPreviewState>,
  primaryEnvironmentId: EnvironmentId | null,
  activeFilter?: {
    readonly surfaceByTabId: Record<
      string,
      { readonly visible: boolean; readonly updatedAt: number } | undefined
    >;
    readonly activityByTabId: Record<string, number | undefined>;
    readonly recordingTabIds: ReadonlySet<string>;
  },
) {
  const activeSessions = Object.entries(previewByThreadKey).flatMap(([threadKey, previewState]) => {
    const threadRef = parseScopedThreadKey(threadKey);
    return threadRef
      ? Object.values(previewState.sessions)
          .filter(
            (snapshot) =>
              snapshot.runtime !== "server" ||
              rendersServerTabNatively(threadRef.environmentId, primaryEnvironmentId, snapshot),
          )
          .map((snapshot) => {
            const overlay = previewState.desktopByTabId[snapshot.tabId];
            return {
              threadRef,
              snapshot,
              runtimeTabId: previewRuntimeTabId(
                threadRef,
                previewState.serverEpoch,
                snapshot.tabId,
              ),
              pictureInPicture: overlay?.pictureInPicture ?? false,
              zoomFactor: overlay?.zoomFactor ?? 1,
              keepAlive:
                snapshot.runtime === "server" ||
                overlay?.pictureInPicture === true ||
                overlay?.controller === "agent" ||
                overlay?.audible === true,
            };
          })
      : [];
  });
  let retained = activeSessions;
  if (activeFilter !== undefined && activeSessions.length > MAX_IDLE_HOSTED_WEBVIEWS) {
    const pinned: typeof activeSessions = [];
    const idle: Array<{
      readonly session: (typeof activeSessions)[number];
      readonly lastActive: number;
    }> = [];
    for (const session of activeSessions) {
      const surface = activeFilter.surfaceByTabId[session.runtimeTabId];
      const hasActivity = (activeFilter.activityByTabId[session.runtimeTabId] ?? 0) > 0;
      if (
        session.keepAlive ||
        surface?.visible === true ||
        hasActivity ||
        activeFilter.recordingTabIds.has(session.runtimeTabId)
      ) {
        pinned.push(session);
      } else {
        const snapshotUpdatedAt = Date.parse(session.snapshot.updatedAt);
        const lastActive = Math.max(
          surface?.updatedAt ?? 0,
          Number.isNaN(snapshotUpdatedAt) ? 0 : snapshotUpdatedAt,
        );
        idle.push({ session, lastActive });
      }
    }
    idle.sort(
      (left, right) =>
        right.lastActive - left.lastActive ||
        (left.session.runtimeTabId < right.session.runtimeTabId ? -1 : 1),
    );
    retained = [
      ...pinned,
      ...idle.slice(0, MAX_IDLE_HOSTED_WEBVIEWS).map((entry) => entry.session),
    ];
  }
  // Electron destroys a moved webview's guest, so the render order must not follow the server's
  // updatedAt order. Any fixed order works; this one is not a display order.
  return retained.toSorted((left, right) =>
    left.runtimeTabId < right.runtimeTabId ? -1 : left.runtimeTabId > right.runtimeTabId ? 1 : 0,
  );
}

function startAnnotationThemeSync(preview: DesktopPreviewBridge): () => void {
  let lastSerializedTheme = "";
  let scheduledFrameId: number | null = null;
  const syncTheme = () => {
    scheduledFrameId = null;
    const theme = readPreviewAnnotationTheme();
    const serializedTheme = JSON.stringify(theme);
    if (serializedTheme === lastSerializedTheme) return;
    lastSerializedTheme = serializedTheme;
    void preview.setAnnotationTheme(theme).catch(() => {
      lastSerializedTheme = "";
    });
  };
  const scheduleSyncTheme = () => {
    if (scheduledFrameId !== null) return;
    scheduledFrameId = window.requestAnimationFrame(syncTheme);
  };
  const isStylesheetNode = (node: Node) =>
    node instanceof HTMLStyleElement ||
    (node instanceof HTMLLinkElement && node.rel.toLowerCase() === "stylesheet");
  // App services start before the first paint, when the theme styles may not be applied yet.
  scheduleSyncTheme();
  const observer = new MutationObserver(scheduleSyncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  const headObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (
        Array.from(record.addedNodes).some(isStylesheetNode) ||
        Array.from(record.removedNodes).some(isStylesheetNode)
      ) {
        scheduleSyncTheme();
        return;
      }
    }
  });
  headObserver.observe(document.head, {
    childList: true,
  });
  return () => {
    if (scheduledFrameId !== null) window.cancelAnimationFrame(scheduledFrameId);
    observer.disconnect();
    headObserver.disconnect();
  };
}

function openLinkInPreview({ tabId, url, background }: DesktopPreviewOpenLinkEvent): void {
  const source = hostedBrowserSessions(
    readActivePreviewSessions(),
    appAtomRegistry.get(primaryEnvironmentIdAtom),
  ).find((session) => session.runtimeTabId === tabId);
  if (!source) return;
  void openUrlInPreview({
    threadRef: source.threadRef,
    url,
    openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
    profileId: source.snapshot.profileId,
    background,
  });
}

/** App-lifetime listeners for the desktop preview bridge: annotation theme, agent pointer, links. */
export function startElectronBrowserHost(): () => void {
  const preview = window.desktopBridge?.preview;
  if (!preview) return () => {};
  const disposers = [
    startAnnotationThemeSync(preview),
    preview.onPointerEvent((event) => {
      useBrowserPointerStore.getState().apply(event);
    }),
    preview.onOpenLink(openLinkInPreview),
    preview.onTunnelAccessRequest(({ requestId, environmentId }) => {
      void readPreviewTunnelUrl(environmentId).then((url) =>
        preview.resolveTunnelAccess(requestId, url),
      );
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

export function ElectronBrowserHost() {
  const previewByThreadKey = useActivePreviewSessions();
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const surfaceByTabId = useBrowserSurfaceStore((state) => state.byTabId);
  const activityByTabId = useBrowserSurfaceStore((state) => state.activityByTabId);
  const recordingTabIds = useActiveBrowserRecordingTabIds();
  useDesktopHostedPreviewSessions(primaryEnvironmentId);
  const sessions = hostedBrowserSessions(previewByThreadKey, primaryEnvironmentId, {
    surfaceByTabId,
    activityByTabId,
    recordingTabIds,
  });

  if (!isElectron) return null;
  return (
    <div className="contents" data-electron-browser-host>
      {sessions.map(({ threadRef, snapshot, runtimeTabId, pictureInPicture, zoomFactor }) => {
        const url = snapshot.navStatus._tag === "Idle" ? null : snapshot.navStatus.url;
        return (
          <AuthorizedBrowserWebview
            key={runtimeTabId}
            threadRef={threadRef}
            tabId={snapshot.tabId}
            runtimeTabId={runtimeTabId}
            initialUrl={url}
            viewport={snapshot.viewport ?? FILL_PREVIEW_VIEWPORT}
            pictureInPicture={pictureInPicture}
            profileId={snapshot.profileId}
            zoomFactor={zoomFactor}
            serverDriven={snapshot.runtime === "server"}
            {...(snapshot.runtime === "server"
              ? {
                  serverRendering: {
                    colorScheme: snapshot.colorScheme ?? "system",
                    zoomFactor: snapshot.zoomFactor ?? 1,
                  },
                }
              : {})}
          />
        );
      })}
    </div>
  );
}

function AuthorizedBrowserWebview(props: ComponentProps<typeof HostedBrowserWebview>) {
  const canOperatePreview = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthPreviewOperateScope,
  );
  const profileId = useTabProfileId(props.profileId);
  return canOperatePreview ? <HostedBrowserWebview {...props} profileId={profileId} /> : null;
}

// Latch after hydration: Electron fixes the partition when the guest attaches.
function useTabProfileId(profileId: string | undefined): string | undefined {
  const hydrated = useClientSettingsHydrated();
  const defaultProfileId = useBrowserDefaults().profileId;
  const [fallback, setFallback] = useState<string | undefined>(undefined);
  if (profileId === undefined && hydrated && fallback === undefined) {
    setFallback(defaultProfileId);
  }
  return profileId ?? fallback;
}
