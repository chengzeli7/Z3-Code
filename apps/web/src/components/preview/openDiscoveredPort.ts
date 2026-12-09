import {
  AuthPreviewOperateScope,
  type DiscoveredLocalServer,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  mapAtomCommandResult,
  runAtomCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AsyncResult, type Atom } from "effect/reactivity";

import { resolveDiscoveredServerUrl } from "~/browser/browserTargetResolver";
import type { BrowserSettingsReadError, OpenPreviewMutation } from "~/browser/openFileInPreview";
import { recordVisitForThread } from "~/browserHistoryStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { openPreviewSession } from "./openPreviewSession";
import { previewRuntimeFor } from "~/browser/previewRuntime";
import { previewStateAtom } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { readEnvironmentScope } from "~/state/session";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { boundConfiguredLocalServerUrls } from "~/portDiscoveryState";

const serverWatchers = new Map<string, () => void>();

export function watchManualLocalServer(
  threadRef: ScopedThreadRef,
  tabId: string,
  url: string,
  resolvedUrl = url,
): void {
  const parsed = new URL(url);
  if (!isLoopbackHost(parsed.hostname)) return;
  const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  watchDiscoveredServer(
    threadRef,
    { port },
    tabId,
    resolvedUrl,
    boundConfiguredLocalServerUrls([`${parsed.origin}/`]),
  );
}

export function watchDiscoveredServer(
  threadRef: ScopedThreadRef,
  server: { readonly port: number; readonly pid?: number | null },
  tabId: string,
  resolvedUrl: string,
  configuredUrls: ReadonlyArray<string> = [],
): void {
  const threadKey = scopedThreadKey(threadRef);
  const watchKey = JSON.stringify([threadKey, tabId]);
  serverWatchers.get(watchKey)?.();
  const stateAtom = previewStateAtom(threadKey);
  const serversAtom = previewEnvironment.discoveredServers({
    environmentId: threadRef.environmentId,
    input: configuredUrls.length === 0 ? {} : { configuredUrls },
  });
  const origin = new URL(resolvedUrl).origin;
  let observed = server.pid !== undefined;
  const ownsTab = (state: Atom.Type<typeof stateAtom>) => {
    const status = state.sessions[tabId]?.navStatus;
    return (
      status !== undefined &&
      (status._tag === "Idle" || new URL(status.url).origin === origin) &&
      state.desktopByTabId[tabId]?.controller !== "agent"
    );
  };
  const stopWatching = () => {
    serverWatchers.delete(watchKey);
    unsubscribeState();
    unsubscribeServers();
  };
  const onServers = (result: Atom.Type<typeof serversAtom>) => {
    if (result.waiting || !AsyncResult.isSuccess(result)) return;
    if (
      result.value.servers.some(
        (entry) =>
          entry.port === server.port && (server.pid === undefined || entry.pid === server.pid),
      )
    ) {
      observed = true;
      return;
    }
    if (!observed) return;
    const ownsPreview = ownsTab(appAtomRegistry.get(stateAtom));
    stopWatching();
    if (!ownsPreview || !readEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope))
      return;
    void runAtomCommand(appAtomRegistry, previewEnvironment.close, {
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, tabId },
    });
  };
  const unsubscribeState = appAtomRegistry.subscribe(stateAtom, (state) => {
    if (!ownsTab(state)) stopWatching();
  });
  const unsubscribeServers = appAtomRegistry.subscribe(serversAtom, onServers);
  serverWatchers.set(watchKey, stopWatching);
  onServers(appAtomRegistry.get(serversAtom));
}

export async function openDiscoveredPort<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly port: DiscoveredLocalServer;
  readonly openPreview: OpenPreviewMutation<E>;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  const resolvedUrl =
    previewRuntimeFor(input.threadRef.environmentId) === "server"
      ? input.port.url
      : resolveDiscoveredServerUrl(input.threadRef.environmentId, input.port.url);
  const result = await openPreviewSession({
    openPreview: input.openPreview,
    threadRef: input.threadRef,
    url: resolvedUrl,
  });
  return mapAtomCommandResult(result, (snapshot) => {
    recordVisitForThread(input.threadRef, input.port.url);
    useRightPanelStore.getState().openBrowser(input.threadRef, snapshot.tabId);
    watchDiscoveredServer(input.threadRef, input.port, snapshot.tabId, resolvedUrl);
  });
}
