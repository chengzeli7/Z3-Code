import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  buildNewThreadHandoffDraft,
  deriveLongThreadHandoffState,
  THREAD_HANDOFF_REQUEST_PROMPT,
} from "@t3tools/client-runtime/state/long-thread-handoff";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { MessageId, type RunId, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Notice } from "../../components/ui/Notice";
import { uuidv4 } from "../../lib/uuid";
import {
  readAssistantMessageText,
  useProject,
  useQuietThreadProjection,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  getComposerDraftSnapshot,
  setComposerDraftText,
  updateComposerDraftSettings,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

interface MobileDismissalRecord {
  readonly milestone: number | null;
  readonly readyRunId: RunId | null;
}

const EMPTY_DISMISSAL: MobileDismissalRecord = { milestone: null, readyRunId: null };
let dismissals: Readonly<Record<string, MobileDismissalRecord>> = {};
const listeners = new Set<() => void>();

function notifyDismissals(): void {
  for (const listener of listeners) listener();
}

function dismissMilestone(threadKey: string, milestone: number): void {
  const existing = dismissals[threadKey] ?? EMPTY_DISMISSAL;
  if (existing.milestone !== null && existing.milestone >= milestone) return;
  dismissals = { ...dismissals, [threadKey]: { ...existing, milestone } };
  notifyDismissals();
}

function dismissReadyRun(threadKey: string, runId: RunId): void {
  const existing = dismissals[threadKey] ?? EMPTY_DISMISSAL;
  if (existing.readyRunId === runId) return;
  dismissals = { ...dismissals, [threadKey]: { ...existing, readyRunId: runId } };
  notifyDismissals();
}

function subscribeDismissals(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function useThreadDismissal(threadKey: string): MobileDismissalRecord {
  return useSyncExternalStore(
    subscribeDismissals,
    () => dismissals[threadKey] ?? EMPTY_DISMISSAL,
    () => EMPTY_DISMISSAL,
  );
}

export function LongThreadHandoffNotice(props: {
  readonly threadKey: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly thread: EnvironmentThreadShell;
  readonly canOperateThread: boolean;
  readonly busy: boolean;
  readonly hasQueuedMessages: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const project = useProject(scopeProjectRef(props.thread.environmentId, props.thread.projectId));
  const quietProjection = useQuietThreadProjection(props.threadRef);
  const draftSettings = useComposerDraftSettings(props.threadKey);
  const dismissal = useThreadDismissal(props.threadKey);
  const startThreadTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [requesting, setRequesting] = useState(false);

  if (draftSettings.freshContext === true) return null;

  const projection = quietProjection?.projection ?? null;
  const handoffState = deriveLongThreadHandoffState({
    projection,
    project,
    canOperateThread: props.canOperateThread,
    dismissedMilestone: dismissal.milestone,
    dismissedReadyRunId: dismissal.readyRunId,
  });
  if (handoffState.kind === "none") return null;

  const hasQueuedRuns =
    props.hasQueuedMessages || (projection?.runs.some((run) => run.status === "queued") ?? false);
  const summarizeDisabled = requesting || !props.canOperateThread || props.busy || hasQueuedRuns;

  const handleSummarize = async () => {
    if (summarizeDisabled) return;
    setRequesting(true);
    const result = await startThreadTurn({
      environmentId: props.thread.environmentId,
      input: {
        threadId: props.thread.id,
        message: {
          messageId: MessageId.make(uuidv4()),
          role: "user",
          text: THREAD_HANDOFF_REQUEST_PROMPT,
          attachments: [],
        },
        modelSelection: draftSettings.modelSelection ?? props.thread.modelSelection,
        runtimeMode: draftSettings.runtimeMode ?? props.thread.runtimeMode,
        interactionMode: "default",
      },
    });
    setRequesting(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not generate handoff summary`,
        errorDisplayMessage(error, messages) ?? gt`Failed to start summary turn.`,
      );
    }
  };

  const handleContinueInNewThread = (assistantItemId: string, runId: RunId) => {
    if (props.threadRef === null) return;
    const summary = readAssistantMessageText(props.threadRef, assistantItemId);
    if (!summary || summary.trim().length === 0) {
      Dialog.alert(
        gt`Handoff summary unavailable`,
        gt`Wait for the summary reply to finish loading and try again.`,
      );
      return;
    }
    const currentDraftText = getComposerDraftSnapshot(props.threadKey).text;
    const draftPrompt = buildNewThreadHandoffDraft({
      sourceThreadId: props.thread.id,
      sourceThreadTitle: props.thread.title,
      summary,
      followUpDraft: currentDraftText,
    });
    const draftKey = createNewTaskDraft({
      environmentId: props.thread.environmentId,
      projectId: props.thread.projectId,
    });
    setComposerDraftText(draftKey, draftPrompt);
    updateComposerDraftSettings(draftKey, {
      modelSelection: draftSettings.modelSelection ?? props.thread.modelSelection,
      runtimeMode: draftSettings.runtimeMode ?? props.thread.runtimeMode,
      interactionMode: draftSettings.interactionMode ?? props.thread.interactionMode,
    });
    const fellBackToRoot = props.thread.worktreePath !== null && props.thread.settledAt !== null;
    dismissReadyRun(props.threadKey, runId);
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId: String(props.thread.environmentId),
          projectId: String(props.thread.projectId),
          draftId: draftKey,
          branch: fellBackToRoot ? null : props.thread.branch,
          worktreePath: fellBackToRoot ? null : props.thread.worktreePath,
        },
      },
    });
  };

  if (handoffState.kind === "summarizing") {
    return (
      <View className="px-4 pb-3">
        <Notice
          message={gt`Summarizing thread for handoff… Continue in a fresh thread as soon as it finishes.`}
          icon="arrow.clockwise"
          floating
        />
      </View>
    );
  }

  if (handoffState.kind === "ready") {
    return (
      <View className="gap-2 px-4 pb-3">
        <Notice
          message={gt`Handoff summary is ready. Open a fresh thread with this summary pre-filled.`}
          icon="arrow.clockwise"
          floating
          dismissLabel={gt`Dismiss handoff summary`}
          onDismiss={() => dismissReadyRun(props.threadKey, handoffState.runId)}
        />
        <Button
          size="compact"
          tone="primary"
          label={gt`Continue in new thread`}
          onPress={() =>
            handleContinueInNewThread(handoffState.assistantItemId, handoffState.runId)
          }
        />
      </View>
    );
  }

  return (
    <View className="gap-2 px-4 pb-3">
      <Notice
        message={gt`This thread has reached ${{ count: handoffState.turnCount }} turns. Summarize and continue in a fresh thread to keep context sharp.`}
        icon="arrow.clockwise"
        floating
        dismissLabel={gt`Keep going here`}
        onDismiss={() => dismissMilestone(props.threadKey, handoffState.milestone)}
      />
      <Button
        size="compact"
        tone="secondary"
        loading={requesting}
        disabled={summarizeDisabled}
        label={gt`Summarize for new thread`}
        onPress={() => void handleSummarize()}
      />
    </View>
  );
}
