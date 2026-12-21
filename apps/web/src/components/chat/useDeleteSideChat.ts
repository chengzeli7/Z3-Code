import { parseScopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { useClosedViewStore } from "../../closedViewStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { getClientSettings } from "../../hooks/useSettings";
import {
  readArchivedThreadShell,
  refreshArchivedThreadsForEnvironment,
} from "../../lib/archivedThreadsState";
import { releaseComposerDraftUploads } from "../../lib/composerDraftUploads";
import { readLocalApi } from "../../localApi";
import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { closeThreadPopout } from "../../threadPopoutStore";
import { toastManager } from "../ui/toast";

export function sideChatBusy(shell: OrchestrationV2ThreadShell) {
  return (
    shell.activeRunId != null ||
    shell.activityRunStatus != null ||
    shell.handoffBlocked === true ||
    ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES.some((status) => status === shell.status)
  );
}

function clearDeletedSideChat(ref: ScopedThreadRef) {
  releaseComposerDraftUploads(ref);
  useComposerDraftStore.getState().clearDraftThread(ref);
  closeThreadPopout(ref);
  // A linked conversation can be open in a panel other than its parent's.
  const panels = useRightPanelStore.getState();
  for (const [key, panel] of Object.entries(panels.byThreadKey)) {
    const host = parseScopedThreadKey(key);
    if (host?.environmentId !== ref.environmentId) continue;
    const tab = panel.surfaces.find(
      (item) => item.kind === "thread" && item.threadId === ref.threadId,
    );
    if (tab) panels.closeSurface(host, tab.id);
  }
  panels.removeThread(ref);
  const closed = useClosedViewStore.getState();
  for (const entry of closed.entries) {
    if (
      entry.kind === "panel-tab" &&
      entry.threadRef.environmentId === ref.environmentId &&
      entry.surface.kind === "thread" &&
      entry.surface.threadId === ref.threadId
    ) {
      closed.remove(entry.id);
    }
  }
  refreshArchivedThreadsForEnvironment(ref.environmentId);
}

export function useDeleteSideChat(environmentId: EnvironmentId) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const pending = useRef(false);
  const [deletingId, setDeletingId] = useState<ThreadId | null>(null);
  const busyLabel = gt`Stop this side chat before deleting it.`;
  const deleteSideChat = async (shell: OrchestrationV2ThreadShell) => {
    if (!canOperate || pending.current || !shell.lineage.sideChat || sideChatBusy(shell)) return;
    const ref = scopeThreadRef(environmentId, shell.id);
    pending.current = true;
    try {
      if (getClientSettings().confirmThreadDelete) {
        const api = readLocalApi();
        if (!api) return;
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`Delete side chat "${{ title: shell.title }}"?`,
              gt`This permanently clears its conversation history.`,
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      // A new turn may have started while the confirmation was open.
      const current = readThreadShell(ref) ?? readArchivedThreadShell(ref);
      if (!current?.lineage.sideChat || current.deletedAt != null) return;
      if (sideChatBusy(current.source)) {
        toastManager.add({ type: "info", title: busyLabel });
        return;
      }
      setDeletingId(shell.id);
      const result = await deleteThread({ environmentId, input: { threadId: shell.id } });
      if (result._tag === "Success") {
        clearDeletedSideChat(ref);
      } else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not delete the side chat`,
          ...(error instanceof Error ? { description: error.message } : {}),
        });
      }
    } finally {
      pending.current = false;
      setDeletingId(null);
    }
  };
  return { canOperate, deletingId, deleteSideChat, busyLabel };
}
