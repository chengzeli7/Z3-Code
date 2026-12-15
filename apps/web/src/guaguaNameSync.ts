import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { normalizeGuaguaCustomName } from "@t3tools/contracts/settings";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { toastManager } from "./components/ui/toast";
import { environmentCatalog } from "./connection/catalog";
import { useGuaguaAvatarStore } from "./guaguaAvatarStore";
import { m } from "./i18n/messages";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "./state/primaryEnvironment";
import { serverEnvironment } from "./state/server";
import { readEnvironmentScope } from "./state/session";
import { threadEnvironment } from "./state/threads";

const SERVER_DEFAULT_GUAGUA_TITLE = "呱呱";

const guaguaNameSyncTargetAtom = Atom.make((get) => {
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return null;
  const generation = Option.match(
    AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
    {
      onNone: () => null,
      onSome: (connection) => (connection.phase === "connected" ? connection.generation : null),
    },
  );
  const settings = get(serverEnvironment.settingsValueAtom(environmentId));
  if (generation === null || settings === null) return null;
  return {
    environmentId,
    generation,
    serverName: normalizeGuaguaCustomName(settings.guaguaCustomName),
    serverConfigured: settings.guaguaCustomNameConfigured,
  };
}).pipe(Atom.withLabel("web-guagua-name-sync-target"));

const attemptedLegacyMigrations = new Map<EnvironmentId, number>();

export function reconcileGuaguaNameWithServer(input: {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly serverName: string | null;
  readonly serverConfigured: boolean;
  readonly migrateToServer?: (name: string) => Promise<boolean>;
}): void {
  const state = useGuaguaAvatarStore.getState();
  const localName = normalizeGuaguaCustomName(state.customName);

  // Smooth one-time migration: preserve a pre-existing localStorage customName only while the
  // server has never been explicitly configured or cleared (`serverConfigured === false`).
  if (
    !input.serverConfigured &&
    input.serverName === null &&
    localName !== null &&
    !state.customNameSyncedWithServer
  ) {
    if (attemptedLegacyMigrations.get(input.environmentId) === input.generation) {
      return;
    }
    attemptedLegacyMigrations.set(input.environmentId, input.generation);
    const migrate =
      input.migrateToServer ??
      (async (name: string) => {
        if (!readEnvironmentScope(input.environmentId, AuthSettingsWriteScope)) {
          return false;
        }
        const result = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.updateSettings,
          {
            environmentId: input.environmentId,
            input: { patch: { migrateGuaguaCustomName: name } },
          },
          { reportFailure: false },
        );
        return AsyncResult.isSuccess(result);
      });
    void migrate(localName).then((saved) => {
      if (saved) {
        useGuaguaAvatarStore.setState({ customNameSyncedWithServer: true });
      }
    });
    return;
  }

  if (localName !== input.serverName || !state.customNameSyncedWithServer) {
    state.syncCustomNameFromServer(input.serverName);
  }
}

/** Keeps the local Guagua custom display name synchronized with the primary server's settings. */
export function startGuaguaNameSync(): () => void {
  const sync = () => {
    const target = appAtomRegistry.get(guaguaNameSyncTargetAtom);
    if (target === null) return;
    reconcileGuaguaNameWithServer(target);
  };
  const unsubscribe = appAtomRegistry.subscribe(guaguaNameSyncTargetAtom, sync);
  sync();
  return unsubscribe;
}

export interface SaveGuaguaCustomNameDeps {
  readonly persistToServer?: (
    environmentId: EnvironmentId,
    name: string | null,
  ) => Promise<boolean>;
  readonly updateThreadTitle?: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    title: string,
  ) => Promise<boolean>;
  readonly hasConnectedServer?: (environmentId: EnvironmentId) => boolean;
  readonly canWriteSettings?: (environmentId: EnvironmentId) => boolean;
  readonly canOperateThreads?: (environmentId: EnvironmentId) => boolean;
  readonly serverOwnsManagerTitle?: (
    environmentId: EnvironmentId,
    threadId: ThreadId | null,
  ) => boolean;
  readonly notifyError?: (title: string, description: string) => void;
}

/** Persists the custom Guagua display name to server settings and aligns the manager thread title; rolls back on live-server write failure. */
export async function saveGuaguaCustomName(
  input: {
    readonly rawName: string | null;
    readonly defaultTitle: string;
    readonly environmentId?: EnvironmentId | null | undefined;
    readonly threadId?: ThreadId | null | undefined;
  },
  deps?: SaveGuaguaCustomNameDeps,
): Promise<string | null> {
  const normalized = normalizeGuaguaCustomName(input.rawName);
  const previousState = useGuaguaAvatarStore.getState();
  const previousName = previousState.customName;
  const previousSynced = previousState.customNameSyncedWithServer;

  useGuaguaAvatarStore.setState({ customName: normalized });

  const targetEnvId = input.environmentId ?? appAtomRegistry.get(primaryEnvironmentIdAtom);
  if (targetEnvId === null) {
    return normalized;
  }

  const serverConfig = appAtomRegistry.get(serverEnvironment.configValueAtom(targetEnvId));
  const hasConnectedServer = deps?.hasConnectedServer?.(targetEnvId) ?? serverConfig !== null;
  if (!hasConnectedServer) {
    return normalized;
  }

  const notifyError =
    deps?.notifyError ??
    ((title: string, description: string) => {
      toastManager.add({ type: "error", title, description });
    });

  const canWriteSettings =
    deps?.canWriteSettings?.(targetEnvId) ??
    readEnvironmentScope(targetEnvId, AuthSettingsWriteScope);

  let settingsSaved = false;
  if (canWriteSettings) {
    settingsSaved =
      deps?.persistToServer !== undefined
        ? await deps.persistToServer(targetEnvId, normalized)
        : AsyncResult.isSuccess(
            await runAtomCommand(
              appAtomRegistry,
              serverEnvironment.updateSettings,
              {
                environmentId: targetEnvId,
                input: { patch: { guaguaCustomName: normalized } },
              },
              { reportFailure: false },
            ),
          );
  }

  if (!settingsSaved) {
    // Only revert if no newer edit superseded this failed write.
    if (useGuaguaAvatarStore.getState().customName === normalized) {
      useGuaguaAvatarStore.setState({
        customName: previousName,
        customNameSyncedWithServer: previousSynced,
      });
    }
    notifyError(
      m(msg("Setting not saved")),
      m(msg("The save failed. Try reconnecting and saving again.")),
    );
    return previousName;
  }

  useGuaguaAvatarStore.setState({ customNameSyncedWithServer: true });

  const managerThreadId = input.threadId ?? serverConfig?.guaguaManagerIdentity?.threadId ?? null;
  const serverOwnsManagerTitle =
    deps?.serverOwnsManagerTitle?.(targetEnvId, managerThreadId) ??
    (managerThreadId !== null && serverConfig?.guaguaManagerIdentity?.threadId === managerThreadId);
  const targetTitle = normalized ?? input.defaultTitle;
  const canOperateThreads =
    deps?.canOperateThreads?.(targetEnvId) ??
    readEnvironmentScope(targetEnvId, AuthOrchestrationOperateScope);

  const needsClientTitleSync =
    managerThreadId !== null &&
    canOperateThreads &&
    (!serverOwnsManagerTitle ||
      (normalized === null && targetTitle !== SERVER_DEFAULT_GUAGUA_TITLE));

  if (needsClientTitleSync) {
    if (deps?.updateThreadTitle !== undefined) {
      await deps.updateThreadTitle(targetEnvId, managerThreadId, targetTitle);
    } else {
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.updateMetadata,
        {
          environmentId: targetEnvId,
          input: { threadId: managerThreadId, title: targetTitle },
        },
        { reportFailure: false },
      );
    }
  }

  return normalized;
}
