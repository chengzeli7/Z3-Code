import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId, type DiscoveredLocalServerList } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { applyPreviewServerSnapshot, clearThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { readEnvironmentScope } from "~/state/session";
import { watchDiscoveredServer, watchManualLocalServer } from "./openDiscoveredPort";

vi.mock(import("~/state/preview"), { spy: true });
vi.mock(import("~/state/session"), { spy: true });
vi.mock(import("@t3tools/client-runtime/state/runtime"), { spy: true });

it.each(["discovered", "manual"] as const)(
  "closes a %s local preview only when a successful scan drops its listener",
  (entryPoint) => {
    const threadRef = scopeThreadRef(EnvironmentId.make("dev-env"), ThreadId.make("dev-thread"));
    const port = {
      host: "localhost",
      port: 5173,
      pid: 123,
      processName: "node",
      terminal: null,
      url: "http://localhost:5173/",
    };
    const scan = (servers: DiscoveredLocalServerList["servers"]) =>
      AsyncResult.success({ servers, scannedAt: "2026-11-25T00:00:00.000Z" });
    const serversAtom = Atom.make<AsyncResult.AsyncResult<DiscoveredLocalServerList, never>>(
      scan([port]),
    );
    using _discovery = vi
      .spyOn(previewEnvironment, "discoveredServers")
      .mockReturnValue(serversAtom as ReturnType<typeof previewEnvironment.discoveredServers>);
    using _scope = vi.mocked(readEnvironmentScope).mockReturnValue(true);
    using _close = vi.mocked(runAtomCommand).mockResolvedValue(AsyncResult.success(undefined));

    applyPreviewServerSnapshot(threadRef, {
      threadId: threadRef.threadId,
      tabId: "dev-tab",
      navStatus: { _tag: "Success", url: port.url, title: "Dev server" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-11-25T00:00:00.000Z",
    });
    if (entryPoint === "manual") {
      appAtomRegistry.set(serversAtom, scan([]));
      watchManualLocalServer(threadRef, "dev-tab", port.url);
      expect(runAtomCommand).not.toHaveBeenCalled();
      appAtomRegistry.set(serversAtom, scan([port]));
    } else {
      watchDiscoveredServer(threadRef, port, "dev-tab", port.url);
    }
    appAtomRegistry.set(serversAtom, AsyncResult.initial());
    expect(runAtomCommand).not.toHaveBeenCalled();
    appAtomRegistry.set(serversAtom, scan([]));
    expect(runAtomCommand).toHaveBeenCalledExactlyOnceWith(
      appAtomRegistry,
      previewEnvironment.close,
      {
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, tabId: "dev-tab" },
      },
    );
    clearThreadPreviewState(threadRef);
  },
);
