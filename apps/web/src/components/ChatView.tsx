import {
  composerRequiresModifier,
  composerShortcutEmpty,
} from "@t3tools/client-runtime/composer-shortcut-context";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg, useGT, useMessages, plural, part as gtPart } from "gt-react";
import { ChildThreadApprovals } from "./chat/ChildThreadApprovals";
import {
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
} from "./chat/runtimeModeConfig";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { draftModelDeadlines, resolveDraftModel } from "./draftModelRouting";
import { queuedRunEditBlockedReason } from "@t3tools/client-runtime/queued-run-edit";
import { ScrollToEndButton, WorkspaceFileDropOverlay } from "./chat/TimelineOverlays";
import { usePasteToFocusComposer } from "./chat/usePasteToFocusComposer";
import { useFocusComposerOnThreadOpen } from "./chat/useFocusComposerOnThreadOpen";
import {
  announcedRun,
  isDetailBehindShell,
} from "@t3tools/client-runtime/state/thread-activity-announcement";
import {
  deriveAvailableRevertTurnCounts,
  hasThreadStartCheckpoint,
  presentThreadShellFromProjection,
} from "./ChatView.logic";
import { usePullRequestDraftThread } from "./chat/usePullRequestDraftThread";
import { usePullRequestLinking } from "../hooks/usePullRequestLinking";
import { environmentFileAttachmentBytes } from "./chat/composerAttachmentFiles";
import { useComposerSelection } from "./chat/useComposerSelection";
import { useComposerFocus } from "./chat/useComposerFocus";
import { useProjectCloneBanner } from "./chat/useProjectCloneBanner";
import { useAttachmentPreviewHandoff } from "./chat/useAttachmentPreviewHandoff";
import {
  applyOptimisticUserMessagesAction,
  createOptimisticBlobPreviews,
  emptyOptimisticUserMessages,
  reconcileOptimisticUserMessages,
} from "./chat/optimisticUserMessages";
import { useTimelineRewind } from "./chat/useTimelineRewind";
import { useThreadLifecycle } from "./chat/useThreadLifecycle";
import { useRightPanelActions } from "./chat/useRightPanelActions";
import { type TerminalLaunchContext, useChatTerminalActions } from "./chat/useChatTerminalActions";
import { useComposerSend } from "./chat/useComposerSend";
import { useComposerResume } from "./chat/useComposerResume";
import { ThreadFind, ThreadFindCanvas } from "./chat/ThreadFindProvider";
import { closeThreadFindIn, openThreadFind, useThreadFindOpen } from "./chat/threadFindStore";
import { THREAD_FIND_BAR_RESERVED_HEIGHT } from "./chat/ThreadFindBar";
import { useUsageLimitRecoveryBannerItem } from "./chat/UsageLimitRecoveryBanner";
import {
  isThreadEnvironmentLocked,
  resolveDraftHeroState,
  resolveThreadErrorBanner,
} from "./ChatView.logic";
import {
  hasQueuedManagerUserMessage,
  queuedManagerTurnItems,
  useManagerQueueDelivery,
} from "./chat/useManagerQueueDelivery";
import { useQueuedRunEdit } from "./chat/useQueuedRunEdit";
import { recallCheckoutIsRepo, rememberCheckoutIsRepo } from "./ChatView.logic";
import { useLogicalProjectEnvironments } from "../hooks/useLogicalProjectEnvironments";
import { useStableCallback } from "../hooks/useStableCallback";
import { useProjectScriptEditing } from "./chat/useProjectScriptEditing";
import { RightPanelSurfaceContent } from "./chat/RightPanelSurfaceContent";
import {
  filterNonRolledBackSubagentShells,
  hasAnyThreadSubagents,
  partitionProjectionSubagents,
} from "@t3tools/client-runtime/state/thread-subagents";
import { hasActiveFamilySubagents } from "./chat/threadSubagentsPanel.logic";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import { usePendingThreadRequests } from "./chat/usePendingThreadRequests";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { resolveWorktreeRepositorySelection } from "@t3tools/client-runtime/state/thread-repositories";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts";
import { feedbackBannerItem } from "./chat/ComposerFeedback";
import { freshSessionBannerItem } from "./chat/ComposerFreshSession";
import { longThreadHandoffBannerItem } from "./chat/LongThreadHandoffBanner";
import {
  dismissLongThreadHandoffMilestone,
  dismissLongThreadHandoffReadyRun,
  useLongThreadHandoffDismissal,
} from "./chat/longThreadHandoffDismissStore";
import {
  activeTurnsSinceContextBoundary,
  deriveLongThreadHandoffState,
  isEligibleForLongThreadHandoff,
  latestHandoffSummaryRun,
  LONG_THREAD_HANDOFF_MANUAL_MIN_TURNS,
  THREAD_HANDOFF_REQUEST_PROMPT,
} from "@t3tools/client-runtime/state/long-thread-handoff";
import { openHandoffNewThread } from "../lib/openHandoffNewThread";
import { heldComposerSendBannerItem } from "./chat/ComposerHeldSendBanner";
import { armFreshSession, disarmFreshSession, useFreshSessionArmed } from "./chat/freshSessionArms";
import {
  cancelHeldComposerSend,
  countPreparingComposerImages,
  invalidatePendingSubmit,
  useComposerSendHeld,
} from "./chat/preparingComposerImages";
import { useUsageLimitsPanel } from "./chat/useUsageLimitsPanel";
import { useWorktreeSetup } from "./chat/useWorktreeSetup";
import { useChatShortcuts } from "./chat/useChatShortcuts";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspaceAtom } from "../state/threadWorkspace";
import { MissingWorkspaceWarning } from "./chat/ThreadWorkspaceDialog";
import { ChatBannerLane } from "./chat/ChatBannerLane";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  latestProviderTurnForAttempt,
  missingWorkspacePath,
  WORKSPACE_MISSING_ERROR_CODE,
  type AssistantCitation,
  type ResponseContextRecord,
  type ChatFileAttachment,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type PreviewAnnotationPayload,
  ProviderInstanceId,
  type RunId,
  type ServerProvider,
  type OrchestrationV2ProjectedTurnItem,
  type ScopedThreadRef,
  type ThreadContextRecord,
  type ThreadId,
  ProviderInteractionMode,
  resolveIdleCompaction,
  RuntimeMode,
} from "@t3tools/contracts";
import {
  canResumeThread,
  deriveProviderSubagentStatus,
  deriveProviderExtensionStatuses,
  deriveReportedModelSelection,
  deriveResumableRunId,
  formatModelSelectionEffort,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveLatestThreadRun,
  presentProviderStarting,
  pendingProviderStartup,
  deriveThreadPendingBackgroundTasks,
  deriveThreadStructureRuntime,
  limitRecoveryOwnsSnooze,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  resolveWorkflowOpening,
  workflowOpeningParentThreadId,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  getUserQueuedThreadRuns,
  threadCanSteer,
  threadSupportsProviderHandoff,
} from "@t3tools/client-runtime/state/thread-workflows";
import { resolvePendingHandoff } from "@t3tools/client-runtime/handoff";
import { HandoffRow } from "./chat/V2LifecycleRow";
import {
  codexFeedbackMessage,
  deriveWorkspaceMutationId,
  isCompleteTurnItemRow,
  resolveThreadSyncPhase,
  shouldShowLoadEarlierControl,
  type CodexFeedbackSubmission,
  resolveLatestForkTarget,
} from "@t3tools/client-runtime/state/threads";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { projectScriptCwd, resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  latestExecutedRun,
  orchestrationV2WorktreePending,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useAtomValue } from "@effect/atom-react";
import {
  type CSSProperties,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { WorkspaceMutationIdContext } from "./chat/ChatMarkdownMedia";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  assistantCitationFromLocation,
  selectAssistantCitationHref,
  selectAssistantCitationKey,
  useSideChatCitationReveal,
} from "../lib/assistantCitationNavigation";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { useStore } from "zustand";
import { shallow } from "zustand/vanilla/shallow";
import { useShallow } from "zustand/react/shallow";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { isElectron } from "../env";
import { useActiveThreadRef } from "../hooks/useActiveThreadRef";
import { formatAssistantCitationForComposer } from "../composer-logic";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  derivePhase,
  deriveActiveWorkStartedAt,
  deriveCanInterruptRunningThread,
  findLatestTaskList,
  isLatestRunSettled,
  type TimelineEntry,
} from "../session-logic";
import { type LegendListRef } from "@legendapp/list/react";
import { useWorkspaceRevision } from "../hooks/useWorkspaceRevision";
import { DEFAULT_INTERACTION_MODE, type ChatMessage } from "../types";
import { buildThreadRouteParams } from "../threadRoutes";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { useTheme } from "../hooks/useTheme";
import { copyActiveReference } from "../lib/copyThreadReference";
import { subscribeSnapShotComposerFocus } from "../lib/desktopSnapShot";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { FileMetadataThreadProvider } from "../hooks/FileMetadataThreadProvider";
import { useRightPanelSheetLayout } from "../hooks/useRightPanelSheetLayout";
import { PopoverCreateHandle } from "./ui/popover";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  availablePanelSurfaces,
  useRightPanelStore,
} from "../rightPanelStore";
import { isPreviewSupportedInRuntime } from "../previewStateStore";
import { ThreadPreviewMiniPlayerHost } from "./preview/ThreadPreviewMiniPlayerHost";
import { useThreadPreviewCanvasSource } from "./preview/threadPreviewMiniPlayerState";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  selectCanvasMeasurements,
} from "./chat/canvasStore";
import { usePreviewSession } from "./preview/usePreviewSession";

import {
  previewMiniPlayerSourceKey,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "../previewMiniPlayerStore";
import { threadPullRequestPanelTarget } from "./pullRequest/pullRequestDetail.logic";
import { LinkPullRequestDialogHost } from "./pullRequest/LinkPullRequestDialog";
import { GuestPendingMessages } from "./chat/GuestShareControls";
import {
  ThreadHandoffFollower,
  threadHandoffSendBlockReason,
  useThreadHandoffBannerItem,
} from "./chat/ThreadHandoffBanner";
import { BranchToolbar, type BranchToolbarHandle } from "./BranchToolbar";
import { ComposerContextPermissions } from "./ComposerContextPermissions";
import { makeWorkspaceFileDropHandlers } from "./chat/workspaceFileDrop";
import { isEditableFocused } from "../lib/editableFocus";
import { backgroundVoiceInput, hasPresentedActiveVoiceInput } from "../speech/voiceInputSession";
import { DEFAULT_RESOLVED_KEYBINDINGS, isMacPlatform } from "@t3tools/shared/keybindings";
import { effectiveShortcutsForCommand, shortcutLabelForCommand } from "../keybindings";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { toastManager } from "./ui/toast";
import { projectScriptIdFromCommand } from "~/projectScripts";
import { newMessageId } from "~/lib/utils";
import {
  isInSideChatPane,
  resolveThreadOpenRoute,
  type SideChatParentPanel,
} from "~/lib/sideChatPane";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { useThreadPopoutStore } from "~/threadPopoutStore";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
  shouldShowInstanceBadge,
} from "../providerInstances";
import {
  useClientSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "../hooks/useSettings";
import { useDeadlinePassed, useNowAfterDeadlines } from "../hooks/useDeadline";
import { usePanelAnimationSettings, usePanelPresence } from "../panelAnimations";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useWorktreeRepositoryChoices } from "../hooks/useWorktreeRepositoryChoices";
import { useRememberedWorktreeRepositories } from "../worktreeRepositoryChoiceStore";
import { useActiveCopyReferenceReader } from "../hooks/useActiveCopyReferenceTarget";
import { isPreviewFocused } from "../lib/previewFocus";
import { getTerminalFocusOwner } from "../lib/terminalFocus";
import { draftModelSelectionApplies, threadHasStarted } from "../lib/chatThreadActions";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  isSameFileDropTarget,
  useSidebarPendingFileDropStore,
} from "../sidebarPendingFileDropStore";
import {
  composerDraftHasNonPromptContent,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftThreadEnvMode,
  composerTargetKey,
  useComposerDraftStore,
  DraftId,
} from "../composerDraftStore";
import { type TerminalContextDraft } from "../lib/terminalContext";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useKnownTerminalSessions, useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../state/query";
import { filesystemEnvironment } from "../state/filesystem";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { useEnvironmentScope } from "~/state/session";
import {
  primaryServerKeybindingsAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../state/server";
import { holdBrowserTraceUploads } from "../state/browserTraceUpload";
import { hostEnvironmentIdAtom } from "../state/primaryEnvironment";
import { FORK_UNAVAILABLE } from "@t3tools/client-runtime/state/composer-dispatch";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import {
  resolveProviderMentionSkillsForCwd,
  resolveProvidersForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { chatGitStatusAtom, NO_CHAT_GIT_STATUS_ATOM, vcsEnvironment } from "../state/vcs";
import {
  type EnvironmentPresentation,
  useEnvironment,
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
  usePrimaryEnvironment,
} from "../state/environments";
import {
  readAssistantMessageText,
  readThreadShell,
  resolveThreadDetailRef,
  useEnvironmentSupportsServerBrowser,
  useProject,
  useQuietThreadProjection,
  useThreadUpdatedAt,
  useThreadLastVisitedAt,
  useQuietThreadVisibleTurnItems,
  useThreadError,
  useThreadStatus,
  useThreadHistory,
  useDescendantSubagentShells,
  useQuietThreadShell,
  useQuietThreadShells,
  useQuietThreadShellSelector,
  useReopenedRemoteTasks,
  useThreadCheckpointSummaries,
} from "../state/entities";
import { isGuaguaManagerThread } from "@t3tools/shared/guaguaManagerThread";
import { guaguaDraftQuestionPrefix, useGuaguaRailStore } from "../backgroundRelayStore";
import { useGuaguaDisplayNameIf } from "../guaguaAvatarStore";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";
import { ComposerTaskProgress } from "./chat/ComposerTaskProgress";
import { deriveComposerTaskProgress } from "./chat/ComposerTaskProgress.logic";
import {
  buildComposerPromptHistoryEntries,
  type ComposerPromptHistory,
} from "./chat/composerPromptHistory";
import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";
import { DraftStarterChips } from "./chat/DraftStarterChips";
import { shouldShowDraftStarterChips } from "./chat/draftStarterChips.logic";
import { ExpandedImageDialogHost, openExpandedImagePreview } from "./chat/ExpandedImageDialog";
import { pendingDraftWork } from "./chat/pendingDraftWork";
import {
  BackgroundRelayRail,
  formatGuaguaExecutionReceiptMessage,
  type GuaguaAnswerInput,
  type GuaguaBringToChatInput,
} from "./chat/BackgroundRelayRail";
import { GuaguaActivity } from "./chat/GuaguaActivity";
import { managerAttention, reconcileManagerActivity } from "./chat/guaguaWork";
import { collectManagerActivity } from "./chat/guaguaActivity.logic";
import { GuaguaDetailsPopover } from "./chat/GuaguaDetailsPopover";
import { resolveModelAvatarBrand } from "./chat/chatAvatar.logic";
import { dismissQuotedGuaguaCardAfterSend } from "./chat/guaguaCardQuote";
import { guaguaCardQuoteBannerItem } from "./chat/GuaguaCardQuotePreview";
import { isBackgroundRelayEnabledForThread } from "./chat/backgroundRelay.logic";
import { adaptGuaguaRelayModel, summarizeGuaguaRelaySnapshot } from "./chat/guaguaRelayAdapter";
import {
  BranchRestoreConfirmHost,
  openBranchRestoreConfirm,
  PullRequestThreadDialogHost,
  RevertConfirmHost,
} from "./chat/ChatOverlayHosts";
import type { AssistantCitationRequest } from "./chat/AssistantCitationSource";
import { useCitedHistory } from "./chat/citationProcedure";
import type {
  MessagesTimelineHistoryControls,
  TimelineTurnNavigation,
} from "./chat/MessagesTimeline";
import { ThreadTimeline } from "./chat/ThreadTimeline";
import { NativeChildWorkDialog } from "./chat/NativeChildWorkDialog";
import { ProviderSubagentBar } from "./chat/ProviderSubagentBar";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import { resolveScrollToEndClearance } from "./composerFooterLayout";
import { ChatHeader } from "./chat/ChatHeader";
import { useSideChat } from "./chat/useSideChat";
import { sideThreadComposer, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { useOpenSurfaceInMainView } from "../hooks/useOpenSurfaceInMainView";
import { useRemoteOpenState } from "~/remoteOpen";
import { shouldShowOpenInPicker } from "./chat/OpenInPicker.logic";
import { useOpenFavoriteEditorShortcut } from "./chat/OpenInPickerShortcut";
import {
  PanelLayoutControls,
  type PanelLayoutControlsProps,
  RightPanelMaximizeControl,
  ThreadPanelHeaderControl,
  WorkspaceTitlebarControls,
} from "./chat/PanelLayoutControls";
import type { ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { ThreadDetailsPanel } from "./chat/ThreadDetailsPanel";
import { NoActiveThreadState } from "./NoActiveThreadState";
import {
  offersWorkspaceModes,
  resolveEffectiveEnvMode,
  resolveLocalCheckoutBranchMismatch,
  shouldShowComposerContextStrip,
  shouldShowEnvironmentIndicator,
} from "./BranchToolbar.logic";
import {
  getProviderStatusDismissalKey,
  shouldShowProviderStatusBanner,
  useProviderStatusBannerDismissed,
} from "./chat/ProviderStatusBanner";
import {
  getThreadErrorBannerKey,
  isThreadErrorBannerDismissedForSession,
  shouldShowThreadErrorBanner,
} from "./chat/ThreadErrorBanner";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./chat/QueuedRunsControl";
import { useThreadLinkedPullRequest } from "./pullRequest/useThreadLinkedPullRequest";
import { useProactivePanels } from "../hooks/useProactivePanels";
import { useIncrementalTimelineEntries } from "../hooks/useIncrementalTimelineEntries";
import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import { modelFallbackBannerItem } from "./chat/ComposerUsageLimits";
import { ComposerSurface } from "./chat/ComposerSurface";
import { hasAvailableCompactionProvider } from "./chat/compaction.logic";
import {
  deriveLatestContextWindowSnapshot,
  hasDismissedResumeCompaction,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
  resumeCompactionAvailableAtMs,
} from "@t3tools/client-runtime/state/context-window";
import {
  MOBILE_COMPOSER_VIEW_TRANSITION_NAME,
  MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME,
} from "./chat/draftHeroTransition";
import {
  buildLocalDraftThread,
  deriveCommittedServerUserMessageIds,
  deriveTimelineWorking,
  dismissBranchMismatchForSession,
  shouldRenderPreviewMiniPlayer,
  deriveLockedProvider,
  resolveFileAttachmentUrl,
  resolveComposerProviderSelection,
  resolveThreadMetadataUpdateForNextTurn,
  resolveSendEnvMode,
  startNewThreadForProject,
  codexArtifactTemplatePromptToAppend,
  shouldRefocusComposerOnWindowFocus,
  hasCompactableConversation,
} from "./ChatView.logic";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useComposerHandleContext } from "../composerHandleContext";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import {
  readEnvironmentScope,
  readPreparedConnection,
  usePreparedConnection,
} from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { observeResize } from "~/lib/observeResize";
import { ThreadVisitWatermark } from "./chat/ThreadVisitWatermark";
import { ChatTerminalDrawers } from "./chat/ChatTerminalDrawers";
import { RightPanelTerminalReconciler } from "./PersistentThreadTerminals";
import { ChatRightPanel } from "./chat/ChatRightPanel";
import type { RightPanelTabsHandle } from "./RightPanelTabs";
import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import { useDraftEnvironmentRouting } from "./chat/useDraftEnvironmentRouting";
import { branchMismatchBannerItem, extensionStatusBannerItem } from "./chat/ThreadActivityBanners";
import { ThreadNow, ThreadSyncStatus } from "./chat/ThreadNow";
import { threadRuntimeIsActive, type ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { resolveUnstartedThreadModelSelection } from "@t3tools/client-runtime/state/unstarted-thread-model";
import { useDelayedStatus } from "../hooks/useDelayedStatus";
import { useTimelineFollow } from "./chat/useTimelineFollow";
import { onOpenThreadTimelineAtEnd } from "./chat/timelineScrollAnchoring";
import {
  type EnvironmentUnavailableState,
  useSystemComposerBanners,
} from "./chat/useSystemComposerBanners";
import { useDraftHeroLayoutTransition } from "./chat/useDraftHeroLayoutTransition";
import { useLocalDispatchState } from "./chat/useLocalDispatchState";
import {
  draftFanoutSelectionsAtom,
  draftSendState,
  EMPTY_QUICK_SEND_THREAD_STATE_ATOM,
  quickSendInFlightAtom,
  quickSendPendingWriteAtom,
} from "./chat/chatViewSend";
import { threadHasCaughtUpTo } from "@t3tools/client-runtime/state/threads";
import { GUAGUA_QUICK_REPORT_MESSAGE } from "./chat/ComposerQuickReportButton";
import {
  isCompactCommandMessage,
  type LocalThreadErrorEntry,
  makeThreadErrorSetter,
} from "./ChatView.logic";

const EMPTY_PROVIDERS: ServerProvider[] = [];
const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
const EMPTY_PROVIDER_MODELS: ServerProvider["models"] = [];
const EMPTY_USAGE_LIMIT_SOURCES: UsageLimitSourceSnapshots = [];
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";

const EMPTY_FEEDBACK_SUBMISSIONS: ReadonlyArray<CodexFeedbackSubmission> = [];
const EMPTY_PROVIDER_SKILLS: ServerProvider["skills"] = [];
const EMPTY_TURN_ITEMS: ThreadStructure["turnItems"] = [];
const NO_QUEUED_TURN_ITEMS: ReturnType<typeof queuedManagerTurnItems> = [];
const EMPTY_RUNS: ThreadStructure["runs"] = [];
const EMPTY_AUTO_UPDATE_ENVIRONMENTS: ReadonlyArray<EnvironmentPresentation> = [];
const EMPTY_COMPOSER_BANNER_ITEMS: ReadonlyArray<ComposerBannerStackItem> = [];
const EMPTY_THREAD_CONTEXTS: ReadonlyArray<ThreadContextRecord> = [];

const EMPTY_PENDING_FILE_SURFACE_IDS: ReadonlySet<string> = new Set();

type ChatViewProps =
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      /** A side chat in its parent's right panel; the parent keeps the keyboard and workspace UI. */
      embedded?: SideChatParentPanel;
      routeKind: "server";
      draftId?: never;
    }
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      embedded?: never;
      routeKind: "draft";
      draftId: DraftId;
    };

const DismissedFallbackWindowSchema = Schema.NullOr(Schema.String);

const ignoreComposerFocus = () => {};

function createPromptHistoryReader(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly renderedRows: ReturnType<typeof useQuietThreadVisibleTurnItems>;
}) {
  const { threadRef, entries, renderedRows } = input;
  return (): ComposerPromptHistory => {
    const history =
      threadRef && appAtomRegistry.get(environmentThreadDetails.historyAtom(threadRef));
    const rows =
      threadRef &&
      appAtomRegistry.get(environmentThreadDetails.quietVisibleTurnItemsAtom(threadRef));
    // A completed page can reach the store before React commits its timeline entries.
    const currentEntries =
      rows === null || rows === renderedRows
        ? entries
        : deriveTimelineEntriesFromVisibleTurnItems({
            visibleTurnItems: rows.filter(isCompleteTurnItemRow),
            optimisticMessages: [],
            anchoredMessages: entries.flatMap((entry) =>
              entry.kind === "message" && entry.projectedItem === undefined ? [entry.message] : [],
            ),
          });
    // Recall stops at the newest gap until it has loaded the prompts inside it.
    const gap = history?.gaps?.at(-1);
    const cursor = gap?.cursor ?? (history?.hasMoreHistory ? history.historyCursor : null);
    return {
      entries: buildComposerPromptHistoryEntries(
        currentEntries.flatMap((entry) =>
          entry.kind === "message" &&
          (gap === undefined ||
            entry.projectedItem === undefined ||
            entry.projectedItem.item.ordinal >= gap.ordinal)
            ? [entry.message]
            : [],
        ),
      ),
      earlier:
        threadRef && cursor !== null
          ? {
              cursor,
              load: async () => {
                await runAtomCommand(
                  appAtomRegistry,
                  threadEnvironment.loadEarlierHistory,
                  {
                    environmentId: threadRef.environmentId,
                    input: {
                      threadId: threadRef.threadId,
                      ...(gap === undefined ? {} : { gapSeamItemId: gap.seamItemId }),
                    },
                  },
                  { reportFailure: false },
                );
              },
            }
          : null,
    };
  };
}

const selectShellTitle = (shell: EnvironmentThreadShell | null) => shell?.title ?? null;
const selectShellWorktreePath = (shell: EnvironmentThreadShell | null) =>
  shell?.worktreePath ?? null;

export default function ChatView(props: ChatViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const {
    environmentId,
    threadId,
    routeKind,
    onDiffPanelOpen,
    reserveTitleBarControlInset = true,
    forceExpandedMobileComposer = false,
    embedded: parentPanel,
  } = props;
  const embedded = parentPanel !== undefined;
  const view = useOwnerWindow();
  // A thread pop-out draws the whole workspace in its own window. It is pinned to its thread:
  // only the main window's chat follows the app's route and takes app-wide actions.
  const poppedOut = !embedded && view !== window;
  const panelHostWorktreePath = useQuietThreadShellSelector(
    parentPanel?.hostRef ?? null,
    selectShellWorktreePath,
  );
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const draftId = routeKind === "draft" ? props.draftId : null;
  const handleNewThread = useNewThreadHandler();
  const routeThreadRef = scopeThreadRef(environmentId, threadId);
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed route thread key to a ref that async handlers check before applying results
  useLayoutEffect(() => {
    currentRouteThreadKeyRef.current = routeThreadKey;
    return () => {
      currentRouteThreadKeyRef.current = null;
    };
  }, [routeThreadKey]);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const setThreadRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  const setThreadInteractionMode = useOrchestrationCommand(threadEnvironment.setInteractionMode, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const baseComposerDraftTarget: ScopedThreadRef | DraftId =
    routeKind === "server" ? routeThreadRef : props.draftId;
  const draftThread = useComposerDraftStore((store) =>
    routeKind === "server"
      ? store.getDraftSessionByRef(routeThreadRef)
      : draftId
        ? store.getDraftSession(draftId)
        : null,
  );
  const serverThreadShell = useQuietThreadShell(routeThreadRef);
  const routeThreadDetailRef = resolveThreadDetailRef(routeThreadRef, {
    shellExists: serverThreadShell !== null,
    waitForShell: draftThread !== null,
  });
  const serverThreadProjection = useQuietThreadProjection(routeThreadDetailRef);
  const serverProjection = serverThreadProjection?.projection ?? null;
  // Only the shell-less fallback needs these; with a shell, the shell carries them.
  const fallbackDetailRef = serverThreadShell === null ? routeThreadDetailRef : null;
  const fallbackUpdatedAt = useThreadUpdatedAt(fallbackDetailRef);
  const fallbackLastVisitedAt = useThreadLastVisitedAt(fallbackDetailRef);
  const serverThread =
    serverThreadShell !== null || serverProjection === null || fallbackUpdatedAt === null
      ? serverThreadShell
      : presentThreadShellFromProjection(environmentId, threadId, serverProjection, {
          updatedAt: fallbackUpdatedAt,
          lastVisitedAt: fallbackLastVisitedAt,
        });
  const promptRef = useRef("");
  const localComposerRef = useRef<ChatComposerHandle | null>(null);
  const composerRef = useComposerHandleContext() ?? localComposerRef;
  const queuedRunEdit = useQueuedRunEdit({
    environmentId,
    routeThreadRef,
    currentRouteThreadKeyRef,
    threadDraftTarget: baseComposerDraftTarget,
    activeThreadId: serverThread !== null || draftThread !== null ? threadId : null,
    serverProjection,
    promptRef,
    composerRef,
  });
  const composerDraftTarget = queuedRunEdit.draftTarget;
  const reportedModelSelection = serverProjection
    ? deriveReportedModelSelection(serverProjection)
    : null;
  const threadStatus = useThreadStatus(routeThreadDetailRef);
  const threadSyncError = useThreadError(routeThreadDetailRef);
  const threadSyncPhase = resolveThreadSyncPhase({
    detailExists: serverProjection !== null,
    shellExists: serverThread !== null,
    status: threadStatus,
    hasError: threadSyncError !== null,
  });
  const syncingPrimaryThread =
    environmentId === primaryEnvironment?.environmentId &&
    threadSyncError === null &&
    (threadSyncPhase === "loading" || threadSyncPhase === "syncing");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep telemetry off the link while this view catches up.
  useEffect(
    () => (syncingPrimaryThread ? holdBrowserTraceUploads() : undefined),
    [syncingPrimaryThread],
  );
  const threadDetailLoading = threadSyncPhase === "loading";
  // Held back briefly, so a quick sync does not flash a status line at the end of the timeline.
  const delayedThreadSyncPhase = useDelayedStatus(routeThreadKey, threadSyncPhase);
  const activeProviderThread = serverProjection?.providerThreads.find(
    (thread) => thread.id === serverProjection.thread.activeProviderThreadId,
  );
  const activeThreadLiveTokenUsage = latestProviderTurnTokenUsage(
    serverProjection ? keptProviderTurns(serverProjection) : [],
    serverProjection,
    activeProviderThread,
  );
  const serverVisibleTurnItems = useQuietThreadVisibleTurnItems(routeThreadDetailRef);
  const serverThreadHistory = useThreadHistory(routeThreadDetailRef);
  const loadOldestTimelineHistory = (signal: AbortSignal) => {
    if (routeThreadDetailRef === null) return;
    return loadEarlierThreadHistory(
      {
        environmentId: routeThreadDetailRef.environmentId,
        input: { threadId: routeThreadDetailRef.threadId, throughStart: true },
      },
      { signal },
    );
  };
  const hasDeferredTurnWork = serverVisibleTurnItems.some(
    (row) => row.item.deferredWork?.deferredTurn === true,
  );
  const threadHistoryControls = (() => {
    const historyGaps = serverThreadHistory.gaps ?? [];
    if (
      routeThreadDetailRef === null ||
      (!shouldShowLoadEarlierControl(serverThreadHistory) &&
        historyGaps.length === 0 &&
        !hasDeferredTurnWork)
    ) {
      return undefined;
    }
    return {
      hasMoreHistory: serverThreadHistory.hasMoreHistory,
      loading: serverThreadHistory.loading,
      error: serverThreadHistory.error,
      gaps: historyGaps,
      onLoadEarlier: (throughEntryId, runId) => {
        void loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: {
            threadId: routeThreadDetailRef.threadId,
            // This timeline draws gaps, so a target far back loads as the page around it.
            ...(throughEntryId === undefined ? {} : { throughEntryId, detach: true }),
            ...(runId === undefined ? {} : { runId }),
          },
        });
      },
      onLoadGap: (gapSeamItemId) =>
        loadEarlierThreadHistory({
          environmentId: routeThreadDetailRef.environmentId,
          input: { threadId: routeThreadDetailRef.threadId, gapSeamItemId },
        }),
    };
  })() as MessagesTimelineHistoryControls | undefined;
  const committedServerMessageIds = deriveCommittedServerUserMessageIds(serverVisibleTurnItems);
  // Queued messages have no turn item until starting, so cancellation must retire their optimistic rows
  // separately.
  const serverAcknowledgedUserMessageIds = (() => {
    const ids = new Set(committedServerMessageIds);
    for (const message of serverProjection?.messages ?? []) {
      if (message.role === "user") ids.add(message.id);
    }
    return ids;
  })();
  const settings = useEnvironmentSettings(environmentId);
  const clientSettingsHydrated = useClientSettingsHydrated();
  const timestampFormat = settings.timestampFormat;
  const navigate = useNavigate();
  // Selects a quote link's location only: any other navigation would render the outgoing
  // thread once more before the route's params change.
  const routeCitationHref = useLocation({ select: selectAssistantCitationHref });
  const routeCitationKey = useLocation({ select: selectAssistantCitationKey });
  // A pop-out's quote is its own: the URL belongs to the main window.
  const popoutCitation = useThreadPopoutStore((state) =>
    poppedOut ? state.citations[routeThreadKey] : undefined,
  );
  const routeCitation =
    routeCitationHref === null ? null : assistantCitationFromLocation(routeCitationHref);
  const locationCitation = poppedOut ? (popoutCitation?.citation ?? null) : routeCitation;
  const citationActivation = poppedOut
    ? (popoutCitation?.activation ?? "")
    : (routeCitationKey ?? routeCitationHref ?? "");
  const citationRequest: AssistantCitationRequest | null =
    locationCitation &&
    locationCitation.environmentId === environmentId &&
    locationCitation.threadId === threadId
      ? { citation: locationCitation, key: citationActivation }
      : null;
  useSideChatCitationReveal(
    embedded || poppedOut ? null : routeThreadRef,
    locationCitation,
    citationActivation,
  );
  const citationHistory = useCitedHistory(citationRequest);
  const { resolvedTheme } = useTheme();
  const composerRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.runtimeMode ?? null,
  );
  const composerActiveProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.activeProvider ?? null,
  );
  const composerModelSelectionExplicit = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.modelSelectionExplicit === true,
  );
  const composerSelectedModelSelection = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return draft?.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
      : null;
  });
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const hasDraftPrompt = useComposerDraftStore(
    (store) => (store.getComposerDraft(composerDraftTarget)?.prompt ?? "").trim().length > 0,
  );
  const hasDraftAttachments = useComposerDraftStore((store) =>
    composerDraftHasNonPromptContent(store.getComposerDraft(composerDraftTarget)),
  );
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);
  const branchToolbarRef = useRef<BranchToolbarHandle>(null);
  const citeAssistantText = (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => {
    const inserted = composerRef.current?.citeAssistantText(citation, sourceAnchor) ?? false;
    if (!inserted) {
      toastManager.add({
        type: "warning",
        title: gt`The composer is not ready`,
        description: gt`Try citing the selection after the connection or pending input is resolved.`,
      });
    }
    return inserted;
  };
  const citeAssistantTextStable = useStableCallback(citeAssistantText);
  const replyToResponseStable = useStableCallback((response: ResponseContextRecord) => {
    const accepted = composerRef.current?.replyToResponse(response) ?? false;
    if (!accepted) {
      toastManager.add({
        type: "warning",
        title: gt`The composer is not ready`,
        description: gt`Try replying after the connection or pending input is resolved.`,
      });
    }
    return accepted;
  });
  const [isWorkspaceFileDragActive, setIsWorkspaceFileDragActive] = useState(false);
  const [optimisticBlobPreviews] = useState(createOptimisticBlobPreviews);
  const [heldOptimisticUserMessages, setHeldOptimisticUserMessages] = useState(() =>
    emptyOptimisticUserMessages(routeThreadKey),
  );
  // Acknowledged messages leave the timeline in the same render the server's copy enters it.
  const optimisticState = reconcileOptimisticUserMessages(
    heldOptimisticUserMessages,
    routeThreadKey,
    serverAcknowledgedUserMessageIds,
  );
  if (optimisticState !== heldOptimisticUserMessages) {
    // Idempotent, and a discarded render only delays revocation to the thread's end.
    optimisticBlobPreviews.handOff(optimisticState);
    setHeldOptimisticUserMessages(optimisticState);
  }
  const optimisticUserMessages = optimisticState.messages;
  const setOptimisticUserMessages = (action: SetStateAction<ChatMessage[]>) =>
    setHeldOptimisticUserMessages((state) =>
      applyOptimisticUserMessagesAction(state, routeThreadKey, action),
    );
  // Draft ids survive promotion and expire on navigation, keeping the pending resend scoped correctly.
  const [workLocallyResendDraftId, setWorkLocallyResendDraftId] = useState<DraftId | null>(null);
  const [feedbackSubmissionsByThreadKey, setFeedbackSubmissionsByThreadKey] = useState<
    Record<string, ReadonlyArray<CodexFeedbackSubmission>>
  >({});
  const feedbackSubmissions =
    feedbackSubmissionsByThreadKey[routeThreadKey] ?? EMPTY_FEEDBACK_SUBMISSIONS;
  const feedbackUploading = feedbackSubmissions.some(
    (submission) => submission.status === "uploading",
  );
  const [localDraftErrorsByDraftId, setLocalDraftErrorsByDraftId] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const [localServerErrorsByThreadKey, setLocalServerErrorsByThreadKey] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const isRevertingCheckpoint = useComposerDraftStore((store) =>
    store.rewindingThreadKeys.has(routeThreadKey),
  );

  const workspaceFileDragRouteKey = `${routeThreadKey}:${draftId ?? ""}`;
  const [workspaceFileDragRoute, setWorkspaceFileDragRoute] = useState(workspaceFileDragRouteKey);
  if (workspaceFileDragRoute !== workspaceFileDragRouteKey) {
    setWorkspaceFileDragRoute(workspaceFileDragRouteKey);
    setIsWorkspaceFileDragActive(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window dragend listener that clears the workspace file drag state
  useEffect(() => {
    if (!isWorkspaceFileDragActive) return;
    const clearWorkspaceFileDrag = () => setIsWorkspaceFileDragActive(false);
    view.addEventListener("dragend", clearWorkspaceFileDrag);
    return () => view.removeEventListener("dragend", clearWorkspaceFileDrag);
  }, [isWorkspaceFileDragActive, view]);
  const prefersPlanSidebarSheet = useRightPanelSheetLayout();
  const isMobileViewport = useMediaQuery("max-sm");
  // Focusing the composer without a tap raises the on-screen keyboard on touch devices.
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const [workspaceLayoutElement, setWorkspaceLayoutElement] = useState<HTMLDivElement | null>(null);
  const threadPanelPopoverAnchorRef = useRef<HTMLElement | null>(null);
  const [terminalUiLaunchContext, setTerminalUiLaunchContext] =
    useState<TerminalLaunchContext | null>(null);
  // Overrides chosen before a server thread's first turn; they belong to that thread only.
  const [pendingServerThreadEnvModeEntry, setPendingServerThreadEnvModeEntry] = useState<{
    readonly threadId: ThreadId;
    readonly mode: DraftThreadEnvMode;
  } | null>(null);
  const [pendingServerThreadBranchEntry, setPendingServerThreadBranchEntry] = useState<{
    readonly threadId: ThreadId;
    readonly branch: string | null;
  } | null>(null);
  const [
    pendingServerThreadStartFromOriginByThreadId,
    setPendingServerThreadStartFromOriginByThreadId,
  ] = useState<Record<string, boolean>>({});
  const legendListRef = useRef<LegendListRef | null>(null);
  const conversationArea = workspaceAreaProps("conversation", 1, gt`Conversation`);
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [composerTimelineInset, setComposerTimelineInset] = useState(0);
  const composerTimelineInsetRef = useRef(0);
  const [composerReservedHeight, setComposerReservedHeight] = useState(0);
  const composerReservedHeightRef = useRef(0);
  const composerExpandedHeightRef = useRef(0);
  const [scrollToEndClearance, setScrollToEndClearance] = useState(0);
  const fanoutSelectionsAtom = draftFanoutSelectionsAtom(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);
  const multipleModelSelections = useAtomValue(fanoutSelectionsAtom);
  const setMultipleModelSelections = (
    selections: SetStateAction<ReadonlyArray<ModelSelection> | null>,
  ) => {
    appAtomRegistry.update(fanoutSelectionsAtom, (current) =>
      typeof selections === "function" ? selections(current) : selections,
    );
  };
  const setMultipleModelSelectionsStable = useStableCallback(setMultipleModelSelections);
  const feedbackUploadsInFlightRef = useRef(new Set<string>());

  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef),
  );

  const fallbackDraftProjectRef = draftThread
    ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
    : null;
  const fallbackDraftProject = useProject(fallbackDraftProjectRef);
  const localDraftError = serverThread
    ? null
    : ((draftId ? localDraftErrorsByDraftId[draftId]?.message : null) ?? null);
  const localServerError = localServerErrorsByThreadKey[routeThreadKey]?.message ?? null;
  const promotedDraftError =
    serverThread && draftId ? localDraftErrorsByDraftId[draftId] : undefined;
  if (promotedDraftError !== undefined && draftId) {
    const remainingDraftErrors = { ...localDraftErrorsByDraftId };
    delete remainingDraftErrors[draftId];
    setLocalDraftErrorsByDraftId(remainingDraftErrors);
    const currentEntry = localServerErrorsByThreadKey[routeThreadKey];
    if (
      currentEntry === undefined ||
      (currentEntry.at <= promotedDraftError.at &&
        currentEntry.message !== promotedDraftError.message)
    ) {
      setLocalServerErrorsByThreadKey({
        ...localServerErrorsByThreadKey,
        [routeThreadKey]: promotedDraftError,
      });
    }
  }

  const draftDefaultModelSelection = draftThread
    ? resolveProjectSettings(
        settings,
        fallbackDraftProject?.id ?? null,
        fallbackDraftProject ?? undefined,
      ).settings.defaultModelSelection
    : null;
  const [restoredDraft, setRestoredDraft] = useState<{
    routeThreadKey: string;
    source: ModelSelection;
  } | null>(null);
  const keepDraftModel =
    !!draftThread &&
    restoredDraft?.routeThreadKey === routeThreadKey &&
    composerSelectedModelSelection?.instanceId === restoredDraft.source.instanceId &&
    composerSelectedModelSelection.model === restoredDraft.source.model;
  if (restoredDraft && !keepDraftModel) setRestoredDraft(null);
  const draftProviders = draftThread
    ? (providersByEnvironment.get(draftThread.environmentId) ?? EMPTY_PROVIDERS)
    : EMPTY_PROVIDERS;
  const draftResolvedDefaultSelection = draftThread
    ? (draftDefaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(draftProviders, settings, draftThread.projectId))
    : null;
  const draftRouting = draftThread
    ? {
        defaultSelection: draftResolvedDefaultSelection,
        providers: draftProviders,
        settings,
        projectId: draftThread.projectId,
        selected: composerSelectedModelSelection,
        explicit: composerModelSelectionExplicit,
        restored: keepDraftModel,
      }
    : null;
  const draftModelNowMs = useNowAfterDeadlines(draftModelDeadlines(draftRouting));
  const draftModelResolution = draftRouting
    ? resolveDraftModel(draftRouting, draftModelNowMs)
    : null;
  const draftFallback = draftModelResolution?.fallback ? draftModelResolution : null;
  const localDraftThread = draftThread
    ? buildLocalDraftThread(
        threadId,
        draftThread,
        draftModelResolution?.selection ??
          draftDefaultModelSelection ??
          NO_PROVIDER_MODEL_SELECTION,
        messages,
      )
    : undefined;
  const isServerThread = serverThread !== null;
  const serverThreadProviders = serverThread
    ? (providersByEnvironment.get(serverThread.environmentId) ?? [])
    : [];
  const serverThreadModelSelection = serverThread
    ? resolveUnstartedThreadModelSelection(serverThread, serverThreadProviders, () =>
        resolveProjectDefaultProviderModelSelection(
          serverThreadProviders.filter((provider) => provider.installed),
          settings,
          serverThread.projectId,
        ),
      )
    : null;
  const activeThread =
    serverThread && serverThreadModelSelection
      ? serverThreadModelSelection === serverThread.modelSelection
        ? serverThread
        : { ...serverThread, modelSelection: serverThreadModelSelection }
      : localDraftThread;
  const serverLatestRun =
    serverProjection === null ? null : deriveLatestThreadRun(serverProjection);
  const activityProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const serverActivityRun =
    serverProjection === null
      ? null
      : deriveThreadActivityRun(
          serverProjection,
          serverThread === null ? undefined : activityProviders,
        );
  const serverRuntime =
    serverProjection === null ? null : deriveThreadStructureRuntime(serverProjection);
  const runlessWorkStartedAt =
    serverProjection === null ? null : deriveRunlessWorkStartedAt(serverProjection);
  const providerSubagentStatus =
    serverProjection === null ? null : deriveProviderSubagentStatus(serverProjection);
  const sideThreadKind = serverThread === null ? null : sideThreadKindOf(serverThread.source);
  const isProviderSubagent =
    sideThreadKind !== null && sideThreadComposer(sideThreadKind) === "read-only";
  const supportsProviderSwitchingViaHandoff = threadSupportsProviderHandoff(serverProjection);
  const activeLatestRun = isServerThread ? serverLatestRun : (activeThread?.latestRun ?? null);
  const activeActivityRun = isServerThread ? serverActivityRun : (activeThread?.latestRun ?? null);
  const activeRuntime = isServerThread ? serverRuntime : (activeThread?.runtime ?? null);
  const hasHeldQueuedRuns =
    isServerThread &&
    serverProjection?.runs.some((run) => run.status === "queued" && run.queueHeld === true) ===
      true;
  const resumableRunId =
    !isServerThread || serverProjection === null
      ? null
      : deriveResumableRunId(serverProjection, serverRuntime);
  const canResume =
    serverProjection !== null &&
    canResumeThread(serverProjection, resumableRunId, hasHeldQueuedRuns);
  const parentSubagentThreadId =
    activeThread?.lineage.relationshipToParent === "subagent"
      ? activeThread.lineage.parentThreadId
      : null;
  const parentSubagentEnvironmentId = activeThread?.environmentId ?? null;
  const parentSubagentThreadRef = (() => {
    if (parentSubagentEnvironmentId === null || parentSubagentThreadId === null) {
      return null;
    }
    return scopeThreadRef(parentSubagentEnvironmentId, parentSubagentThreadId);
  })();
  const parentSubagentTitle = useQuietThreadShellSelector(
    parentSubagentThreadRef,
    selectShellTitle,
  );
  // Workflow threads open with a script; their replacement plan lives on the parent's coordinator row.
  const workflowOpeningParentId =
    serverProjection === null
      ? null
      : workflowOpeningParentThreadId({
          thread: serverProjection.thread,
          messages: serverProjection.messages,
        });
  const workflowOpeningParentProjection = useQuietThreadProjection(
    workflowOpeningParentId === null || parentSubagentEnvironmentId === null
      ? null
      : scopeThreadRef(parentSubagentEnvironmentId, workflowOpeningParentId),
  );
  const workflowOpening =
    serverProjection === null || workflowOpeningParentId === null
      ? null
      : resolveWorkflowOpening(
          {
            thread: serverProjection.thread,
            messages: serverProjection.messages,
            parentSubagents: workflowOpeningParentProjection?.projection.subagents ?? null,
          },
          messages,
        );
  // A linked environment's agent may have delegated this thread from there.
  const delegatedFrom = activeThread?.delegatedFrom ?? null;
  const delegatedFromEnvironment = useEnvironment(delegatedFrom?.environmentId ?? null);
  const delegatedFromRef =
    delegatedFrom === null
      ? null
      : scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const delegatedFromTitle = useQuietThreadShellSelector(delegatedFromRef, selectShellTitle);
  const sideChatParentRef =
    activeThread?.lineage.sideChat === true && activeThread.lineage.parentThreadId !== null
      ? scopeThreadRef(activeThread.environmentId, activeThread.lineage.parentThreadId)
      : null;
  const sideChatParentTitle = useQuietThreadShellSelector(sideChatParentRef, selectShellTitle);
  const directParentRef = sideChatParentRef ?? parentSubagentThreadRef ?? delegatedFromRef;
  const directParentThread = useQuietThreadShellSelector(directParentRef, (shell) => shell);
  const directParentEnvironment = useEnvironment(directParentRef?.environmentId ?? null);
  const directParentProject = useProject(
    directParentThread
      ? scopeProjectRef(directParentThread.environmentId, directParentThread.projectId)
      : null,
  );
  const directParentGuaguaName = useGuaguaDisplayNameIf(
    isGuaguaManagerThread({
      project: directParentProject,
      thread: directParentThread,
      managerIdentity: directParentEnvironment?.serverConfig?.guaguaManagerIdentity ?? null,
    }),
  );
  const parentThreadLink = (() => {
    if (sideChatParentRef !== null) {
      const title = directParentGuaguaName ?? sideChatParentTitle ?? gt`Parent thread`;
      // Embedded, the parent is the view around it.
      if (embedded) return { title, sideChat: true };
      return {
        title,
        sideChat: true,
        open: (): void => {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(sideChatParentRef),
          });
        },
      };
    }
    if (parentSubagentThreadRef !== null) {
      const title = directParentGuaguaName ?? parentSubagentTitle ?? gt`Parent thread`;
      // Embedded in its parent's panel, the parent is the view around it.
      if (
        parentPanel !== undefined &&
        scopedThreadKey(parentPanel.hostRef) === scopedThreadKey(parentSubagentThreadRef)
      ) {
        return { title };
      }
      return {
        title,
        open: (): void => {
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(
              resolveThreadOpenRoute(
                parentSubagentThreadRef,
                readThreadShell(parentSubagentThreadRef),
                view !== window,
              ),
            ),
          });
        },
      };
    }
    // An agent step of a workflow run leads back to the run, which is where its work is read.
    const workflowRun = activeThread?.workflowRun ?? null;
    if (workflowRun !== null) {
      return {
        title: `${workflowRun.workflow} · ${workflowRun.step}`,
        relation: { label: gt`Step of the workflow run`, actionLabel: gt`Open run` },
        open: (): void => {
          void navigate({
            to: "/workflows",
            search: { env: workflowRun.environmentId, run: workflowRun.runId },
          });
        },
      };
    }
    if (delegatedFrom === null || delegatedFromRef === null) return null;
    const parentRef = delegatedFromRef;
    return {
      title: directParentGuaguaName ?? delegatedFromTitle ?? delegatedFrom.title,
      environmentLabel: delegatedFromEnvironment?.label ?? activeThread?.linkOrigin?.label ?? "",
      // Only an environment this client is connected to can open the parent.
      ...(delegatedFromEnvironment === null
        ? {}
        : {
            open: (): void => {
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(parentRef),
              });
            },
          }),
    };
  })();
  // The header's breadcrumb opens a parent in this environment only.
  const headerParentThreadLink =
    parentSubagentThreadRef === null
      ? null
      : {
          threadId: parentSubagentThreadRef.threadId,
          title: directParentGuaguaName ?? parentSubagentTitle ?? gt`Parent thread`,
        };
  const { threadError, sessionDismissal: threadErrorSessionDismissal } = resolveThreadErrorBanner({
    isServerThread,
    localServerError,
    localDraftError,
    runtimeError: serverRuntime?.lastError ?? null,
    runtimeErrorSource: serverRuntime?.lastErrorSource ?? null,
  });
  const threadErrorBannerKey =
    threadErrorSessionDismissal === null
      ? null
      : getThreadErrorBannerKey(
          routeThreadKey,
          threadErrorSessionDismissal.error,
          threadErrorSessionDismissal.source,
        );
  const visibleThreadError = shouldShowThreadErrorBanner(
    routeThreadKey,
    threadError,
    isThreadErrorBannerDismissedForSession(threadErrorBannerKey),
  )
    ? threadError
    : null;
  const [, setThreadErrorBannerDismissTick] = useState(0);
  const threadErrorIsServerRuntimeError =
    localServerError === null && visibleThreadError === serverRuntime?.lastError;
  const defaultRuntimeMode = resolveProjectSettings(settings, activeThread?.projectId ?? null)
    .settings.defaultRuntimeMode;
  const runtimeMode =
    composerRuntimeMode ??
    (isServerThread ? activeThread?.runtimeMode : undefined) ??
    defaultRuntimeMode;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const canCheckoutPullRequestIntoThread = canWriteSourceControl && isLocalDraftThread;
  const activeThreadId = activeThread?.id ?? null;
  // Turn items can lag projection hydration; keep the environment locked through that gap.
  const activeMessageCount = isServerThread
    ? Math.max(committedServerMessageIds.size, serverProjection?.messages.length ?? 0)
    : 0;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessionsRaw = useKnownTerminalSessions({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessions = (() => {
    if (activeThreadId === null || activeThreadKnownSessionsRaw === null) {
      return [];
    }
    return activeThreadKnownSessionsRaw.filter(
      (session) => session.target.threadId === activeThreadId,
    );
  })();
  const activeServerOrderedTerminalIds = activeThreadKnownSessions.map(
    (session) => session.target.terminalId,
  );
  const activeTerminalLabelsById = (() => {
    const labels = new Map<string, string>();
    for (const session of activeThreadKnownSessions) {
      labels.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary, messages),
      );
    }
    return labels;
  })();
  const activeThreadRef = useActiveThreadRef(activeThread);
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const activeEnvironmentServerBrowser = useEnvironmentSupportsServerBrowser(
    activeThreadRef?.environmentId ?? null,
  );
  const browserAvailable = isPreviewSupportedInRuntime() || activeEnvironmentServerBrowser;
  const activeThreadShell = serverThread;
  const limitRecoveryRun =
    serverRuntime?.status === "failed" && serverRuntime.lastErrorClass === "usage_limit"
      ? (activeThreadShell?.latestRun ?? null)
      : null;
  // The recovery banner offers Wake now for a snooze it set.
  const limitRecoveryHoldsSnooze = limitRecoveryOwnsSnooze({
    runId: limitRecoveryRun?.runId,
    resetAt: serverRuntime?.usageLimitResetAt,
    recovery: activeThreadShell?.limitRecovery,
    snoozedUntil: activeThreadShell?.snoozedUntil,
  });
  const usageLimitRunId =
    serverRuntime?.status === "failed" && serverRuntime.lastErrorClass === "usage_limit"
      ? (serverLatestRun?.runId ?? null)
      : null;
  const timelineThreadError =
    limitRecoveryRun !== null && visibleThreadError === serverRuntime?.lastError
      ? null
      : visibleThreadError;

  const [timelineAnchor, setTimelineAnchor] = useState<{
    readonly threadKey: string | null;
    readonly messageId: MessageId | null;
  }>({ threadKey: activeThreadKey, messageId: null });
  if (timelineAnchor.threadKey !== activeThreadKey) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const timelineAnchorMessageId = timelineAnchor.messageId;
  // LegendList never recomputes anchored end-space geometry, leaving phantom scroll range after content fits.
  const anchorRunSettled = (() => {
    if (timelineAnchorMessageId === null) return false;
    const anchorRun = serverProjection?.runs.find(
      (run) => run.userMessageId === timelineAnchorMessageId,
    );
    if (anchorRun === undefined) return false;
    return (
      anchorRun.status !== "preparing" &&
      anchorRun.status !== "queued" &&
      anchorRun.status !== "starting" &&
      anchorRun.status !== "running" &&
      anchorRun.status !== "waiting"
    );
  })();
  if (anchorRunSettled) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const activeThreadEnvironmentId = activeThread?.environmentId;
  const activeThreadProjectId = activeThread?.projectId;
  const activeProjectRef =
    activeThreadEnvironmentId !== undefined && activeThreadProjectId !== undefined
      ? scopeProjectRef(activeThreadEnvironmentId, activeThreadProjectId)
      : null;
  const activeProject = useProject(activeProjectRef);
  const activeEnvironment =
    activeThread == null ? null : (environmentById.get(activeThread.environmentId) ?? null);
  const serverConfig = activeThread
    ? (activeEnvironment?.serverConfig ?? null)
    : (primaryEnvironment?.serverConfig ?? null);
  const isSubagentConversation = activeThreadShell?.lineage.relationshipToParent === "subagent";
  const hideBackgroundRelayTurns = isBackgroundRelayEnabledForThread({
    embedded,
    isServerThread,
    isSubagentConversation,
    project: activeProject,
    thread:
      activeThreadShell ??
      (activeThread
        ? {
            id: activeThread.id,
            projectId: activeThread.projectId,
            title: activeThread.title,
            pinnedAt: null,
            lineage: activeThread.lineage,
            delegatedFrom: activeThread.delegatedFrom,
          }
        : null),
    managerIdentity: serverConfig?.guaguaManagerIdentity ?? null,
  });
  const managerMode =
    hideBackgroundRelayTurns && serverConfig?.guaguaManagerIdentity?.silentReceipts === true;
  const storedRightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, activeThreadRef),
  );
  const rightPanelState = availablePanelSurfaces(storedRightPanelState, poppedOut, managerMode);
  const shouldUsePlanSidebarSheet = prefersPlanSidebarSheet && rightPanelState.maximized !== true;
  const activeRightPanelSurface = rightPanelState.isOpen
    ? (rightPanelState.surfaces.find((surface) => surface.id === rightPanelState.activeSurfaceId) ??
      null)
    : null;
  const diffOpen = activeRightPanelSurface?.kind === "diff";
  const activePreviewMiniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, activeThreadRef),
  );
  const panelTerminalIds = new Set(
    rightPanelState.surfaces.flatMap((surface) =>
      surface.kind === "terminal" ? surface.terminalIds : [],
    ),
  );
  const canReuseTerminal = activeThreadKnownSessionsRaw !== null;
  const previewPanelOpen = activeRightPanelSurface?.kind === "preview" && browserAvailable;
  const rightPanelOpen = rightPanelState.isOpen;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  // `usePanelPresence` keeps the last open value and compares it by identity, so it takes the
  // store's own object. An object built in this render is new each time, and renders forever.
  const rightPanelPresence = usePanelPresence(
    rightPanelOpen && activeThreadRef !== null,
    storedRightPanelState,
    panelAnimationsActive,
    activeThreadKey,
    panelAnimationDurationMs,
  );
  const rightPanelPresent = rightPanelPresence.present;
  const rightPanelControlsInPanel =
    shouldUsePlanSidebarSheet && rightPanelPresent && rightPanelOpen;
  const rightPanelControlsAtRoot = rightPanelPresent && !shouldUsePlanSidebarSheet;
  // What the panel draws, which outlives `rightPanelState` while the panel animates closed.
  // First strip conversation surfaces unavailable in popout windows, then hide device surfaces globally.
  const renderedRightPanelState =
    rightPanelPresence.value !== null
      ? availablePanelSurfaces(rightPanelPresence.value, poppedOut, managerMode)
      : rightPanelPresence.value;
  const renderedRightPanelSurfaces = (renderedRightPanelState?.surfaces ?? []).filter(
    (surface) => surface.kind !== "device",
  );
  const renderedRightPanelSurface =
    renderedRightPanelSurfaces.find(
      (surface) => surface.id === renderedRightPanelState?.activeSurfaceId,
    ) ??
    renderedRightPanelSurfaces[0] ??
    null;
  const previewMiniPlayerVisible = shouldRenderPreviewMiniPlayer(
    activePreviewMiniPlayer?.source ?? null,
    renderedRightPanelSurface,
  );
  const canMaximizeRightPanel = rightPanelOpen;
  // An embedded side chat has no panel; a stale maximized flag would hide its own column.
  const rightPanelMaximized =
    !embedded && canMaximizeRightPanel && rightPanelState.maximized === true;
  const inlineRightPanelOwnsTitleBar = rightPanelOpen && !shouldUsePlanSidebarSheet;
  const [threadPanelPopoverHandle] = useState(PopoverCreateHandle);
  const [chatCanvasStore] = useState(createChatCanvasStore);

  const canMoveWorkspace = useAtomValue(canMoveThreadWorkspaceAtom(environmentId));
  const workspacePath = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
  const missingPath = missingWorkspacePath(serverRuntime?.lastError);
  const workspaceError =
    missingPath !== undefined || serverRuntime?.lastErrorCode === WORKSPACE_MISSING_ERROR_CODE;
  const workspaceRecovery = useEnvironmentQuery(
    isServerThread && workspacePath !== undefined && missingPath === workspacePath
      ? filesystemEnvironment.workspaceRecovery({
          environmentId,
          input: {
            path: workspacePath,
            failureKey: serverRuntime?.lastErrorSource ?? activeLatestRun?.runId ?? routeThreadKey,
          },
        })
      : null,
  );
  const missingWorkspace =
    isServerThread &&
    workspacePath !== undefined &&
    missingPath === workspacePath &&
    // A failed check, such as on a connection without filesystem read, must not block sending.
    workspaceRecovery.error === null &&
    workspaceRecovery.data?.entries[0]?.kind !== "directory"
      ? {
          path: workspacePath,
          changeProject: !activeThread?.worktreePath && activeProject?.isScratch !== true,
          canMove:
            canMoveWorkspace &&
            canOperateThread &&
            activeThreadShell?.archivedAt === null &&
            activeThreadShell.lineage.relationshipToParent !== "subagent" &&
            threadCanStartHandoff(activeThreadShell.handoff),
        }
      : null;
  const activeProjectSettings = resolveProjectSettings(
    settings,
    activeProject?.id ?? null,
    activeProject ?? undefined,
  );
  const activeProjectScripts = activeProject ? resolveProjectScripts(settings, activeProject) : [];
  const { projectCloneBannerItem, projectCloneSendBlockReason } =
    useProjectCloneBanner(activeProjectRef);
  const activeProjectDefaultModelSelection =
    !isServerThread && draftFallback
      ? draftFallback.selection
      : activeProjectSettings.settings.defaultModelSelection;
  const handleNewThreadInActiveProject = () => {
    startNewThreadForProject(activeProjectRef, handleNewThread);
  };
  const handleNewThreadInActiveProjectStable = useStableCallback(handleNewThreadInActiveProject);
  const projectGroupingSettings = selectProjectGroupingSettings(settings);
  const activeDraftLogicalProjectKey =
    !isServerThread && activeProject
      ? deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings)
      : undefined;
  const handleOpenDraftProjectSettings = () => {
    if (!activeDraftLogicalProjectKey) return;
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: activeDraftLogicalProjectKey },
    });
  };
  const handleOpenDraftProjectSettingsStable = useStableCallback(handleOpenDraftProjectSettings);
  const activeEnvironmentBootstrapComplete = useEnvironmentShellHasSnapshot(
    activeThread?.environmentId ?? null,
  );
  const activeProjectKey = activeProject
    ? `${activeProject.environmentId}:${activeProject.workspaceRoot}`
    : null;
  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFileSurfaceIds = activeProjectKey
    ? (pendingFileSurfaceIdsByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS)
    : EMPTY_PENDING_FILE_SURFACE_IDS;
  const handleFilePendingChange = (relativePath: string, pending: boolean) => {
    if (!activeProjectKey) return;
    setPendingFileSurfaceIdsByProject((currentByProject) => {
      const current = currentByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS;
      const surfaceId = `file:${relativePath}`;
      if (current.has(surfaceId) === pending) return currentByProject;
      const next = new Set(current);
      if (pending) next.add(surfaceId);
      else next.delete(surfaceId);
      const nextByProject = new Map(currentByProject);
      if (next.size === 0) nextByProject.delete(activeProjectKey);
      else nextByProject.set(activeProjectKey, next);
      return nextByProject;
    });
  };
  const handleFilePendingChangeStable = useStableCallback(handleFilePendingChange);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops file surfaces from the right panel store once bootstrap shows the thread has no workspace
  useEffect(() => {
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore.getState().reconcileFileSurfaces(activeThreadRef, activeProject !== null);
  }, [activeEnvironmentBootstrapComplete, activeProject, activeThreadRef]);

  const activeEnvironmentUnavailable =
    activeEnvironment !== null && activeEnvironment.connection.phase !== "connected";
  const activeEnvironmentUnavailableLabel = activeEnvironment?.label ?? null;
  const activeEnvironmentUnavailableState = (() => {
    if (!activeEnvironmentUnavailable || !activeEnvironmentUnavailableLabel || !activeEnvironment) {
      return null;
    }

    return {
      environmentId: activeEnvironment.environmentId,
      label: activeEnvironmentUnavailableLabel,
      connection: activeEnvironment.connection,
    };
  })() as EnvironmentUnavailableState | null;
  const activeProjectIsScratch =
    activeProject !== null &&
    isScratchProject(
      activeProject,
      environmentById.get(activeProject.environmentId)?.serverConfig?.scratchWorkspaceRoot ?? null,
    );
  const logicalProjectEnvironments = useLogicalProjectEnvironments(
    activeProject,
    activeProjectIsScratch && draftId !== null,
  );
  const hasMultipleEnvironments = logicalProjectEnvironments.length > 1;
  const canAutoBalanceEnvironments = hasMultipleEnvironments && !activeProjectIsScratch;
  const activeEnvironmentOption =
    logicalProjectEnvironments.find(
      (environment) => environment.environmentId === activeThread?.environmentId,
    ) ?? null;
  const showComposerEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments,
  });

  const pullRequestLinking = usePullRequestLinking(environmentId);
  // Best effort: the thread already exists, so a failed link is only logged.
  const linkCheckoutPullRequest = useStableCallback((threadRef: ScopedThreadRef, url: string) => {
    pullRequestLinking.changeLink(threadRef, url, true).catch((error: unknown) => {
      console.warn("Failed to link the checked-out pull request to its thread.", error);
    });
  });
  const { handlePreparedPullRequestThreadStable, openPullRequestDialogStable } =
    usePullRequestDraftThread({
      routeKind,
      draftId,
      settings,
      projectGroupingSettings,
      activeProject,
      activeThreadKey,
      isServerThread,
      canCheckoutPullRequestIntoThread,
    });
  const providerEnvironmentId = (activeThread ? activeEnvironment : primaryEnvironment)
    ?.environmentId;
  const gitCwd = activeProject
    ? projectScriptCwd({
        project: { cwd: activeProject.workspaceRoot },
        worktreePath: activeThread?.worktreePath ?? null,
      })
    : null;
  const providerStatuses = resolveProvidersForCwd(
    (providerEnvironmentId === undefined
      ? undefined
      : providersByEnvironment.get(providerEnvironmentId)) ?? EMPTY_PROVIDERS,
    gitCwd,
  );
  const composerModelSelectionApplies = draftModelSelectionApplies(
    { modelSelectionExplicit: composerModelSelectionExplicit },
    threadHasStarted(activeThread),
  );
  const selectedProviderByThreadId = composerModelSelectionApplies ? composerActiveProvider : null;
  // A handoff can start in the detail projection before the shell catches up.
  const composerThreadModelSelection =
    serverProjection &&
    serverProjection.thread.modelSelection.instanceId !== activeThread?.modelSelection.instanceId &&
    serverLatestRun?.requestedAt &&
    serverLatestRun.requestedAt > (activeThread?.latestRun?.requestedAt ?? "")
      ? serverProjection.thread.modelSelection
      : activeThread?.modelSelection;
  const threadProvider =
    composerThreadModelSelection?.instanceId ??
    activeProjectDefaultModelSelection?.instanceId ??
    null;
  const lockedProvider = deriveLockedProvider({
    thread: activeThread,
    selectedProvider: selectedProviderByThreadId,
    threadProvider,
    providers: providerStatuses,
  });
  const modelPickerLockedProvider = supportsProviderSwitchingViaHandoff ? null : lockedProvider;
  const pullRequestsCapabilityKnown = serverConfig !== null;
  const supportsPullRequests = serverConfig !== null;
  const attachmentEnvironmentConfig = environmentById.get(environmentId)?.serverConfig ?? null;
  const attachmentUploadsCapabilityKnown = attachmentEnvironmentConfig !== null;
  const supportsQuestionAttachments = attachmentEnvironmentConfig !== null;
  const supportsAttachmentUploads = attachmentEnvironmentConfig !== null;
  const maxFileAttachmentBytes = environmentFileAttachmentBytes(
    attachmentEnvironmentConfig,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const hasSecuredKeys = useComposerDraftStore(
    (store) =>
      draftId !== null &&
      pastedSecretReferenceFiles(store.getComposerDraft(draftId)?.prompt ?? "").length > 0,
  );
  const workspaceLocked =
    Boolean(activeThread) &&
    isThreadEnvironmentLocked({
      messageCount: activeMessageCount,
      hasRuntime: activeRuntime !== null,
      activeProviderThreadId: serverThread?.activeProviderThreadId ?? null,
    });
  const machineLocked = workspaceLocked || hasSecuredKeys;
  // onEnvironmentChange only retargets an unsent draft. machineLocked alone does not
  // rule out a started thread: one whose machine is offline never loads its
  // messages, so it would otherwise be offered a machine picker that does nothing.
  const canChangeEnvironment =
    hasMultipleEnvironments && !machineLocked && draftId !== null && !draftThread?.promotedTo;

  const loadBalancingSettings = useClientSettings((settings) => ({
    loadBalancingEnabled: settings.loadBalancingEnabled,
    loadBalancingWeights: settings.loadBalancingWeights,
  }));
  const canAutoBalanceDraft = Boolean(
    draftId &&
    !machineLocked &&
    canAutoBalanceEnvironments &&
    loadBalancingSettings.loadBalancingEnabled,
  );
  const composerHasAttachments = useComposerDraftStore((store) => {
    if (!canAutoBalanceDraft) return false;
    const draft = store.getComposerDraft(composerDraftTarget);
    return (draft?.images.length ?? 0) > 0 || (draft?.files.length ?? 0) > 0;
  });
  const automaticEnvironment = Boolean(
    clientSettingsHydrated &&
    canAutoBalanceDraft &&
    draftThread?.environmentSelection !== "manual" &&
    (!composerHasAttachments || Boolean(draftThread?.loadBalancedEnvironmentId)) &&
    (!draftThread?.branch || draftThread.environmentSelection === "auto") &&
    !draftThread?.worktreePath,
  );
  const referencedThreadContexts = useComposerDraftStore(
    useShallow((store) => {
      if (!automaticEnvironment) return EMPTY_THREAD_CONTEXTS;
      const draft = store.getComposerDraft(composerDraftTarget);
      if (!draft?.threadContexts.length) return EMPTY_THREAD_CONTEXTS;
      // Linked prompts can replace text without pruning stored context records.
      const referenced = new Set(collectInlineContextIds(draft.prompt));
      return draft.threadContexts.filter((record) => referenced.has(record.contextId));
    }),
  );
  const autoUpdateEnvironments = automaticEnvironment
    ? logicalProjectEnvironments.flatMap(({ environmentId }) => {
        const environment = environmentById.get(environmentId);
        return environment ? [environment] : [];
      })
    : EMPTY_AUTO_UPDATE_ENVIRONMENTS;
  const systemComposerBannerItems = useSystemComposerBanners({
    activeEnvironment,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableState,
    activeThreadEnvironmentId: activeThread?.environmentId ?? null,
    serverConfig,
    hasMultipleRegisteredEnvironments: environments.length > 1,
    automaticEnvironment,
    autoUpdateEnvironments,
  });
  const providerInstanceEntries = providerInstanceEntriesFor(
    providerStatuses,
    settings,
    activeProject?.id ?? null,
  );
  const activeThreadModelInstanceId = activeThread?.modelSelection.instanceId;
  const { selectedProviderEntry, requestedDriverKind } = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: [
      selectedProviderByThreadId,
      activeRuntime?.providerInstanceId,
      activeThreadModelInstanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId: activeRuntime?.providerInstanceId ?? activeThreadModelInstanceId,
  });
  const selectedProvider = selectedProviderEntry?.driverKind ?? requestedDriverKind;
  const activeProviderInstanceId = selectedProviderEntry?.instanceId ?? null;
  const activeProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const activeUsageModel =
    [
      composerModelSelectionApplies ? composerSelectedModelSelection : null,
      activeThread?.modelSelection,
    ].find((selection) => selection?.instanceId === activeProviderInstanceId)?.model ?? null;
  const conversationProviderStatus =
    providerStatuses.find((status) => status.instanceId === activeRuntime?.providerInstanceId) ??
    activeProviderStatus;
  const supportsConversationRollback =
    canOperateThread &&
    conversationProviderStatus !== null &&
    conversationProviderStatus.supportsConversationRollback !== false;
  const phase = derivePhase(activeRuntime);
  const serverThreadId = serverThread?.id;
  const serverThreadEnvironmentId = serverThread?.environmentId;
  const setThreadError = makeThreadErrorSetter({
    routeThreadRef,
    routeThreadKey,
    draftId,
    serverThreadRef:
      serverThreadId !== undefined && serverThreadEnvironmentId !== undefined
        ? { threadId: serverThreadId, environmentId: serverThreadEnvironmentId }
        : null,
    setLocalServerErrorsByThreadKey,
    setLocalDraftErrorsByDraftId,
  });
  const {
    pendingApprovals,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    activePendingIsResponding,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput: onDismissUserInputStable,
    onSelectActivePendingUserInputOption: onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onPreviousActivePendingUserInputQuestion: onPreviousActivePendingUserInputQuestionStable,
  } = usePendingThreadRequests({
    environmentId,
    activeThreadId,
    serverProjection,
    supportsQuestionAttachments,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError,
  });
  const [heldApprovalRequestIds, setHeldApprovalRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const onHeldRequestIdsChange = useStableCallback((requestIds: ReadonlySet<string>) => {
    setHeldApprovalRequestIds((current) => (shallow(current, requestIds) ? current : requestIds));
  });
  // Answering an approval or question on any client resumes quota spending, so include it in the key.
  const usageLimitsKey =
    activeProviderInstanceId === null || (isServerThread && activeThread === undefined)
      ? null
      : [
          routeThreadKey,
          activeProviderInstanceId,
          activeThread?.latestRun?.runId ?? "",
          activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? "",
        ].join(":");
  const {
    banner: usageLimitsBanner,
    offered: providerOffersUsageLimits,
    open: openUsageLimits,
    clearFor: clearUsageLimitsFor,
  } = useUsageLimitsPanel({
    environmentId,
    providerEnvironmentId,
    threadKey: routeThreadKey,
    panelKey: usageLimitsKey,
    providerInstanceId: activeProviderInstanceId,
    model: activeUsageModel,
    providerDriver: activeProviderStatus?.driver ?? null,
    providers: providerStatuses,
    sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
  });
  // Updating a queued message saves `/usage-limits` as its text.
  const usageLimitsOffered = providerOffersUsageLimits && !queuedRunEdit.isEditing;
  const {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt,
    isPreparingWorktree: isLocallyPreparingWorktree,
    isSendBusy,
    localDispatchProviderInstanceId,
    backgroundSubmissionPending,
  } = useLocalDispatchState({
    environmentId,
    threadKey: routeThreadKey,
    activeThread,
    activeLatestRun,
    latestUserMessageId:
      serverProjection?.messages.findLast((message) => message.role === "user")?.id ?? null,
    phase,
    activePendingApproval: activePendingApproval?.requestId ?? null,
    activePendingUserInput: activePendingUserInput?.requestId ?? null,
    threadError,
  });
  const optimisticCompactionMessage = optimisticUserMessages.at(-1);
  const latestServerUserItem = serverVisibleTurnItems.findLast(
    (row) => row.item.type === "user_message",
  )?.item;
  const compactRequestIsActive =
    (isSendBusy &&
      optimisticCompactionMessage !== undefined &&
      isCompactCommandMessage(optimisticCompactionMessage)) ||
    (latestServerUserItem?.type === "user_message" &&
      latestServerUserItem.text.trim().toLowerCase() === "/compact" &&
      latestServerUserItem.attachments.length === 0 &&
      latestServerUserItem.runId === activeActivityRun?.runId &&
      !isLatestRunSettled(activeActivityRun, activeRuntime));
  const compactionSettled = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId === activeActivityRun?.runId &&
      (item.status === "completed" ||
        item.status === "failed" ||
        item.status === "interrupted" ||
        item.status === "cancelled"),
  );
  const compactionRunning = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId !== null &&
      item.runId === activeRuntime?.activeRunId &&
      item.status === "running",
  );
  const compactCommandIsActive = compactRequestIsActive && !compactionSettled;
  const isCompacting =
    (isSendBusy || phase === "connecting" || phase === "running") &&
    (compactionRunning || compactCommandIsActive);
  const canSteer = threadCanSteer(serverProjection, {
    compactCommandIsActive,
    compactionRunning,
    activeRunId: activeRuntime?.activeRunId,
  });
  // Only the company manager defaults to an in-place steer. Ordinary steers can restart a turn.
  const managerActive = managerMode
    ? serverProjection?.runs.find((run) => run.id === activeRuntime?.activeRunId)
    : undefined;
  const managerTurn =
    managerActive && serverProjection
      ? latestProviderTurnForAttempt(serverProjection.providerTurns, managerActive.activeAttemptId)
      : undefined;
  const managerRun =
    managerActive &&
    managerActive.status !== "waiting" &&
    !(activeActivityRun?.runId === managerActive.id && activeActivityRun.turnEnded) &&
    (!managerTurn || managerTurn.status === "running" || managerTurn.status === "pending")
      ? managerActive
      : managerMode
        ? serverProjection?.runs.find(
            (run) =>
              run.status === "queued" &&
              run.steerInPlace &&
              !run.steerWhenReadyRunId &&
              !run.queueHeld,
          )
        : undefined;
  const managerProvider = managerMode
    ? serverProjection?.providerThreads.find(
        (thread) =>
          thread.id ===
          (managerRun?.providerThreadId ?? serverProjection.thread.activeProviderThreadId),
      )
    : undefined;
  const managerTurns = managerProvider
    ? serverProjection?.providerSessions.find(
        (session) => session.id === managerProvider.providerSessionId,
      )?.capabilities.turns
    : undefined;
  // Bind before an upload can outlive the intended run. The first local bubble may not have
  // a server run id yet, but its message id is stable across reconnects and queue promotion.
  const managerPrompt = managerMode
    ? (managerRun?.userMessageId ??
      optimisticUserMessages.find((message) => message.inputIntent !== "queued_turn")?.id ??
      null)
    : null;
  // An idle model picker can already reflect a draft change during the old turn's capture.
  const managerSelection =
    managerRun?.modelSelection ??
    (managerMode && serverProjection
      ? latestExecutedRun(serverProjection.runs)?.modelSelection
      : undefined) ??
    activeThread?.modelSelection;
  const managerSteering = !managerMode
    ? null
    : activeEnvironmentUnavailable ||
        !canSteer ||
        !managerSelection ||
        managerRun?.internalDelivery ||
        (managerRun?.status === "running" && !managerTurns) ||
        (managerTurns !== undefined &&
          (!managerTurns.supportsActiveSteering || managerTurns.activeSteeringInterruptsTools))
      ? "queue"
      : {
          modelSelection: managerSelection,
          acceptsAttachments: managerTurns?.activeSteeringAcceptsAttachments !== false,
          pending:
            managerPrompt !== null &&
            (managerRun?.status !== "running" || managerTurn?.status !== "running"),
        };
  const managerQueueActions = useManagerQueueDelivery({
    enabled: hideBackgroundRelayTurns && canOperateThread && !activeEnvironmentUnavailable,
    environmentId,
    threadId,
    projection: serverProjection,
    canSteer,
  });
  const isWorking = deriveTimelineWorking({
    phase,
    isSendBusy,
    isCompacting,
    runlessWorkStartedAt,
  });
  const activeContextWindow = deriveLatestContextWindowSnapshot(
    serverVisibleTurnItems ?? [],
    activeThreadLiveTokenUsage,
    activeProviderThread,
  );
  const pendingBackgroundTasks = deriveThreadPendingBackgroundTasks(
    serverProjection,
    serverThreadShell,
  );
  const activeWorkStartedAt =
    deriveActiveWorkStartedAt(activeActivityRun, activeRuntime, localDispatchStartedAt) ??
    runlessWorkStartedAt;
  // Until the server has the run, a send shows the provider it is starting, not the thinking brain.
  const dispatchedProviderEntry =
    providerInstanceEntries.find((entry) => entry.instanceId === localDispatchProviderInstanceId) ??
    selectedProviderEntry;
  const dispatchedProviderStartup =
    dispatchedProviderEntry === undefined
      ? null
      : pendingProviderStartup(serverProjection, dispatchedProviderEntry.instanceId);
  const providerStartingRun =
    activeActivityRun?.providerStartingLabelMsg !== undefined
      ? activeActivityRun
      : isSendBusy &&
          dispatchedProviderEntry !== undefined &&
          dispatchedProviderStartup !== null &&
          (activeActivityRun === null || !ACTIVE_RUN_STATUSES.has(activeActivityRun.status))
        ? presentProviderStarting({
            instanceId: dispatchedProviderEntry.instanceId,
            driver: dispatchedProviderEntry.driverKind,
            displayName: dispatchedProviderEntry.snapshot.displayName,
            phase: dispatchedProviderStartup.phase,
          })
        : null;
  const activeRunPreparing = activeActivityRun?.status === "preparing";
  const sendQueuesBehindSetup =
    isServerThread && (activeRunPreparing || activeActivityRun?.status === "starting");
  const [setupQueueSendThreadKey, setSetupQueueSendThreadKey] = useState<string | null>(null);
  const downloadFileAttachment = async (attachment: ChatFileAttachment) => {
    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      toastManager.add({ type: "error", title: gt`The environment is not connected.` });
      return;
    }

    try {
      const url = await resolveFileAttachmentUrl({
        attachment,
        environmentId,
        httpBaseUrl: connection.httpBaseUrl,
        createAssetUrl: createAttachmentAssetUrl,
      });
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = attachment.name;
      anchor.click();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not download ${{ name: attachment.name }}`,
        description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
      });
    }
  };
  const downloadFileAttachmentStable = useStableCallback(downloadFileAttachment);
  const openFileAttachment = (attachment: ChatFileAttachment) => {
    if (activeThreadRef) {
      useRightPanelStore.getState().openAttachment(activeThreadRef, attachment);
      return;
    }
  };
  const openFileAttachmentStable = useStableCallback(openFileAttachment);
  const queuedTurnItems =
    serverProjection !== null && hideBackgroundRelayTurns
      ? queuedManagerTurnItems(serverProjection)
      : NO_QUEUED_TURN_ITEMS;
  const { timelineAttachmentUrlById } = useAttachmentPreviewHandoff({
    environmentId,
    threadId,
    serverVisibleTurnItems:
      queuedTurnItems.length > 0
        ? [...serverVisibleTurnItems, ...queuedTurnItems]
        : serverVisibleTurnItems,
    handoff: optimisticState.handoff,
    blobPreviews: optimisticBlobPreviews,
    setOptimisticUserMessages: setHeldOptimisticUserMessages,
  });
  const anchoredTimelineMessages = feedbackSubmissions.flatMap((submission) =>
    submission.status === "interrupted"
      ? []
      : [
          { ...codexFeedbackMessage(submission, "user", messages), runId: null },
          { ...codexFeedbackMessage(submission, "assistant", messages), runId: null },
        ],
  );
  const timelineEntriesInput = {
    optimisticMessages: optimisticUserMessages,
    anchoredMessages: anchoredTimelineMessages,
    attachmentUrlById: timelineAttachmentUrlById,
    ...(serverProjection === null
      ? {}
      : {
          attempts: serverProjection.attempts,
          nodes: serverProjection.nodes,
          plans: serverProjection.plans,
          // The manager chat shows a queued message where it was sent, never in a queue.
          ...(hideBackgroundRelayTurns
            ? { queuedTurnItems, sentMessages: serverProjection.messages }
            : {}),
        }),
  };
  const needsChatViewWorkEntries =
    timelineAnchorMessageId !== null || anchoredTimelineMessages.length > 0;
  // ThreadTimeline derives the full work log. ChatView only needs work rows for scroll
  // anchoring and feedback placement; otherwise keep user messages and question cards (for answer folding).
  const serverTimelineRows = serverVisibleTurnItems.filter(
    (row): row is OrchestrationV2ProjectedTurnItem =>
      isCompleteTurnItemRow(row) &&
      (needsChatViewWorkEntries ||
        row.item.type === "user_message" ||
        row.item.type === "user_input_request"),
  );
  const serverTimelineEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...timelineEntriesInput,
    visibleTurnItems: serverTimelineRows,
  });
  const draftTimelineEntries = optimisticUserMessages.map(
    (message) =>
      ({
        id: message.id,
        kind: "message",
        createdAt: message.createdAt,
        message,
      }) as const,
  );
  const timelineEntries = isServerThread ? serverTimelineEntries : draftTimelineEntries;
  const readPromptHistory = createPromptHistoryReader({
    threadRef: isServerThread ? routeThreadDetailRef : null,
    entries: timelineEntries,
    renderedRows: serverVisibleTurnItems,
  });
  const timelineMessages = timelineEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.message] : [],
  );
  const displayedTimelineKey = activeThreadKey ?? routeThreadKey;
  const displayedThreadRef = parseScopedThreadKey(displayedTimelineKey);
  const {
    worktreeSetup,
    isPreparingWorktree,
    blocksSend: worktreeSetupBlocksSend,
    retryableRunIds: retryableWorkspacePreparationRunIds,
    begin: beginWorktreeSetup,
    cancel: cancelWorktreeSetup,
    retryPreparation: onRetryWorkspacePreparationStable,
    openSetupTerminal: onOpenWorktreeSetupTerminal,
  } = useWorktreeSetup({
    routeThreadRef,
    ownerKey: draftId ?? routeThreadKey,
    activeThread,
    threadRef: activeThreadRef,
    serverProjection,
    activityRun: activeActivityRun,
    localPreparing: isLocallyPreparingWorktree,
    sendQueuesBehindSetup,
    // Include optimistic sends to retire the row before the server echo.
    userMessages: timelineMessages.filter((message) => message.role === "user"),
  });
  const onCancelWorktreeSetupStable = useStableCallback(() => void cancelWorktreeSetup());
  const [dockedDraftHeroThreadKey, setDockedDraftHeroThreadKey] = useState<string | null>(null);
  const draftHeroDockRequested =
    activeThreadKey !== null && dockedDraftHeroThreadKey === activeThreadKey;
  const isDraftHeroState = resolveDraftHeroState({
    isLocalDraftThread,
    hasTimelineEntries: draftTimelineEntries.length > 0,
    isWorking,
    draftHeroDockRequested,
    backgroundSubmissionPending,
    hasWorktreeSetupCard: worktreeSetup !== null,
  });
  const showDraftStarterChips = shouldShowDraftStarterChips({
    isDraftHeroState,
    hasProject: activeProject !== null,
    isScratchProject: activeProjectIsScratch,
    isTriageDraft: false,
    hasDraftContent: hasDraftPrompt || hasDraftAttachments,
  });
  const onSelectStarterPromptStable = useStableCallback((prompt: string) => {
    setComposerDraftPrompt(composerDraftTarget, prompt);
    composerRef.current?.focusAtEnd();
  });
  const {
    transitionGroupRef: draftHeroTransitionGroupRef,
    composerAnchorRef: draftHeroComposerAnchorRef,
    captureComposerRect: captureDraftHeroComposerRect,
  } = useDraftHeroLayoutTransition(
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const turnDiffSummaries = useThreadCheckpointSummaries(routeThreadDetailRef);
  // The revert dialog reads only checkpoints, which keep their identity through tool updates.
  const checkpoints = serverProjection?.checkpoints;
  const checkpointScopes = serverProjection?.checkpointScopes;
  const availableRevertTurnCounts = deriveAvailableRevertTurnCounts(serverProjection);
  const threadStartCheckpointAvailable = hasThreadStartCheckpoint(
    serverProjection,
    serverThreadHistory.hasMoreHistory,
  );

  const workspaceMutationId = deriveWorkspaceMutationId(
    serverVisibleTurnItems,
    turnDiffSummaries.at(-1)?.completedAt ?? null,
  );

  const gitStatusCwd = activeThread?.worktreePath ?? gitCwd;
  const gitStatusAtom =
    gitStatusCwd === null
      ? null
      : vcsEnvironment.status({
          environmentId,
          input: { cwd: gitStatusCwd },
        });
  const workspaceRevision = useWorkspaceRevision({
    threadKey: activeThreadKey,
    // A running thread can change the workspace after this visit's reads began.
    unloaded:
      routeThreadDetailRef !== null &&
      threadStatus !== "live" &&
      threadStatus !== "deleted" &&
      !threadRuntimeIsActive(serverThreadShell?.runtime),
    mutationId: workspaceMutationId,
  });
  // Keyed by environment and checkout so threads sharing a checkout do not resubscribe status.
  const gitStatusRevision =
    workspaceRevision.revision === null || gitStatusCwd === null
      ? undefined
      : `${environmentId}\u0000${gitStatusCwd}\u0000${workspaceRevision.revision}`;
  const gitStatusQuery = {
    data: useAtomValue(
      gitStatusAtom
        ? chatGitStatusAtom(
            workspaceRevision.pending
              ? revisionedQuery(gitStatusAtom, undefined, { startedUnder: gitStatusRevision })
              : revisionedQuery(
                  gitStatusAtom,
                  workspaceMutationId === null ? undefined : gitStatusRevision,
                ),
          )
        : NO_CHAT_GIT_STATUS_ATOM,
    ),
    refresh: useEnvironmentQueryRefresh(gitStatusAtom).refresh,
  };
  // A checkout, reset or pull changes files without a workspace mutation, so Files also keys on
  // Git's HEAD commit, or on its branch from a server that does not send the commit.
  const filesHead = gitStatusQuery.data?.headSha ?? gitStatusQuery.data?.refName ?? null;
  const filesMutationId =
    filesHead === null ? workspaceMutationId : `${workspaceMutationId ?? ""}:${filesHead}`;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const backgroundThread = use(BackgroundThreadContext);
  const ownerDocument = view.document;
  const scriptKeybindings =
    environmentById.get(environmentId)?.serverConfig?.keybindings ?? DEFAULT_RESOLVED_KEYBINDINGS;
  const openInEnvironmentId = activeThread?.environmentId ?? environmentId;
  const availableEditors =
    environmentById.get(openInEnvironmentId)?.serverConfig?.availableEditors ?? [];
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(openInEnvironmentId);
  const showOpenInPicker = shouldShowOpenInPicker({
    activeProjectName: activeProject?.title,
    activeThreadEnvironmentId: openInEnvironmentId,
    primaryEnvironmentId: primaryEnvironment?.environmentId ?? null,
    hostEnvironmentId,
    remoteOpenMode: remoteOpenState.mode,
  });
  useOpenFavoriteEditorShortcut({
    enabled: showOpenInPicker && !backgroundThread,
    environmentId: openInEnvironmentId,
    keybindings,
    availableEditors,
    openInCwd: gitCwd,
  });
  const manualCompactionProviderAvailable = hasAvailableCompactionProvider({
    providers: providerInstanceEntries,
    driverKind: selectedProvider,
    instanceId: activeProviderInstanceId,
    lockedInstanceId: lockedProvider
      ? (activeRuntime?.providerInstanceId ?? activeThread?.modelSelection.instanceId ?? null)
      : null,
  });
  const [resumeCompactionPermanentlyDismissed, setResumeCompactionPermanentlyDismissed] =
    useLocalStorage(
      `t3code:resume-compaction-dismissed:${environmentId}:${activeProviderInstanceId ?? "claudeAgent"}`,
      false,
      Schema.Boolean,
    );
  const nativeResumeCompactionDismissed = hasDismissedResumeCompaction(
    (serverProjection?.runtimeRequests ?? [])
      .filter((request) => request.kind === "user_input" && request.status === "resolved")
      .map((request) => ({
        kind: "user-input.resolved",
        payload: { answers: request.answers },
      })),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the server-reported resume compaction dismissal to localStorage
  useEffect(() => {
    if (nativeResumeCompactionDismissed && !resumeCompactionPermanentlyDismissed) {
      setResumeCompactionPermanentlyDismissed(true);
    }
  }, [
    nativeResumeCompactionDismissed,
    resumeCompactionPermanentlyDismissed,
    setResumeCompactionPermanentlyDismissed,
  ]);
  const [dismissedFallbackWindow, setDismissedFallbackWindow] = useLocalStorage(
    `t3code:fallback-notice-dismissed:${environmentId}`,
    null,
    DismissedFallbackWindowSchema,
  );
  const providerStatusDismissalKey = getProviderStatusDismissalKey(
    providerEnvironmentId,
    activeProviderStatus,
  );
  const providerStatusDismissed = useProviderStatusBannerDismissed(providerStatusDismissalKey);
  const visibleProviderStatus = shouldShowProviderStatusBanner(
    activeProviderStatus,
    providerStatusDismissed,
  )
    ? activeProviderStatus
    : null;
  const hasTimelineTopBanner = Boolean(timelineThreadError) || visibleProviderStatus !== null;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeWorkspaceRoot = activeThreadWorktreePath ?? activeProjectCwd ?? undefined;
  const activeTerminalLaunchContext =
    terminalUiLaunchContext?.threadId === activeThreadId ? terminalUiLaunchContext : null;
  const liveIsGitRepo = gitStatusQuery.data?.isRepo;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records live git repo status in the session cache read while the status query is unavailable
  useEffect(() => {
    if (gitStatusCwd !== null && liveIsGitRepo !== undefined) {
      rememberCheckoutIsRepo(environmentId, gitStatusCwd, liveIsGitRepo);
    }
  }, [environmentId, gitStatusCwd, liveIsGitRepo]);
  const knownIsGitRepo = liveIsGitRepo ?? recallCheckoutIsRepo(environmentId, gitStatusCwd);
  const isGitRepo = knownIsGitRepo ?? true;
  // A plain folder holding tracked repositories has turn diffs without being a Git repository.
  const diffAvailable =
    isGitRepo ||
    (activeProject?.trackedFolders?.length ?? 0) > 0 ||
    turnDiffSummaries.some((summary) => summary.repositories !== undefined);
  // Provider-native subagents cannot take messages; approvals and questions go to the top-level parent.
  const showProviderSubagentBar = isProviderSubagent;
  const composerMounted = !showProviderSubagentBar;
  // Both manager layouts hide the pill. A legacy title match alone is insufficient.
  const isIdentifiedManager =
    hideBackgroundRelayTurns && serverConfig?.guaguaManagerIdentity != null;
  const composerTaskProgress =
    composerMounted && !isDraftHeroState && !isIdentifiedManager
      ? deriveComposerTaskProgress(serverProjection, usageLimitRunId)
      : null;
  const providerSubagentModels = selectedProviderEntry?.models ?? EMPTY_PROVIDER_MODELS;
  // Providers can report dated model ids or aliases.
  const providerSubagentModelSlug = selectedProviderEntry
    ? resolveSelectableModel(
        selectedProviderEntry.driverKind,
        activeThread?.modelSelection.model,
        providerSubagentModels,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentModels.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const providerSubagentModelLabel = providerSubagentCatalogModel
    ? getTriggerDisplayModelName(providerSubagentCatalogModel, selectedProviderEntry?.driverKind)
    : formatModelSlugName(activeThread?.modelSelection.model ?? "");
  const providerSubagentEffortLabel =
    activeThread === undefined
      ? null
      : formatModelSelectionEffort(
          activeThread.modelSelection,
          providerSubagentModels,
          reportedModelSelection,
        );
  const showComposerContextStrip =
    !embedded &&
    shouldShowComposerContextStrip({
      isDraftHeroState,
      persistInActiveThreads: settings.persistComposerContextStrip,
      hasActiveProject: activeProject !== null && !showProviderSubagentBar,
      isGitRepo,
      showEnvironmentIndicator: showComposerEnvironmentIndicator,
    });
  const terminalShortcutLabelOptions = {
    context: {
      terminalFocus: true,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
    },
  };
  const toggleTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.toggle",
    terminalShortcutLabelOptions,
  );
  const splitTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.split",
    terminalShortcutLabelOptions,
  );
  const splitTerminalVerticalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.splitVertical",
    terminalShortcutLabelOptions,
  );
  const newTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.new",
    terminalShortcutLabelOptions,
  );
  const closeTerminalShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "terminal.close",
    terminalShortcutLabelOptions,
  );

  const {
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    onAutoEnvironmentStable,
    autoEnvironmentLabel,
    isEnvironmentChanging,
    readPendingEnvironmentChange,
    onEnvironmentChangeStable,
  } = useDraftEnvironmentRouting({
    draftId,
    draftThread,
    envLocked: machineLocked,
    automaticEnvironment,
    logicalProjectEnvironments,
    environmentById,
    providersByEnvironment,
    loadBalancingSettings,
    referencedThreadContexts,
    activeProviderInstanceId,
    selectedProvider,
    composerHasAttachments,
    activeProjectKey,
    activeProjectIsScratch,
    projectGroupingSettings,
    sendInFlightRef,
  });

  const { focusComposer: focusComposerStable, scheduleComposerFocus: scheduleComposerFocusStable } =
    useComposerFocus(composerRef);
  const canInterruptRunningThread =
    canOperateThread && deriveCanInterruptRunningThread(activeThread !== undefined, activeRuntime);
  const onInterrupt = async () => {
    if (
      !activeThread ||
      !readEnvironmentScope(activeThread.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const result = await interruptThreadTurn({
      environmentId,
      input: { threadId: activeThread.id },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThread.id,
        thrownErrorMessage(error, messages) ?? gt`Failed to interrupt the current turn.`,
      );
    }
  };
  const onInterruptStable = useStableCallback(onInterrupt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listener for the desktop snapshot event that focuses the composer
  useEffect(
    () => (embedded || poppedOut ? undefined : subscribeSnapShotComposerFocus(focusComposerStable)),
    [embedded, poppedOut, focusComposerStable],
  );
  const insertArtifactTemplate = (template: CodexArtifactTemplate) => {
    const composer = composerRef.current;
    if (!composer) return;

    const currentDraft = composer.getSendContext().prompt;
    const prompt = codexArtifactTemplatePromptToAppend(currentDraft, template);
    if (prompt !== null && !composer.insertTextAtEnd(prompt, { ensureLeadingBoundary: true })) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The composer is busy; try again once it is ready.`,
      });
      return;
    }
    scheduleComposerFocusStable();
  };
  const insertArtifactTemplateStable = useStableCallback(insertArtifactTemplate);
  const sendAppMessage = async (text: string) => {
    if (!isServerThread || activeThreadId === null) {
      throw new Error(gt`Messages from apps need a started thread.`);
    }
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: activeThreadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error(gt`Could not send the app's message.`);
    }
  };
  const sendAppMessageStable = useStableCallback(sendAppMessage);
  const queuedRunsControlRef = useRef<QueuedRunsControlHandle>(null);
  const steerNextQueuedMessage = (repeat = false) =>
    routeKind !== "draft" && queuedRunsControlRef.current?.steerNext(repeat) === true;
  const steerNextQueuedMessageStable = useStableCallback(steerNextQueuedMessage);

  const {
    activatePanelTerminalStable,
    addTerminalContextToDraftStable,
    addTerminalSurfaceStable,
    closePanelTerminalStable,
    lastInvokedScriptByProjectId,
    runProjectScriptStable,
    runShellCommandStable,
    setTerminalOpenStable,
    splitPanelTerminalStable,
    splitPanelTerminalVerticalStable,
    toggleTerminalVisibilityStable,
    shortcuts: terminalShortcuts,
  } = useChatTerminalActions({
    environmentId,
    composerRef,
    terminalUiState,
    activeThread,
    activeThreadId,
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    runningTerminalIds,
    activeServerOrderedTerminalIds,
    activeTerminalLabelsById,
    panelTerminalIds,
    canReuseTerminal,
    gitCwd,
    setTerminalUiLaunchContext,
    setThreadError,
  });
  const {
    saveProjectScript: saveProjectScriptStable,
    updateProjectScript: updateProjectScriptStable,
    deleteProjectScript: deleteProjectScriptStable,
  } = useProjectScriptEditing({
    environmentId,
    project: activeProject,
    settings,
  });
  const canOperatePreview = useEnvironmentScope(
    activeThreadRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const shownPreviewMiniPlayer =
    activeThreadRef &&
    activePreviewMiniPlayer &&
    previewMiniPlayerVisible &&
    activePreviewMiniPlayer.source.kind !== "device" &&
    canOperatePreview
      ? activePreviewMiniPlayer
      : null;
  const canvasPreview = useThreadPreviewCanvasSource(activeThreadRef, shownPreviewMiniPlayer);
  const detailsCardThread = embedded ? null : activeThreadRef;
  const threadPanelInlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, detailsCardThread, "inline"),
  );
  // Selects only the mode, so canvas resizes rerender the chat view only when the
  // card switches presentation.
  const measuredThreadPanelPresentation = useStore(
    chatCanvasStore,
    (state) =>
      resolveChatCanvasModel({
        measurements: selectCanvasMeasurements(state, rightPanelOpen),
        detailsCardMeasurement: state.detailsCardMeasurement,
        threadRef: detailsCardThread,
        preview: canvasPreview,
        detailsCardInlineOpen: threadPanelInlineOpen,
      }).detailsCardMode,
  );
  const { eligible: projectedSubagents, rolledBackOnlyChildThreadIds } =
    partitionProjectionSubagents(serverProjection);
  const subagentsOwnerRef = isServerThread && !embedded ? activeThreadRef : null;
  const rawChildSubagentShells = useDescendantSubagentShells(subagentsOwnerRef);
  const childSubagentShells = filterNonRolledBackSubagentShells(
    rawChildSubagentShells,
    rolledBackOnlyChildThreadIds,
  );
  // Other manager installations keep their existing conversation and relay layout.
  const managerShells = useQuietThreadShells({ enabled: isIdentifiedManager });
  const receipts =
    isIdentifiedManager && activeThread
      ? collectManagerActivity(
          serverVisibleTurnItems,
          {
            threadId: activeThread.id,
            projectId: activeThread.projectId,
          },
          childSubagentShells,
          { environmentId, shells: managerShells },
        )
      : undefined;
  const hasApproval = receipts?.some((task) => task.receipt.status === "approval_pending") ?? false;
  const receiptTasks =
    receipts && hasApproval
      ? reconcileManagerActivity(receipts, environmentId, managerShells)
      : receipts;
  const managerTasks = managerMode ? receiptTasks : undefined;
  const threadPanelPresentation = managerTasks ? "popover" : measuredThreadPanelPresentation;
  const threadPanelOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(
      state.threadPanelVisibilityByThreadKey,
      activeThreadRef,
      threadPanelPresentation,
    ),
  );
  const supportsThreadPullRequests = serverConfig !== null && !hideBackgroundRelayTurns;
  const visiblePullRequests = hideBackgroundRelayTurns
    ? []
    : visibleThreadPullRequests((activeThreadShell ?? activeThread)?.pullRequests ?? []);
  const visiblePullRequestCount = visiblePullRequests.length;
  const pullRequestsSurfaceAvailable =
    isServerThread && supportsThreadPullRequests && visiblePullRequestCount > 0;
  const linkedItemsSurfaceAvailable =
    pullRequestsSurfaceAvailable ||
    (isServerThread && !hideBackgroundRelayTurns && (activeThreadShell?.issues?.length ?? 0) > 0);
  const pendingSubagentTasks = (activeThreadShell?.pendingBackgroundTasks ?? []).flatMap((task) =>
    task.kind === "subagent" ? [task] : [],
  );
  const reopenedRemoteTasks = useReopenedRemoteTasks(subagentsOwnerRef);
  const hasActiveSubagents = hasActiveFamilySubagents({
    projectedSubagents,
    pendingSubagentTasks,
    runningSubagentCount: activeThreadShell?.runningSubagentCount ?? 0,
    childSubagentShells,
    reopenedRemoteTaskIds: reopenedRemoteTasks,
  });
  const subagentsSurfaceAvailable =
    isServerThread &&
    activeThreadId !== null &&
    (pendingSubagentTasks.length > 0 ||
      (activeThreadShell?.runningSubagentCount ?? 0) > 0 ||
      hasAnyThreadSubagents({
        currentThreadId: activeThreadId,
        projection: serverProjection,
        shells: childSubagentShells,
      }));
  // Built only from hook outputs that keep their identity, so the compiler reuses the map and
  // timeline rows skip a render each time this view does.
  let subagentRequests: ReadonlyMap<ThreadId, "approval" | "user_input"> | undefined;
  if (rawChildSubagentShells.length > 0) {
    const runs = serverProjection?.runs;
    const subagents = serverProjection?.subagents;
    const rolledBack = partitionProjectionSubagents(
      runs && subagents ? { runs, subagents } : null,
    ).rolledBackOnlyChildThreadIds;
    const next = new Map<ThreadId, "approval" | "user_input">();
    for (const shell of filterNonRolledBackSubagentShells(rawChildSubagentShells, rolledBack)) {
      const request = subagentRequest(shell);
      if (request) next.set(shell.id, request);
    }
    if (next.size > 0) subagentRequests = next;
  }
  const subagentsTabStatus = [...(subagentRequests?.values() ?? [])].includes("approval")
    ? ("approval" as const)
    : subagentRequests !== undefined
      ? ("user_input" as const)
      : hasActiveSubagents
        ? ("running" as const)
        : null;
  // The thread's own change request, placed against the project it belongs to. Without a
  // project there is nothing to resolve it against, so the caller falls back to the browser.
  const activeProjectRepository = sourceControlClients.repositorySelector(
    activeProject?.repositoryIdentity,
  );
  const {
    linked: linkedThreadPullRequest,
    linkedKey: linkedThreadPullRequestKey,
    hasDetail: hasLinkedPullRequestDetail,
  } = useThreadLinkedPullRequest({
    serverThreadRef: isServerThread && !hideBackgroundRelayTurns ? activeThreadRef : null,
    environmentId: hideBackgroundRelayTurns ? null : (activeThreadRef?.environmentId ?? null),
    persisted: hideBackgroundRelayTurns
      ? null
      : isServerThread
        ? (activeThreadShell?.linkedPullRequest ?? activeThread?.linkedPullRequest ?? null)
        : (activeThread?.linkedPullRequest ?? null),
    projectId: activeProject?.id ?? null,
    projectRepository: activeProjectRepository,
    threadBranch: activeThread?.branch ?? null,
    gitStatus: gitStatusQuery.data ?? null,
  });
  const proactivePullRequestsKey = pullRequestsSurfaceAvailable
    ? JSON.stringify(
        visiblePullRequests.map((link) => [link.host, link.repository, link.number]).sort(),
      )
    : linkedThreadPullRequestKey;
  const activeRunningTurnId = activeRuntime?.activeRunId ?? null;
  useProactivePanels({
    threadRef: isServerThread && !embedded ? activeThreadRef : null,
    enabled: false,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    linkedPullRequest: linkedThreadPullRequest,
    hasLinkedPullRequestDetail,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    visiblePullRequestCount,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes a pending maximize request from the right panel store once the panel can maximize
  useEffect(() => {
    if (!canMaximizeRightPanel) return;
    if (useRightPanelStore.getState().consumeMaximizeRequest(routeThreadRef)) {
      useRightPanelStore.getState().setMaximized(routeThreadRef, true);
    }
  }, [canMaximizeRightPanel, routeThreadRef]);
  const {
    closeSurface: closeRightPanelSurface,
    closeSelectedSurfaces: closeSelectedRightPanelSurfaces,
    closeOtherSurfaces: closeOtherRightPanelSurfacesStable,
    closeSurfacesToRight: closeRightPanelSurfacesToRightStable,
    closeAllSurfaces: closeAllRightPanelSurfacesStable,
  } = useRightPanelSurfaceClose({
    threadRef: activeThreadRef,
    terminalLabelsById: activeTerminalLabelsById,
  });
  const closeRightPanelSurfaceStable = closeRightPanelSurface;
  const persistThreadSettingsForNextTurn = async (input: {
    threadId: ThreadId;
    createdAt: string;
    branch?: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  }): Promise<AtomCommandResult<void, unknown>> => {
    if (!serverThread) {
      return AsyncResult.success(undefined);
    }

    let result: AtomCommandResult<void, unknown> = AsyncResult.success(undefined);
    const metadataUpdate = resolveThreadMetadataUpdateForNextTurn({
      currentModelSelection: serverThread.modelSelection,
      currentBranch: serverThread.branch,
      ...(input.branch ? { nextBranch: input.branch } : {}),
    });
    if (metadataUpdate) {
      result = mapAtomCommandResult(
        await updateThreadMetadata({
          environmentId,
          input: {
            threadId: input.threadId,
            ...metadataUpdate,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.runtimeMode !== serverThread.runtimeMode) {
      result = mapAtomCommandResult(
        await setThreadRuntimeMode({
          environmentId,
          input: {
            threadId: input.threadId,
            runtimeMode: input.runtimeMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        return result;
      }
    }

    if (input.interactionMode !== serverThread.interactionMode) {
      result = mapAtomCommandResult(
        await setThreadInteractionMode({
          environmentId,
          input: {
            threadId: input.threadId,
            interactionMode: input.interactionMode,
            createdAt: input.createdAt,
          },
        }),
        () => undefined,
      );
    }
    return result;
  };

  // An open work drawer would cover the remaining receipt buttons as the chat narrows.
  // Keep the usual drawer preference intact when returning from a child.
  const viewingReceipt =
    (activeRightPanelSurface?.kind === "thread" ||
      activeRightPanelSurface?.kind === "linked-thread") &&
    managerTasks?.some(
      ({ receipt }) =>
        receipt.childThreadId === activeRightPanelSurface.threadId &&
        (receipt.environmentId ?? environmentId) ===
          (activeRightPanelSurface.kind === "thread"
            ? environmentId
            : activeRightPanelSurface.environmentId),
    );
  const [activityOpen, setActivityOpen] = useLocalStorage(
    viewingReceipt
      ? `t3code:manager-activity-beside-receipt:${routeThreadKey}`
      : `t3code:manager-activity-open:${routeThreadKey}`,
    !viewingReceipt,
    Schema.Boolean,
  );
  const sectionRequest = useGuaguaRailStore((state) =>
    managerMode && state.sectionRequest?.threadKey === routeThreadKey ? state.sectionRequest : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a sidebar jump may reach an already mounted, collapsed manager
  useLayoutEffect(() => {
    if (sectionRequest && !activityOpen) setActivityOpen(true);
  }, [activityOpen, sectionRequest, setActivityOpen]);
  const [backgroundRelayCollapsed, setBackgroundRelayCollapsed] = useState(false);
  const [guaguaDetailsPopoverOpen, setGuaguaDetailsPopoverOpen] = useState(false);
  const [backgroundRelayLastThreadKey, setBackgroundRelayLastThreadKey] = useState<string | null>(
    activeThreadKey,
  );
  if (backgroundRelayLastThreadKey !== activeThreadKey) {
    setBackgroundRelayLastThreadKey(activeThreadKey);
    setGuaguaDetailsPopoverOpen(false);
  }
  const guaguaWorkflowsLive = useEnvironmentQuery(
    hideBackgroundRelayTurns && activeThread != null
      ? serverEnvironment.workflowsLive({ environmentId: activeThread.environmentId, input: {} })
      : null,
  );
  const canAnswerGuaguaWorkflow = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(
      activeThread?.environmentId ?? environmentId,
    ),
  );
  const canCancelGuaguaWorkflow = useAtomValue(
    serverEnvironment.cancelWorkflowRun.permissionAtom(
      activeThread?.environmentId ?? environmentId,
    ),
  );
  const answerGuaguaWorkflowCommand = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "guagua workflow answer",
    reportFailure: false,
  });
  const cancelGuaguaWorkflowCommand = useAtomCommand(serverEnvironment.cancelWorkflowRun, {
    label: "guagua workflow cancel",
    reportFailure: false,
  });
  const quotedGuaguaCard = useGuaguaRailStore(
    (state) => state.quotedCardByThreadKey[routeThreadKey] ?? null,
  );
  const guaguaSnapshotSummary = hideBackgroundRelayTurns
    ? summarizeGuaguaRelaySnapshot(guaguaWorkflowsLive.data)
    : null;
  const managerTodos = useEnvironmentQuery(
    managerTasks ? serverEnvironment.managerTodos({ environmentId, input: {} }) : null,
  );
  const dismissed = useGuaguaRailStore((state) =>
    managerTasks ? state.dismissedOrphansByKey : undefined,
  );
  const submissions = useGuaguaRailStore((state) =>
    managerTasks ? state.pendingByEnv[environmentId] : undefined,
  );
  const managerRelay =
    managerTasks &&
    adaptGuaguaRelayModel({
      snapshot: guaguaWorkflowsLive.data,
      snapshotSummary: guaguaSnapshotSummary,
      environmentId,
      activeThreadId: threadId,
      threads: managerShells,
      dismissedOrphans: dismissed,
      pendingSubmissions: submissions ?? [],
      resolve: messages,
    });
  const attention =
    managerTasks &&
    managerRelay &&
    managerAttention(managerRelay, {
      managerThreadId: threadId,
      environmentId,
      todos: managerTodos.data?.items ?? [],
      tasks: managerTasks,
      shells: managerShells,
      dismissed: dismissed ?? {},
    });
  const coveredBackgroundSenderCutoffs = guaguaSnapshotSummary?.coveredHandoffCutoffByThreadId;
  const guaguaAvatarPreviewBrand = hideBackgroundRelayTurns
    ? resolveModelAvatarBrand({
        model: activeUsageModel,
        driverKind: activeProviderStatus?.driver ?? null,
      })
    : null;
  const toggleBackgroundRelayInlineCollapsedStable = useStableCallback(() => {
    if (managerTasks) setActivityOpen((value) => !value);
    else setBackgroundRelayCollapsed((value) => !value);
  });
  const closeGuaguaDetailsPopoverStable = useStableCallback(() => {
    setGuaguaDetailsPopoverOpen(false);
  });
  const toggleGuaguaDetailsPopoverStable = useStableCallback(() => {
    setGuaguaDetailsPopoverOpen((value) => !value);
  });
  const answerGuaguaQuestionStable = useStableCallback(
    async (input: GuaguaAnswerInput): Promise<boolean> => {
      if (!activeThread) return false;
      const result = await answerGuaguaWorkflowCommand({
        environmentId: activeThread.environmentId,
        input: {
          runId: input.runId,
          name: input.name,
          choice: input.choice,
          ...(input.reason !== undefined && input.reason !== "" ? { reason: input.reason } : {}),
        },
      });
      return result._tag === "Success";
    },
  );
  const cancelGuaguaWorkflowRunStable = useStableCallback(
    async (runId: string): Promise<boolean> => {
      if (!activeThread) return false;
      const result = await cancelGuaguaWorkflowCommand({
        environmentId: activeThread.environmentId,
        input: { runId },
      });
      return result._tag === "Success";
    },
  );
  const bringGuaguaCardToChatStable = useStableCallback((input: GuaguaBringToChatInput) => {
    useGuaguaRailStore.getState().setQuotedCard(routeThreadKey, input);
    scheduleComposerFocusStable();
  });
  const handleQuotedGuaguaCardSentStable = useStableCallback((card: GuaguaBringToChatInput) => {
    if (!activeThread) return;
    const envId = activeThread.environmentId;
    const store = useGuaguaRailStore.getState();
    void dismissQuotedGuaguaCardAfterSend({
      setDiscussion: store.setDiscussion,
      environmentId: envId,
      card,
      answerQuestion: answerGuaguaQuestionStable,
      requestCardExit: store.requestCardExit,
      cancelCardExit: store.cancelCardExit,
      clearDraftsForQuestion: store.clearDraftsForQuestion,
      completeSubmissions: store.completeSubmissions,
      formatReceiptSummary: (receiptKind, title) =>
        formatGuaguaExecutionReceiptMessage(messages, receiptKind, title),
      draftQuestionPrefix: guaguaDraftQuestionPrefix({
        environmentId: envId,
        runId: card.runId,
        questionName: card.questionName,
      }),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keyboard shortcut (Opt+Cmd+R / Ctrl+Alt+R) for toggling the background activity rail
  useEffect(() => {
    if (!hideBackgroundRelayTurns) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const isMac = /mac/i.test(navigator.platform);
      const modifierMatch = isMac
        ? event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey
        : event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey;
      if (!modifierMatch) return;
      if (event.code !== "KeyR" && event.key.toLowerCase() !== "r") return;
      event.preventDefault();
      event.stopPropagation();
      toggleBackgroundRelayInlineCollapsedStable();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [hideBackgroundRelayTurns, toggleBackgroundRelayInlineCollapsedStable]);

  const {
    showScrollToBottom,
    timelineLiveFollowEnabled,
    onComposerPageScrollKeyDownStable,
    onComposerPageScrollKeyUpStable,
    onComposerPageScrollReleaseStable,
    scrollToEnd,
    onTimelineAnchorReadyStable,
    onTimelineAnchorSizeChangedStable,
    onTimelineFooterGrowStable,
    onIsAtEndChangeStable,
    anchorNewTurn,
    attachTimelineViewport,
    attachComposerOverlay: attachFollowComposerOverlay,
  } = useTimelineFollow({
    followNewTurnsAtEnd: managerMode,
    legendListRef,
    loadOldestHistory: serverThreadHistory.hasMoreHistory ? loadOldestTimelineHistory : undefined,
    composerTimelineInset,
    routeThreadKey,
    activeThreadKey,
    isServerThread,
    serverProjection,
    threadStatus,
    activeActivityRun,
    activeRunningTurnId,
    timelineEntries,
    timelineAnchorMessageId,
    setTimelineAnchor,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the visible timeline to explicit sidebar opens, including another click on the current thread
  useLayoutEffect(() => {
    if (embedded || activeThreadKey !== routeThreadKey) return;
    return onOpenThreadTimelineAtEnd(routeThreadKey, scrollToEnd);
  }, [activeThreadKey, embedded, routeThreadKey, scrollToEnd]);

  useFocusComposerOnThreadOpen(
    activeThreadRef,
    workspaceLayoutElement,
    !embedded,
    terminalUiState.terminalOpen,
    isCoarsePointer ? ignoreComposerFocus : focusComposerStable,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus listener that refocuses the composer after the window regains focus on a fine pointer
  useEffect(() => {
    if (
      embedded ||
      !activeThread?.id ||
      terminalUiState.terminalOpen ||
      isMobileViewport ||
      isCoarsePointer
    ) {
      return;
    }
    let frame: number | null = null;
    const doc = view.document;
    let focusedOnBlur = doc.activeElement;
    const onWindowBlur = () => {
      focusedOnBlur = doc.activeElement;
    };
    const onWindowFocus = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      // Wait an extra frame after window focus so the composer treats focus as an expansion request.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          if (doc.querySelector("[data-mcp-app-fullscreen]") !== null) return;
          // Tab in from the browser toolbar focuses a new control; switching windows back
          // restores the old one, which still yields to the composer.
          const active = doc.activeElement;
          if (active !== focusedOnBlur && active?.matches(":focus-visible")) return;
          if (
            !isInSideChatPane(doc.activeElement) &&
            shouldRefocusComposerOnWindowFocus(doc.activeElement, doc.getSelection())
          ) {
            focusComposerStable();
          }
        });
      });
    };
    view.addEventListener("blur", onWindowBlur);
    view.addEventListener("focus", onWindowFocus);
    return () => {
      view.removeEventListener("blur", onWindowBlur);
      view.removeEventListener("focus", onWindowFocus);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [
    activeThread?.id,
    embedded,
    focusComposerStable,
    isCoarsePointer,
    isMobileViewport,
    terminalUiState.terminalOpen,
    view,
  ]);

  const activeWorktreePath = activeThread?.worktreePath ?? null;
  const derivedEnvMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: isServerThread,
    draftThreadEnvMode: isLocalDraftThread ? draftThread?.envMode : undefined,
    preparingWorktree: isPreparingWorktree,
  });
  const canOverrideServerThreadEnvMode = Boolean(
    isServerThread &&
    activeThread &&
    activeMessageCount === 0 &&
    activeThread.worktreePath === null &&
    !workspaceLocked,
  );
  if (
    !canOverrideServerThreadEnvMode &&
    (pendingServerThreadEnvModeEntry !== null || pendingServerThreadBranchEntry !== null)
  ) {
    setPendingServerThreadEnvModeEntry(null);
    setPendingServerThreadBranchEntry(null);
  }
  const pendingServerThreadEnvMode =
    pendingServerThreadEnvModeEntry !== null &&
    pendingServerThreadEnvModeEntry.threadId === activeThread?.id
      ? pendingServerThreadEnvModeEntry.mode
      : null;
  const pendingServerThreadBranchEntryForThread =
    pendingServerThreadBranchEntry?.threadId === activeThread?.id
      ? pendingServerThreadBranchEntry
      : null;
  // Read here so the compiler caches the setter on the id alone: activeThreadId sits behind hook calls and the
  // thread object changes with every update, either of which rebuilds the details panel and overlay hosts.
  // The closure, not a stable wrapper: a checkout resolving after a thread switch must write its own thread.
  const pendingBranchThreadId = activeThread?.id ?? null;
  const setPendingServerThreadBranch = (branch: string | null) => {
    if (pendingBranchThreadId !== null) {
      setPendingServerThreadBranchEntry({ threadId: pendingBranchThreadId, branch });
    }
  };
  const envMode: DraftThreadEnvMode = canOverrideServerThreadEnvMode
    ? (pendingServerThreadEnvMode ?? draftThread?.envMode ?? derivedEnvMode)
    : derivedEnvMode;
  const activeThreadBranch =
    canOverrideServerThreadEnvMode && pendingServerThreadBranchEntryForThread !== null
      ? pendingServerThreadBranchEntryForThread.branch
      : (activeThread?.branch ?? null);
  const startFromOrigin = isLocalDraftThread
    ? (draftThread?.startFromOrigin ?? false)
    : canOverrideServerThreadEnvMode
      ? (pendingServerThreadStartFromOriginByThreadId[activeThread?.id ?? ""] ??
        activeProjectSettings.settings.newWorktreesStartFromOrigin)
      : false;
  const worktreeRepositoryChoices = useWorktreeRepositoryChoices(activeProject, {
    revalidateOnReturn: isLocalDraftThread || canOverrideServerThreadEnvMode,
  });
  const workspaceModesOffered = offersWorkspaceModes({
    isScratchProject: activeProjectIsScratch,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  const rememberedWorktreeRepositories = useRememberedWorktreeRepositories(activeProject ?? null);
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo,
    tracksGitRepositories: worktreeRepositoryChoices.tracksGitRepositories,
  });
  // Only a new thread's draft holds a choice; anything else leaves it to the server's default.
  const worktreeRepositories = resolveWorktreeRepositorySelection({
    choices: worktreeRepositoryChoices.choices,
    chosen: isLocalDraftThread
      ? (draftThread?.worktreeRepositories ?? rememberedWorktreeRepositories)
      : undefined,
  }).strategyRepositories;
  const localCheckoutBranchMismatch = isServerThread
    ? resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: envMode,
        activeWorktreePath,
        activeThreadBranch,
        currentGitBranch: gitStatusQuery.data?.refName ?? null,
      })
    : null;
  const publishComposerOverlayHeight = (height: number) => {
    const nextHeight = Math.ceil(height);
    if (nextHeight <= 0) return;
    if (composerTimelineInsetRef.current !== nextHeight) {
      composerTimelineInsetRef.current = nextHeight;
      setComposerTimelineInset(nextHeight);
    }
    // Reserve the expanded composer height for the terminal drawer and empty placeholder.
    // Keep it while the mobile strip collapses, but allow growth from approvals or tasks.
    // A hero overlay fills the pane, so reserve only its stack.
    const stack = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-stack="true"]',
    );
    const expandedComposerHeight =
      isDraftHeroState && stack ? Math.ceil(stack.getBoundingClientRect().height) : nextHeight;
    const mobileCollapsed = Boolean(
      stack?.querySelector('[data-chat-composer-mobile-collapsed="true"]'),
    );
    if (!mobileCollapsed) composerExpandedHeightRef.current = expandedComposerHeight;
    const reservedHeight = Math.max(composerExpandedHeightRef.current, expandedComposerHeight);
    if (composerReservedHeightRef.current !== reservedHeight) {
      composerReservedHeightRef.current = reservedHeight;
      setComposerReservedHeight(reservedHeight);
    }
    const mainSurface = composerOverlayElement?.querySelector<HTMLElement>(
      '[data-chat-composer-main-surface="true"]',
    );
    const button =
      composerOverlayElement?.parentElement?.querySelector<HTMLElement>("[data-scroll-to-end]");
    const clearance =
      composerOverlayElement && mainSurface && button
        ? resolveScrollToEndClearance({
            overlayHeight: nextHeight,
            mainSurfaceTop: mainSurface.getBoundingClientRect().top,
            button: button.getBoundingClientRect(),
            attachments: Array.from(
              composerOverlayElement.querySelectorAll<HTMLElement>(
                '[data-composer-banner-surface="attached"]',
              ),
              (element) => element.getBoundingClientRect(),
            ),
          })
        : nextHeight;
    setScrollToEndClearance(clearance);
  };
  const publishComposerOverlayHeightStable = useStableCallback(publishComposerOverlayHeight);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the composer overlay element before paint for a new thread or composer mount
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;
    composerTimelineInsetRef.current = 0;
    composerReservedHeightRef.current = 0;
    composerExpandedHeightRef.current = 0;
    publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A thread switch or a composer mount/unmount must re-measure the overlay for the new timeline.
    activeThreadKey,
    composerMounted,
    composerOverlayElement,
    publishComposerOverlayHeightStable,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the composer overlay element's size before paint and publishes its height
  useLayoutEffect(() => {
    if (!composerOverlayElement) return;

    const updateHeight = () => {
      publishComposerOverlayHeightStable(composerOverlayElement.getBoundingClientRect().height);
    };

    updateHeight();
    // The hero overlay fills the pane, so the composer's own growth only shows on its stack.
    const stack = isDraftHeroState
      ? composerOverlayElement.querySelector<HTMLElement>('[data-chat-composer-stack="true"]')
      : null;
    return observeResize(
      stack ? [composerOverlayElement, stack] : composerOverlayElement,
      updateHeight,
    );
  }, [
    composerOverlayElement,
    isDraftHeroState,
    publishComposerOverlayHeightStable,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The scroll-to-bottom button changes the overlay's height without resizing the observed node first.
    showScrollToBottom,
  ]);
  const readActiveThreadReferenceCopyTarget = useActiveCopyReferenceReader({
    panelRef: embedded ? null : activeThreadRef,
    workspaceRoot: gitCwd ?? activeProjectCwd ?? null,
    thread:
      activeThreadRef === null || !isServerThread
        ? null
        : {
            threadRef: activeThreadRef,
            title: activeThread?.title ?? "",
            pullRequests: activeThread?.pullRequests,
            linkedPullRequestUrl: linkedThreadPullRequest?.url ?? null,
          },
  });
  const copyActiveThreadReference = () => {
    const target = readActiveThreadReferenceCopyTarget();
    if (target === null) return;
    void copyActiveReference(target, { notifySuccess: true });
  };
  const copyActiveThreadReferenceStable = useStableCallback(copyActiveThreadReference);
  const pullRequestPanelTarget = activeThread
    ? threadPullRequestPanelTarget({
        projectId: activeThread.projectId,
        pullRequests: visiblePullRequests,
        linkedPullRequest: linkedThreadPullRequest,
        branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
      })
    : null;
  const {
    activateRightPanelSurfaceStable,
    addDeviceSurfaceStable,
    addDiffSurfaceStable,
    addFilesSurfaceStable,
    addPullRequestSurfaceStable,
    addPullRequestsSurfaceStable,
    addSubagentsSurfaceStable,
    closePreviewPanelStable,
    copyRightPanelFilePathStable,
    createBrowserSurface,
    createBrowserSurfaceStable,
    duplicateBrowserSurfaceStable,
    keepFileSurfaceStable,
    moveRightPanelSurfacesStable,
    onOpenToolDiffStable,
    openChangesFromThreadPanelStable,
    openFileSurfaceStable,
    toggleRightPanelMaximizedStable,
    toggleRightPanelStable,
    toggleThreadPanelStable,
    shortcuts: rightPanelShortcuts,
  } = useRightPanelActions({
    activeThreadRef,
    activeProject,
    activeRightPanelSurface,
    serverSettings: serverConfig?.settings ?? null,
    pullRequestPanelTarget,
    threadPanelPresentation,
    isServerThread,
    embedded,
    diffAvailable,
    browserAvailable,
    canOperatePreview,
    diffOpen,
    previewPanelOpen,
    rightPanelOpen,
    canMaximizeRightPanel,
    rightPanelMaximized,
    supportsPullRequests,
    pullRequestsSurfaceAvailable: linkedItemsSurfaceAvailable,
    subagentsSurfaceAvailable,
    gitCwd,
    activeProjectCwd,
    onDiffPanelOpen,
  });
  const pullRequestSurfaceAvailable = supportsPullRequests && pullRequestPanelTarget !== null;
  const {
    acknowledgeActiveThreadWoke,
    activeBranchMismatchKey,
    attentionNow,
    workNow,
    childInputNow,
    goalNow,
    handleSwitchCheckoutToThread,
    handleSwitchCheckoutToThreadStable,
    isRestoringThreadBranch,
    onOpenRelatedThreadStable,
    sendStandaloneCommand,
    setBranchMismatchDismissTick,
    showBranchMismatchBanner,
    threadStatusLine,
    shortcuts: threadLifecycleShortcuts,
  } = useThreadLifecycle({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    canOperateThread,
    clientSettingsHydrated,
    activeThread,
    activeThreadId,
    activeThreadRef,
    threadDetailRef: routeThreadDetailRef,
    activeThreadKey,
    activeThreadShell,
    threadDriver: lockedProvider,
    activeLatestRun,
    limitRecoveryHoldsSnooze,
    activeProjectCwd,
    serverConfig,
    runtimeMode,
    isWorking,
    // A waiting run is checkpoint drain; Stop there reaches its background work.
    runIsLive: (isWorking && activeRuntime?.status !== "waiting") || phase === "connecting",
    managerMode,
    pendingBackgroundTasks,
    turnItems: serverProjection?.turnItems ?? EMPTY_TURN_ITEMS,
    activePendingApproval,
    activePendingUserInput,
    localCheckoutBranchMismatch,
    gitStatusQuery,
    composerRef,
    composerDraftTarget,
    sendInFlightRef,
    setOptimisticUserMessages,
    setThreadError,
    clearUsageLimitsFor,
    beginLocalDispatch,
    resetLocalDispatch,
    scrollToEnd,
    persistThreadSettingsForNextTurn,
  });
  const activeThreadHasCompactableConversation = hasCompactableConversation({
    visibleTurnItems: serverVisibleTurnItems,
    hasMoreHistory: serverThreadHistory.hasMoreHistory,
    latestUserMessageAt: serverThread?.latestUserMessageAt ?? null,
  });
  const freshSessionAvailable =
    activeMessageCount > 0 && serverConfig?.environment.capabilities.freshContext === true;
  const freshSessionArmed = useFreshSessionArmed(routeThreadKey);
  const freshSessionPending = freshSessionAvailable && freshSessionArmed;
  const pendingHandoffSelection =
    (composerModelSelectionApplies ? composerSelectedModelSelection : null) ??
    composerThreadModelSelection;
  const pendingHandoffSelectionUsable = providerInstanceEntries.some(
    (entry) =>
      entry.instanceId === pendingHandoffSelection?.instanceId &&
      entry.enabled &&
      entry.isAvailable,
  );
  const pendingHandoff = usePendingHandoffRow(
    environmentId,
    providerEnvironmentId,
    gitCwd,
    serverProjection,
    pendingHandoffSelectionUsable ? pendingHandoffSelection : null,
    freshSessionPending,
  );
  const compactThreadUnavailable =
    !canOperateThread ||
    !activeThread ||
    !activeThreadHasCompactableConversation ||
    !activeProject ||
    !isServerThread ||
    !manualCompactionProviderAvailable ||
    isRevertingCheckpoint ||
    threadDetailLoading ||
    isPreparingWorktree ||
    activeEnvironmentUnavailable ||
    feedbackUploading ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0;
  // A typed /compact queues behind a running turn, so only the immediate compaction waits for idle.
  const compactDisabled = compactThreadUnavailable || isWorking || missingWorkspace !== null;
  // The context window is the current conversation's, so neither a handoff destination nor
  // the fresh session armed by /clear inherits it.
  const resumeCompactionDeadlineMs =
    activeContextWindow &&
    pendingHandoff === null &&
    !freshSessionPending &&
    resolveIdleCompaction(
      settings,
      activeProviderInstanceId ?? ProviderInstanceId.make("claudeAgent"),
    ) !== "off" &&
    !resumeCompactionPermanentlyDismissed &&
    !nativeResumeCompactionDismissed &&
    !compactDisabled &&
    !hasHeldQueuedRuns &&
    multipleModelSelections === null
      ? resumeCompactionAvailableAtMs({
          provider: selectedProvider,
          usedTokens: activeContextWindow.usedTokens,
          updatedAt: activeContextWindow.updatedAt,
          promptCacheTtlMs: activeThreadLiveTokenUsage?.promptCacheTtlMs,
        })
      : null;
  const resumeCompactionAvailable = useDeadlinePassed(resumeCompactionDeadlineMs);
  const resumeCompactionTokens =
    activeContextWindow && resumeCompactionAvailable ? activeContextWindow.usedTokens : null;
  const [fullHistoryThreadKeys, setFullHistoryThreadKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const keepFullHistory = fullHistoryThreadKeys.has(routeThreadKey);
  const setKeepFullHistory = (threadKey: string, keep: boolean) => {
    setFullHistoryThreadKeys((current) => {
      if (current.has(threadKey) === keep) return current;
      const next = new Set(current);
      if (keep) next.add(threadKey);
      else next.delete(threadKey);
      return next;
    });
  };
  // While a question, approval or queued edit owns the composer, its text belongs to that, not the next send.
  const canRunThreadCommand =
    activePendingApproval === null && pendingUserInputs.length === 0 && !queuedRunEdit.isEditing;
  const freshSessionCommandAvailable = freshSessionAvailable && canRunThreadCommand;
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  const composerSendHeld = useComposerSendHeld(composerDraftTargetKey);
  const cancelHeldSendStable = useStableCallback(() => {
    cancelHeldComposerSend(composerDraftTargetKey);
    focusComposerStable();
  });
  const toggleKeepFullHistory = () => {
    cancelHeldComposerSend(composerDraftTargetKey);
    setKeepFullHistory(routeThreadKey, !keepFullHistory);
  };
  const toggleKeepFullHistoryStable = useStableCallback(toggleKeepFullHistory);
  const armFreshSessionStable = useStableCallback(() => armFreshSession(routeThreadKey));
  const longThreadHandoffDismissal = useLongThreadHandoffDismissal(
    isServerThread ? routeThreadKey : null,
  );
  const [isRequestingThreadHandoff, setIsRequestingThreadHandoff] = useState(false);
  const hasQueuedServerRuns =
    serverProjection?.runs.some((run) => run.status === "queued") ?? false;
  const threadHandoffSummarizeDisabled =
    isRequestingThreadHandoff ||
    !canOperateThread ||
    !isServerThread ||
    activeThread === null ||
    activeProject === null ||
    isWorking ||
    isRevertingCheckpoint ||
    threadDetailLoading ||
    isPreparingWorktree ||
    activeEnvironmentUnavailable ||
    feedbackUploading ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0 ||
    hasQueuedServerRuns;
  const longThreadHandoffState =
    isServerThread && activePendingApproval === null && pendingUserInputs.length === 0
      ? deriveLongThreadHandoffState({
          projection: serverProjection,
          project: activeProject,
          canOperateThread,
          dismissedMilestone: longThreadHandoffDismissal.milestone,
          dismissedReadyRunId: longThreadHandoffDismissal.readyRunId,
        })
      : { kind: "none" as const, turnCount: 0 };
  const handleRequestThreadHandoffSummary = async () => {
    if (threadHandoffSummarizeDisabled || activeThreadId === null || !activeThread) return;
    setIsRequestingThreadHandoff(true);
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: activeThreadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: THREAD_HANDOFF_REQUEST_PROMPT,
          attachments: [],
        },
        modelSelection:
          composerRef.current?.getSendContext().selectedModelSelection ??
          activeThread.modelSelection,
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
      },
    });
    setIsRequestingThreadHandoff(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not generate handoff summary`,
        description: thrownErrorMessage(error, messages) ?? gt`Failed to start summary turn.`,
      });
    }
  };
  const handleRequestThreadHandoffSummaryStable = useStableCallback(
    handleRequestThreadHandoffSummary,
  );
  const handleContinueInNewThreadWithSummary = async (assistantItemId: string, runId: RunId) => {
    if (!activeThread || !isServerThread) return;
    const summary = readAssistantMessageText(routeThreadRef, assistantItemId);
    if (!summary || summary.trim().length === 0) {
      toastManager.add({
        type: "error",
        title: gt`Handoff summary unavailable`,
        description: gt`Wait for the summary reply to finish loading and try again.`,
      });
      return;
    }
    const sendContext = composerRef.current?.getSendContext();
    const opened = await openHandoffNewThread({
      handleNewThread,
      sourceThread: activeThread,
      summary,
      followUpDraft: sendContext?.prompt,
      modelSelectionOverride: sendContext?.selectedModelSelection ?? activeThread.modelSelection,
      runtimeModeOverride: runtimeMode,
      interactionModeOverride: activeThread.interactionMode,
    });
    if (opened !== null) {
      dismissLongThreadHandoffReadyRun(routeThreadKey, runId);
    }
    if (opened?.fellBackToRoot) {
      toastManager.add({
        type: "info",
        title: gt`Opened on project root`,
        description: gt`The previous thread was settled, so the new draft uses the project root.`,
      });
    }
  };
  const handleContinueInNewThreadWithSummaryStable = useStableCallback(
    handleContinueInNewThreadWithSummary,
  );
  const handleRestoreThreadBranch = () => {
    if (!canWriteSourceControl) return;
    if (gitStatusQuery.data?.hasWorkingTreeChanges) {
      if (activeThreadKey !== null) openBranchRestoreConfirm(activeThreadKey);
      return;
    }
    void handleSwitchCheckoutToThread();
  };
  const handleRestoreThreadBranchStable = useStableCallback(handleRestoreThreadBranch);
  const feedbackBannerItems = feedbackSubmissions.flatMap((submission) => {
    const item = feedbackBannerItem(
      submission,
      () => {
        setFeedbackSubmissionsByThreadKey((current) => ({
          ...current,
          [routeThreadKey]: (current[routeThreadKey] ?? []).filter(
            (entry) => entry.id !== submission.id,
          ),
        }));
      },
      messages,
    );
    return item ? [item] : [];
  });
  const limitRecoveryBanner = useUsageLimitRecoveryBannerItem(
    limitRecoveryRun !== null && activeThreadShell !== null
      ? {
          runId: limitRecoveryRun.runId,
          errorCode: serverRuntime?.lastErrorCode ?? null,
          resetAt: serverRuntime?.usageLimitResetAt ?? null,
          stoppedAt: limitRecoveryRun.completedAt ?? activeThreadShell.updatedAt,
          settled: activeThreadShell.settledOverride === "settled",
          requestPending: pendingApprovals.length > 0 || pendingUserInputs.length > 0,
          recovery: activeThreadShell.limitRecovery ?? null,
          snoozedUntil: activeThreadShell.snoozedUntil,
          timestampFormat,
          onChange: async (limitRecovery) => {
            const result = await updateThreadMetadata({
              environmentId,
              input: { threadId: activeThreadShell.id, limitRecovery },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
        }
      : null,
    messages,
  );
  const threadHandoffBannerItem = useThreadHandoffBannerItem(activeThreadShell);
  const composerBannerItems = (() => {
    const handoffItems = threadHandoffBannerItem === null ? [] : [threadHandoffBannerItem];
    const latestSwitch = serverProjection?.turnItems.findLast(
      (item) => item.type === "system_notice" && item.automaticFallback,
    );
    const auto =
      latestSwitch?.type === "system_notice" ? latestSwitch.automaticFallback : undefined;
    const source =
      auto?.from ??
      (composerModelSelectionExplicit
        ? composerSelectedModelSelection
        : (draftDefaultModelSelection ??
          resolveProjectDefaultProviderModelSelection(
            providerStatuses,
            settings,
            draftThread?.projectId ?? null,
          )));
    const destination = auto?.to ?? draftFallback?.selection;
    const shown = isServerThread ? pendingHandoffSelection : composerSelectedModelSelection;
    const matches =
      !shown || (shown.instanceId === destination?.instanceId && shown.model === destination.model);
    const visible = isServerThread
      ? !!auto && matches
      : !!draftFallback &&
        (matches || (shown?.instanceId === source?.instanceId && shown?.model === source?.model));
    const resetsAt = auto?.resetAt ?? draftFallback?.fallback?.resetsAt ?? null;
    const fallbackWindow =
      auto?.attemptId ??
      JSON.stringify([
        routeThreadKey,
        source?.instanceId,
        source?.model,
        destination?.instanceId,
        destination?.model,
        resetsAt,
      ]);
    const fallbackItems: ComposerBannerStackItem[] =
      visible &&
      multipleModelSelections === null &&
      source &&
      destination &&
      !limitRecoveryBanner &&
      fallbackWindow !== dismissedFallbackWindow
        ? [
            modelFallbackBannerItem(
              {
                fallbackModelName:
                  providerStatuses
                    .find((p) => p.instanceId === destination.instanceId)
                    ?.models.find((model) => model.slug === destination.model)?.name ??
                  destination.model,
                defaultModelName:
                  providerStatuses
                    .find((p) => p.instanceId === source.instanceId)
                    ?.models.find((model) => model.slug === source.model)?.name ?? source.model,
                reason:
                  auto?.reason ?? draftFallback?.fallback?.initialFallback.reason ?? "unavailable",
                resetsAt,
                timestampFormat,
                onUseDefault: () => {
                  setDismissedFallbackWindow(fallbackWindow);
                  if (!isServerThread) setRestoredDraft({ routeThreadKey, source });
                  onProviderModelSelectStable(source.instanceId, source.model, {
                    restoreSelection: source,
                  });
                },
                onDismiss: () => setDismissedFallbackWindow(fallbackWindow),
              },
              messages,
            ),
          ]
        : [];
    const limitRecoveryItems = limitRecoveryBanner === null ? [] : [limitRecoveryBanner];
    const extensionStatusBanner = extensionStatusBannerItem(
      deriveProviderExtensionStatuses(serverProjection),
    );
    const extensionStatusItems = extensionStatusBanner === null ? [] : [extensionStatusBanner];
    const usageLimitsItems =
      usageLimitsBanner === null || fallbackItems.length ? [] : [usageLimitsBanner];
    const projectCloneItems = projectCloneBannerItem === null ? [] : [projectCloneBannerItem];
    // An approval's feedback goes to that approval; the armed session waits for the next message.
    const freshSessionItems =
      freshSessionPending && activePendingApproval === null
        ? [freshSessionBannerItem(() => disarmFreshSession(routeThreadKey), messages)]
        : [];
    const longThreadHandoffBanner =
      !freshSessionPending && activePendingApproval === null
        ? longThreadHandoffBannerItem(
            {
              state: longThreadHandoffState,
              summarizeDisabled: threadHandoffSummarizeDisabled,
              continueDisabled: !activeThread || !activeProject,
              onSummarize: () => void handleRequestThreadHandoffSummaryStable(),
              onContinueInNewThread: (assistantItemId, runId) =>
                void handleContinueInNewThreadWithSummaryStable(assistantItemId, runId),
              onDismissOffer: (milestone) =>
                dismissLongThreadHandoffMilestone(routeThreadKey, milestone),
              onDismissReady: (runId) => dismissLongThreadHandoffReadyRun(routeThreadKey, runId),
            },
            messages,
          )
        : null;
    const longThreadHandoffItems =
      longThreadHandoffBanner === null ? [] : [longThreadHandoffBanner];
    const heldSendItems = composerSendHeld
      ? [
          heldComposerSendBannerItem(
            { draftTarget: composerDraftTarget, onCancel: cancelHeldSendStable },
            messages,
          ),
        ]
      : [];
    const guaguaCardQuoteItems = quotedGuaguaCard
      ? [
          guaguaCardQuoteBannerItem(
            quotedGuaguaCard,
            () => useGuaguaRailStore.getState().clearQuotedCard(routeThreadKey),
            messages,
          ),
        ]
      : [];
    if (!localCheckoutBranchMismatch || !showBranchMismatchBanner || !activeBranchMismatchKey) {
      return [
        ...feedbackBannerItems,
        ...fallbackItems,
        ...limitRecoveryItems,
        ...extensionStatusItems,
        ...usageLimitsItems,
        ...projectCloneItems,
        ...freshSessionItems,
        ...longThreadHandoffItems,
        ...heldSendItems,
        ...systemComposerBannerItems,
        ...handoffItems,
        ...guaguaCardQuoteItems,
      ];
    }
    return [
      ...feedbackBannerItems,
      ...fallbackItems,
      ...limitRecoveryItems,
      ...extensionStatusItems,
      ...usageLimitsItems,
      ...projectCloneItems,
      ...freshSessionItems,
      ...longThreadHandoffItems,
      ...heldSendItems,
      ...systemComposerBannerItems,
      ...handoffItems,
      ...guaguaCardQuoteItems,
      branchMismatchBannerItem(
        {
          mismatchKey: activeBranchMismatchKey,
          mismatch: localCheckoutBranchMismatch,
          restoreDisabled: !canWriteSourceControl || isRestoringThreadBranch,
          restoring: isRestoringThreadBranch,
          onRestore: handleRestoreThreadBranchStable,
          onDismiss: () => {
            dismissBranchMismatchForSession(activeBranchMismatchKey);
            setBranchMismatchDismissTick((tick) => tick + 1);
          },
        },
        messages,
      ),
    ];
  })() as ComposerBannerStackItem[];

  if (
    terminalUiLaunchContext !== null &&
    (terminalUiLaunchContext.threadId !== activeThreadId ||
      !terminalUiState.terminalOpen ||
      (activeProjectCwd !== null &&
        projectScriptCwd({
          project: { cwd: activeProjectCwd },
          worktreePath: activeThreadWorktreePath,
        }) === terminalUiLaunchContext.cwd &&
        (activeThreadWorktreePath ?? null) === terminalUiLaunchContext.worktreePath))
  ) {
    setTerminalUiLaunchContext(null);
  }

  const getShortcutContext = (target?: EventTarget | null) => {
    // Each window has its own focus: a thread pop-out's terminal and panel are in its window.
    const activeElement = ownerDocument.activeElement;
    const eventTarget = target === undefined ? activeElement : target;
    return {
      terminalFocus: getTerminalFocusOwner(ownerDocument) !== null,
      terminalOpen: Boolean(terminalUiState.terminalOpen),
      previewFocus: isPreviewFocused(ownerDocument),
      previewOpen: previewPanelOpen,
      rightPanelOpen,
      editableFocus: isEditableFocused(eventTarget),
      modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
      composerFocus:
        activeElement?.getAttribute("data-testid") === "composer-editor" &&
        isInSideChatPane(activeElement) === embedded,
      draftThreadRoute: routeKind === "draft",
      turnRunning: phase === "running" || phase === "connecting",
      composerEmpty: composerShortcutEmpty({
        editingQueuedMessage: queuedRunEdit.isEditing,
        pendingQuestion: pendingUserInputs.length > 0,
        hasNonPromptContent: composerDraftHasNonPromptContent(
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
        ),
        preparingImages: countPreparingComposerImages(composerDraftTargetKey) > 0,
        pendingDraftWork: pendingDraftWork.has(composerDraftTargetKey),
        dictating: composerRef.current?.isVoiceInputActive() ?? false,
        prompt: promptRef.current,
      }),
      composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, promptRef.current),
      isWeb: !isElectron,
      isDesktop: isElectron,
    };
  };
  const getShortcutContextStable = useStableCallback(getShortcutContext);
  const retainedSkillMentions = useAtomValue(serverEnvironment.skillMentionsAtom(environmentId));
  const timelineSkills = activeProviderStatus
    ? resolveProviderMentionSkillsForCwd(activeProviderStatus, gitCwd, retainedSkillMentions)
    : EMPTY_PROVIDER_SKILLS;
  const threadFindEnabled = isServerThread && serverConfig?.threadFind === true;
  const isThreadFindActive = useThreadFindOpen(activeThreadRef, threadFindEnabled);
  const openThreadFindStable = useStableCallback((threadRef: ScopedThreadRef) => {
    if (threadFindEnabled && scopedThreadKey(threadRef) === activeThreadKey) {
      openThreadFind(activeThreadKey);
    }
  });

  const rightPanelTabsRef = useRef<RightPanelTabsHandle>(null);
  const turnNavigationRef = useRef<TimelineTurnNavigation>(null);
  const closeActiveRightPanelSurfaceStable = useStableCallback(() => {
    if (rightPanelTabsRef.current?.closeSelectedTabs()) return;
    if (activeRightPanelSurface) closeRightPanelSurface(activeRightPanelSurface);
  });

  const findStepRef = useChatShortcuts({
    enabled: activeThreadId !== null && !backgroundThread,
    embedded,
    composerElement: composerOverlayElement,
    keybindings,
    scriptKeybindings,
    getShortcutContext,
    threadFindActive: isThreadFindActive,
    threadFindKey: threadFindEnabled ? activeThreadKey : null,
    composerRef,
    branchToolbarRef,
    closeThreadFind: () => {
      if (activeThreadKey !== null) closeThreadFindIn(activeThreadKey);
      focusComposerStable();
    },
    commands: {
      ...terminalShortcuts,
      ...rightPanelShortcuts,
      ...threadLifecycleShortcuts,
      "rightPanel.close": ({ event }) => {
        if (!activeRightPanelSurface) return false;
        if (!event.repeat) closeActiveRightPanelSurfaceStable();
      },
      "thread.copyReference": ({ event }) => {
        if (!event.repeat) copyActiveThreadReference();
      },
      "thread.handoff": ({ event }) => {
        if (event.repeat) return;
        if (
          !isServerThread ||
          serverProjection === null ||
          !isEligibleForLongThreadHandoff(serverProjection.thread)
        ) {
          return false;
        }
        const summaryRun = latestHandoffSummaryRun(serverProjection);
        if (summaryRun?.status === "ready") {
          void handleContinueInNewThreadWithSummaryStable(
            summaryRun.assistantItemId,
            summaryRun.runId,
          );
          return;
        }
        const turns = activeTurnsSinceContextBoundary(serverProjection);
        if (turns < LONG_THREAD_HANDOFF_MANUAL_MIN_TURNS) return false;
        if (threadHandoffSummarizeDisabled || summaryRun?.status === "summarizing") {
          toastManager.add({
            type: "info",
            title: gt`Handoff summary unavailable right now`,
            description:
              summaryRun?.status === "summarizing"
                ? gt`A handoff summary is already being generated.`
                : gt`Wait for the current reply or pending request to finish.`,
          });
          return;
        }
        void handleRequestThreadHandoffSummaryStable();
      },
      "thread.previousTurn": ({ event }) =>
        !event.isComposing &&
        event.keyCode !== 229 &&
        turnNavigationRef.current?.step("previous") === true,
      "thread.nextTurn": ({ event }) =>
        !event.isComposing &&
        event.keyCode !== 229 &&
        turnNavigationRef.current?.step("next") === true,
      "chat.find": () => {
        if (!isServerThread || serverConfig?.threadFind !== true || activeThreadKey === null)
          return false;
        openThreadFind(activeThreadKey);
      },
      "composer.cycleHost": ({ event }) => {
        if (!canChangeEnvironment) return false;
        if (event.repeat) return;
        const currentId = readPendingEnvironmentChange()?.environmentId ?? environmentId;
        const index = logicalProjectEnvironments.findIndex(
          (env) => env.environmentId === currentId,
        );
        const next = logicalProjectEnvironments[(index + 1) % logicalProjectEnvironments.length];
        if (next) onEnvironmentChangeStable(next.environmentId);
      },
      "thread.steerQueuedMessage": ({ event }) => {
        if (event.isComposing || event.keyCode === 229) return false;
        // Leave Ctrl+Enter to dictation submission on non-Mac platforms.
        if (
          (composerRef.current?.isVoiceInputActive() || hasPresentedActiveVoiceInput()) &&
          event.key === "Enter" &&
          event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey &&
          !isMacPlatform(navigator.platform)
        ) {
          return false;
        }
        return steerNextQueuedMessage(event.repeat);
      },
      "thread.editQueuedMessage": ({ event }) =>
        routeKind !== "draft" &&
        composerRef.current?.isCaretAtStart() === true &&
        queuedRunsControlRef.current?.editLatest(event.repeat) === true,
      "thread.stop": ({ event }) => {
        if (!canInterruptRunningThread) return false;
        // Leave Escape to dictation while it runs.
        if (
          event.key === "Escape" &&
          (composerRef.current?.isVoiceInputActive() ||
            hasPresentedActiveVoiceInput() ||
            backgroundVoiceInput())
        ) {
          return false;
        }
        if (!event.repeat && composerRef.current?.requestStop() !== true) void onInterruptStable();
      },
    },
    fallback: (command) => {
      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject || !canOperateTerminal) return undefined;
      const script = activeProjectScripts.find((entry) => entry.id === scriptId);
      return script ? () => void runProjectScriptStable(script) : undefined;
    },
  });

  // A focused desktop browser page forwards these chords as menu actions. The page is in the
  // main window, so they are the main chat's.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to desktop bridge menu actions that toggle or close the right panel
  useEffect(() => {
    if (embedded || backgroundThread || poppedOut) return;
    return window.desktopBridge?.onMenuAction((action) => {
      if (action === "rightPanel.toggle") toggleRightPanelStable();
      else if (action === "rightPanel.toggleMaximized") toggleRightPanelMaximizedStable();
      else if (action === "rightPanel.close") closeActiveRightPanelSurfaceStable();
      else if (action === "thread.copyReference" && !isCommandPaletteOpen()) {
        copyActiveThreadReferenceStable();
      }
    });
  }, [
    embedded,
    backgroundThread,
    poppedOut,
    toggleRightPanelStable,
    toggleRightPanelMaximizedStable,
    closeActiveRightPanelSurfaceStable,
    copyActiveThreadReferenceStable,
  ]);

  usePasteToFocusComposer(embedded ? null : activeThreadId, composerRef);
  // A delegated task is a remote thread's subagent.
  const isSubagentThread =
    activeThread?.lineage.relationshipToParent === "subagent" || delegatedFrom !== null;
  // Side chats do not nest or start from subagents, and older servers would fork a listed thread.
  const sideChatsOffered =
    !embedded &&
    // A pop-out shows one conversation.
    !poppedOut &&
    canOperateThread &&
    activeThread?.lineage.sideChat !== true &&
    !isSubagentThread &&
    serverConfig?.environment.capabilities.sideChats === true;
  const sideChat = useSideChat({
    threadRef: sideChatsOffered && isServerThread ? activeThreadRef : null,
    readSettings: () => ({
      runtimeMode,
      modelSelection: composerRef.current?.getSendContext().selectedModelSelection,
    }),
    onError: (message) => {
      if (activeThread) setThreadError(activeThread.id, message);
    },
  });
  // An embedded thread's commands run in its host's terminal, which is the host's checkout.
  const runsOutsideHostCheckout =
    embedded && (activeThread?.worktreePath ?? null) !== panelHostWorktreePath;
  // A maximized panel covers the terminal drawer the command runs in.
  const runSideChatShellCommandStable = useStableCallback((command: string) => {
    if (activeThreadRef) useRightPanelStore.getState().setMaximized(activeThreadRef, false);
    runShellCommandStable(command);
  });
  // Main-thread surfaces show this reason; `/side` sent anyway gets it as a toast.
  const sideChatDisabledReason =
    activeThread?.lineage.sideChat === true
      ? gt`Side chats cannot start side chats.`
      : isSubagentThread
        ? gt`Subagent threads cannot start side chats.`
        : serverConfig === null
          ? gt`Side chats are not ready yet. Try again in a moment.`
          : serverConfig.environment.capabilities.sideChats !== true
            ? gt`Update this environment's Z3 Code server to use side chats.`
            : poppedOut
              ? gt`Return to the main window to start a side chat.`
              : sideChatsOffered && !isServerThread
                ? gt`Side chats start after the first message.`
                : sideChat.available &&
                    orchestrationV2WorktreePending(
                      activeThread?.worktreePath ?? null,
                      serverProjection?.runs ?? [],
                    )
                  ? gt`Available once the thread's worktree is set up.`
                  : null;
  const openSideChatStable = useStableCallback(() => void sideChat.open());
  // The citation goes to the side chat's own draft, unsent; this thread's draft stays as it is.
  const askInSideChatStable = useStableCallback((citation: AssistantCitation) =>
    sideChat.openDraft(formatAssistantCitationForComposer(citation)),
  );
  const openSurfaceInMainView = useOpenSurfaceInMainView(activeThreadRef);
  const sendSideChatStable = useStableCallback(sideChat.open);
  const { onConfirmRevertStable, onForkFromRunStable, onRevertTimelineTurnStable } =
    useTimelineRewind({
      environmentId,
      routeThreadRef,
      routeThreadKey,
      currentRouteThreadKeyRef,
      serverProjection,
      activeThread,
      timelineMessages,
      phase,
      isSendBusy,
      isRevertingCheckpoint,
      supportsConversationRollback,
      activeEnvironmentUnavailable,
      activeEnvironmentUnavailableLabel,
      promptRef,
      composerRef,
      composerDraftTarget,
      setThreadError,
    });
  const forkEnabled = Boolean(
    activeThread &&
    canRunThreadCommand &&
    canOperateThread &&
    !embedded &&
    !activeEnvironmentUnavailable,
  );
  const forkTargetAtom = environmentThreadDetails.latestForkTargetAtom(
    forkEnabled ? routeThreadDetailRef : null,
  );
  const canStillFork = useStableCallback(
    (draftKey: string) => forkEnabled && composerDraftTargetKey === draftKey,
  );
  const forkTarget = useAtomValue(forkTargetAtom);
  const forkLatest = useStableCallback(async (consumeCommand: () => boolean) => {
    const target = await resolveLatestForkTarget(
      appAtomRegistry,
      forkTargetAtom,
      threadEnvironment.loadEarlierHistory,
    );
    if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
    if (!target || !canStillFork(composerDraftTargetKey))
      toastManager.add({ type: "info", title: messages(FORK_UNAVAILABLE) });
    else if (consumeCommand()) await onForkFromRunStable(target);
  });
  const onForkLatest = forkTarget ? forkLatest : undefined;
  const onCompactContext = () => {
    if (compactDisabled) return;
    void sendStandaloneCommand("/compact", gt`Failed to compact context.`);
  };

  const {
    getModelDisabledReason,
    handleRuntimeModeChangeStable,
    onEnvModeChangeStable,
    onProviderModelSelectStable,
    onStartFromOriginChange,
    openProviderSetupStable,
  } = useComposerSelection({
    environmentId,
    composerDraftTarget,
    draftThread,
    activeThread,
    activeRuntime,
    activeProjectSettings,
    settings,
    providerStatuses,
    lockedProvider,
    supportsProviderSwitchingViaHandoff,
    multipleModelSelections,
    runtimeMode,
    isLocalDraftThread,
    canOverrideServerThreadEnvMode,
    setPendingServerThreadEnvModeEntry,
    setPendingServerThreadStartFromOriginByThreadId,
    scheduleComposerFocus: scheduleComposerFocusStable,
  });
  const { onResume, isResuming } = useComposerResume({
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    resumableRunId,
    hasHeldQueuedRuns,
    canResume: canResume && missingWorkspace === null,
    isSendBusy,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    runtimeMode,
    localCheckoutBranchMismatch,
    composerRef,
    persistThreadSettingsForNextTurn,
    clearUsageLimitsFor,
    scrollToEnd,
    setThreadError,
  });
  const composerSendDisabledReason = !canOperateThread
    ? gt`This connection cannot change threads.`
    : ((missingWorkspace && !queuedRunEdit.isEditing ? gt`Workspace folder missing` : null) ??
      threadHandoffSendBlockReason(activeThreadShell, messages) ??
      (isEnvironmentChanging
        ? gt`Preparing machine`
        : isRevertingCheckpoint
          ? gt`Rewinding conversation`
          : feedbackUploading
            ? gt`Sending feedback`
            : threadDetailLoading
              ? gt`Messages loading`
              : worktreeSetupBlocksSend
                ? gt`Preparing worktree`
                : projectCloneSendBlockReason));
  const isQuickReportSending = useAtomValue(quickSendInFlightAtom(routeThreadKey));
  const pendingQuickReportWrite = useAtomValue(quickSendPendingWriteAtom(routeThreadKey));
  const quickReportThreadSequence = useAtomValue(
    isServerThread && pendingQuickReportWrite !== null
      ? environmentThreadDetails.stateAtom(routeThreadRef)
      : EMPTY_QUICK_SEND_THREAD_STATE_ATOM,
    (state) => state.sequence,
  );
  const pendingQuickReportAcked =
    pendingQuickReportWrite !== null &&
    (serverAcknowledgedUserMessageIds.has(pendingQuickReportWrite.messageId) ||
      threadHasCaughtUpTo(pendingQuickReportWrite, {
        sequence: quickReportThreadSequence,
        messages: serverProjection?.messages,
      }));
  const hasUnackedQuickReport = pendingQuickReportWrite !== null && !pendingQuickReportAcked;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the per-route pending quick-report write once the thread catches up by message id or committed sequence
  useEffect(() => {
    if (!pendingQuickReportAcked || pendingQuickReportWrite === null) return;
    if (
      appAtomRegistry.get(quickSendPendingWriteAtom(routeThreadKey))?.messageId ===
      pendingQuickReportWrite.messageId
    ) {
      appAtomRegistry.set(quickSendPendingWriteAtom(routeThreadKey), null);
    }
  }, [pendingQuickReportAcked, pendingQuickReportWrite, routeThreadKey]);
  const isQuickMessageQueued = (text: string) =>
    hasQueuedManagerUserMessage(serverProjection, text);
  const hasQueuedQuickReport =
    isIdentifiedManager && isQuickMessageQueued(GUAGUA_QUICK_REPORT_MESSAGE);
  const hasPendingQuickReportRequest =
    serverProjection?.runtimeRequests.some((request) => request.status === "pending") === true;
  const { onSend, onSendQuickMessage, captureDetachedSend } = useComposerSend({
    restoredDraftModel: keepDraftModel ? restoredDraft.source : null,
    initialFallback:
      multipleModelSelections === null ? draftFallback?.fallback?.initialFallback : undefined,
    environmentId,
    workspaceMissing: missingWorkspace !== null,
    sendDisabledReason: composerSendDisabledReason,
    isQuickMessageQueued,
    routeThreadKey,
    currentRouteThreadKeyRef,
    draftId,
    draftThread,
    activeThread,
    activeThreadKey,
    activeThreadBranch,
    activeProject,
    activeProjectIsScratch,
    activeProjectDefaultModelSelection,
    activeMessageCount,
    isServerThread,
    isLocalDraftThread,
    isGitRepo,
    knownIsGitRepo,
    phase,
    runtimeMode,
    sendEnvMode,
    worktreeRepositories,
    startFromOrigin,
    localCheckoutBranchMismatch,
    logicalProjectEnvironments,
    providerInstanceEntries,
    composerRef,
    composerDraftTarget,
    promptRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    feedbackUploadsInFlightRef,
    queuedRunEdit,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    isSendBusy,
    sendQueuesBehindSetup,
    sendsInstantly: hideBackgroundRelayTurns,
    managerSteering,
    inPlaceTargetMessageId: managerPrompt,
    isDraftHeroState,
    panelAnimationsActive,
    panelAnimationDurationMs,
    keepFullHistory,
    freshSessionAvailable: freshSessionCommandAvailable,
    onForkLatest,
    resumeCompactionTokens,
    usageLimitsKey,
    usageLimitsOffered,
    openUsageLimits,
    clearUsageLimitsFor,
    needsLoadBalancing,
    loadBalancing,
    refreshBeforeSend,
    readPendingEnvironmentChange,
    pendingApprovals,
    respondingRequestIds,
    activePendingUserInput,
    onAdvanceActivePendingUserInput,
    onRespondToApproval: onRespondToApprovalStable,
    beginLocalDispatch,
    resetLocalDispatch,
    beginWorktreeSetup,
    captureDraftHeroComposerRect,
    setDockedDraftHeroThreadKey,
    setSetupQueueSendThreadKey,
    setOptimisticUserMessages,
    optimisticBlobPreviews: {
      track: (message) => optimisticBlobPreviews.track(routeThreadKey, message),
      release: (message) => optimisticBlobPreviews.release(routeThreadKey, message),
    },
    setFeedbackSubmissionsByThreadKey,
    setThreadError,
    setKeepFullHistory,
    anchorNewTurn,
    acknowledgeActiveThreadWoke,
    onSideChat: sideChat.available ? sendSideChatStable : undefined,
    sideChatDisabledReason,
    handleNewThreadInActiveProject,
    persistThreadSettingsForNextTurn,
    linkCheckoutPullRequest,
    onQuotedGuaguaCardSent: handleQuotedGuaguaCardSentStable,
  });

  const onWorktreeSetupWorkLocally = () => {
    if (!worktreeSetup || worktreeSetup.phase !== "running" || !draftId) {
      return;
    }
    void cancelWorktreeSetup().then((cancelled) => {
      if (cancelled) setWorkLocallyResendDraftId(draftId);
    });
  };
  const onWorktreeSetupWorkLocallyStable = useStableCallback(onWorktreeSetupWorkLocally);
  const onComposerSendStable = useStableCallback(onSend);
  const onComposerQuickReportStable = useStableCallback(() => {
    void onSendQuickMessage(GUAGUA_QUICK_REPORT_MESSAGE);
  });
  const sendPreviewAnnotation = (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => {
    void onSend(undefined, "auto", "foreground", { annotation, image });
  };
  const sendPreviewAnnotationStable = useStableCallback(sendPreviewAnnotation);
  const onComposerResumeStable = useStableCallback(onResume);
  const onComposerCompactContextStable = useStableCallback(onCompactContext);
  // Rebuilt on every item update but only read from key handlers, so the composer can skip those.
  const readPromptHistoryStable = useStableCallback(readPromptHistory);
  // Read from the projection the footer renders, so the scroll below sees the new message.
  const pendingGuestMessageIds =
    serverProjection?.thread.guestShare?.messages.flatMap((message) =>
      message.status === "pending" ? [message.id] : [],
    ) ?? [];
  const pendingGuestMessageCount = pendingGuestMessageIds.length;
  const pendingGuestMessageKey = pendingGuestMessageIds.join(",");
  const previousPendingGuestMessagesRef = useRef({
    threadKey: routeThreadKey,
    key: pendingGuestMessageKey,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the timeline list to the end when a new pending guest message joins its footer
  useEffect(() => {
    const previous = previousPendingGuestMessagesRef.current;
    previousPendingGuestMessagesRef.current = {
      threadKey: routeThreadKey,
      key: pendingGuestMessageKey,
    };
    // Opening another thread is not a new message; its own scroll position wins.
    if (previous.threadKey !== routeThreadKey) return;
    // Pending guest messages sit in the list footer, which the list does not follow on its own.
    // The follow flag reflects the owner's position before the footer grew; a live measure may not.
    // Any new id counts, even when another one was resolved in the same update.
    const previousIds = new Set(previous.key.split(","));
    const hasNewMessage = pendingGuestMessageKey
      .split(",")
      .some((id) => id !== "" && !previousIds.has(id));
    if (hasNewMessage && timelineLiveFollowEnabled) scrollToEnd(true);
  }, [routeThreadKey, pendingGuestMessageKey, timelineLiveFollowEnabled, scrollToEnd]);
  const onExpandTimelineImage = (preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview, true);
  };
  const onExpandTimelineImageStable = useStableCallback(onExpandTimelineImage);
  const onExpandDraftImage = useStableCallback((preview: ExpandedImagePreview) => {
    openExpandedImagePreview(routeThreadKey, preview);
  });
  const canAttachPreviewFile =
    canOperateThread &&
    supportsAttachmentUploads &&
    !isProviderSubagent &&
    activeThreadRef !== null;
  const onAttachPreviewFile = useStableCallback(async (readFile: () => Promise<File>) => {
    const composer = composerRef.current;
    if (!canAttachPreviewFile || !composer?.acceptsNewAttachments) return;
    const draftKey = composer.getAttachmentTargetKey();
    // Claims the clicked draft so it cannot be sent or stashed while the file is read.
    pendingDraftWork.begin(draftKey);
    let staged = false;
    const attach = async () => {
      const file = await readFile();
      if (
        currentRouteThreadKeyRef.current !== routeThreadKey ||
        composerRef.current?.getAttachmentTargetKey() !== draftKey ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      )
        return;
      const staging = composerRef.current?.attachFilesToThread(routeThreadRef, [file], {
        focus: false,
        reservedDraftKey: draftKey,
      });
      if (staging) {
        staged = await staging;
        return;
      }
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The chat isn't ready to accept input right now.`,
      });
    };
    // A .finally() call, since the React Compiler cannot compile try/finally.
    await attach()
      .catch((error: unknown) => {
        if (
          currentRouteThreadKeyRef.current !== routeThreadKey ||
          composerRef.current?.getAttachmentTargetKey() !== draftKey
        )
          return;
        toastManager.add({
          type: "error",
          title: gt`Unable to add to chat`,
          description: thrownErrorMessage(error, messages) ?? gt`The attachment is unavailable.`,
        });
      })
      .finally(() => {
        if (!staged) invalidatePendingSubmit(draftKey);
        pendingDraftWork.end(draftKey);
      });
  });
  const steerShortcuts = effectiveShortcutsForCommand(keybindings, "thread.steerQueuedMessage", {
    context: { terminalFocus: false },
  });
  const steerShortcut =
    (steerShortcuts[0]?.key === "enter" &&
    steerShortcuts[0].modKey &&
    steerShortcuts[0].shiftKey &&
    !steerShortcuts[0].altKey &&
    !steerShortcuts[0].ctrlKey &&
    !steerShortcuts[0].metaKey
      ? steerShortcuts.find(
          (shortcut) =>
            shortcut.key === "enter" &&
            shortcut.ctrlKey &&
            !shortcut.metaKey &&
            !shortcut.shiftKey &&
            !shortcut.altKey,
        )
      : undefined) ??
    steerShortcuts[0] ??
    null;
  const queuedRunsControl =
    isServerThread && activeThread ? (
      <>
        <QueuedRunsControl
          ref={queuedRunsControlRef}
          canOperateThread={canOperateThread}
          steerShortcut={steerShortcut}
          editShortcutLabel={shortcutLabelForCommand(keybindings, "thread.editQueuedMessage", {
            context: { composerFocus: true },
          })}
          environmentId={activeThread.environmentId}
          threadId={activeThread.id}
          optimisticMessages={optimisticUserMessages}
          editingRunId={queuedRunEdit.editingRunId}
          workspaceMissing={missingWorkspace !== null}
          editBlockedReason={queuedRunEditBlockedReason(
            { openQuestionCount: pendingUserInputs.length },
            messages,
          )}
          onEditQueuedRun={queuedRunEdit.beginEdit}
          onCancelEdit={queuedRunEdit.cancelEdit}
          timestampFormat={timestampFormat}
          onOpenThread={onOpenRelatedThreadStable}
          onImageExpand={onExpandDraftImage}
          hideBackgroundRelayTurns={hideBackgroundRelayTurns}
        />
      </>
    ) : null;
  const resendAfterWorkLocally = () => {
    setWorkLocallyResendDraftId(null);
    void onComposerSendStable();
  };
  const resendAfterWorkLocallyStable = useStableCallback(resendAfterWorkLocally);
  const workLocallyResendReady =
    workLocallyResendDraftId !== null &&
    workLocallyResendDraftId === draftId &&
    isLocalDraftThread &&
    !isSendBusy &&
    !isRevertingCheckpoint &&
    !threadDetailLoading &&
    clientSettingsHydrated &&
    !needsLoadBalancing &&
    !activeEnvironmentUnavailable &&
    !activePendingUserInput &&
    !feedbackUploading;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- switches the draft to local mode, then resends the waiting message once sending is idle
  useEffect(() => {
    if (
      !workLocallyResendReady ||
      sendInFlightRef.current ||
      feedbackUploadsInFlightRef.current.has(routeThreadKey)
    ) {
      return;
    }
    if (sendEnvMode !== "local") {
      setDraftThreadContext(composerDraftTarget, { envMode: "local", startFromOrigin: false });
      return;
    }
    resendAfterWorkLocallyStable();
  }, [
    composerDraftTarget,
    feedbackUploadsInFlightRef,
    resendAfterWorkLocallyStable,
    sendInFlightRef,
    routeThreadKey,
    sendEnvMode,
    setDraftThreadContext,
    workLocallyResendReady,
  ]);

  const shownThreadSyncPhase = activeEnvironmentUnavailable ? null : delayedThreadSyncPhase;
  const hasThreadNow = attentionNow !== null || workNow !== null || goalNow !== null;
  const queuedRunCount =
    serverProjection && !hideBackgroundRelayTurns
      ? getUserQueuedThreadRuns(serverProjection).length
      : 0;
  // The queue control is mounted for every server thread but joins the footer only while it shows
  // something, by its own rule: an optimistic message stops counting once the server has it.
  const hasQueuedTurns =
    queuedRunCount > 0 ||
    (!hideBackgroundRelayTurns &&
      optimisticUserMessages.some(
        (message) =>
          message.inputIntent === "queued_turn" &&
          !serverProjection?.messages.some((committed) => committed.id === message.id),
      ));
  const scrollToEndSummary =
    [
      childInputNow?.waitingLabel ?? null,
      queuedRunCount === 0
        ? null
        : gt`${plural(
            { count: queuedRunCount },
            {
              one: gtPart`${{ count: queuedRunCount }} queued`,
              other: gtPart`${{ count: queuedRunCount }} queued`,
            },
          )}`,
    ]
      .filter((part) => part !== null)
      .join(" · ") || null;
  // The end of the timeline holds the thread's present and next turns: what it is doing now,
  // its lifecycle status, guest messages awaiting you, then your queued messages.
  const timelineFooter =
    !hasThreadNow &&
    threadStatusLine === null &&
    pendingGuestMessageCount === 0 &&
    !hasQueuedTurns &&
    missingWorkspace === null ? (
      pendingHandoff
    ) : (
      <>
        {pendingHandoff}
        <ThreadNow key={routeThreadKey} attention={attentionNow} work={workNow} goal={goalNow} />
        {threadStatusLine}
        {pendingGuestMessageCount > 0 && isServerThread && activeThread ? (
          <GuestPendingMessages
            threadRef={scopeThreadRef(activeThread.environmentId, activeThread.id)}
            onImageExpand={onExpandTimelineImageStable}
            onFileOpen={openFileAttachmentStable}
          />
        ) : null}
        {hasQueuedTurns ? queuedRunsControl : null}
        {missingWorkspace !== null && activeThreadRef !== null ? (
          <MissingWorkspaceWarning
            thread={activeThreadRef}
            {...missingWorkspace}
            checking={workspaceRecovery.isPending}
            onCheck={workspaceRecovery.refresh}
          />
        ) : null}
      </>
    );

  const pendingSidebarFileDrops = useSidebarPendingFileDropStore((state) => state.pending);
  const consumePendingFileDrop = useSidebarPendingFileDropStore(
    (state) => state.consumePendingFileDrop,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands pending sidebar file drops to the composer's imperative API once it mounts
  useEffect(() => {
    if (pendingSidebarFileDrops.length === 0) return;
    if (
      !pendingSidebarFileDrops.some((drop) =>
        isSameFileDropTarget(composerDraftTarget, drop.target),
      )
    ) {
      return;
    }
    if (!activeThread) return;
    if (!composerRef.current) {
      const raf = window.requestAnimationFrame(() => {
        if (!composerRef.current) return;
        const files = consumePendingFileDrop(composerDraftTarget);
        if (files !== null) composerRef.current?.addDroppedFiles(files);
      });
      return () => window.cancelAnimationFrame(raf);
    }
    const files = consumePendingFileDrop(composerDraftTarget);
    if (files !== null) composerRef.current.addDroppedFiles(files);
  }, [
    activeThread,
    composerDraftTarget,
    composerRef,
    consumePendingFileDrop,
    pendingSidebarFileDrops,
  ]);

  const addDroppedFilesToComposer = useStableCallback(
    (files: Parameters<ChatComposerHandle["addDroppedFiles"]>[0]) =>
      composerRef.current?.addDroppedFiles(files),
  );
  const addDroppedFoldersToComposer = useStableCallback(
    (folders: Parameters<ChatComposerHandle["addDroppedFolders"]>[0]) =>
      composerRef.current?.addDroppedFolders(folders),
  );
  const handleUnreadyDroppedImages = () => {
    if (activeThreadId) {
      setThreadError(
        activeThreadId,
        messages(msg("The pasted image has not finished copying. Paste again in a moment.")),
      );
    }
  };
  const handleUnreadyDroppedImagesStable = useStableCallback(handleUnreadyDroppedImages);
  // Above the early return, where React Compiler can cache it for the side chat pane.
  const sideChatParentPanel = {
    hostRef: scopeThreadRef(environmentId, threadId),
    openToolDiff: onOpenToolDiffStable,
    runShellCommand: runSideChatShellCommandStable,
  };

  if (!activeThread) {
    return embedded ? null : <NoActiveThreadState />;
  }

  const rightPanelContent = activeThreadRef ? (
    <RightPanelSurfaceContent
      surface={renderedRightPanelSurface}
      activeSurfaceId={activeRightPanelSurface?.id ?? null}
      threadRef={activeThreadRef}
      serverThreadRef={routeKind === "server" ? routeThreadRef : null}
      environmentId={activeThread.environmentId}
      visible={rightPanelOpen}
      composerDraftTarget={composerDraftTarget}
      keybindings={keybindings}
      previewScripts={activeProject ? activeProjectScripts : undefined}
      workspaceMutationId={filesMutationId}
      workspaceRevision={workspaceRevision.revision}
      getShortcutContext={getShortcutContextStable}
      onSendAnnotation={sendPreviewAnnotationStable}
      onCloseSurface={closeRightPanelSurface}
      sideChatParentPanel={sideChatParentPanel}
      onBackToSubagents={subagentsSurfaceAvailable ? addSubagentsSurfaceStable : undefined}
      onOpenInMainView={openSurfaceInMainView}
      terminal={{
        launchContext: activeTerminalLaunchContext ?? null,
        keybindings,
        onAddTerminalContext: addTerminalContextToDraftStable,
        onSplitTerminal: splitPanelTerminalStable,
        onSplitTerminalVertical: splitPanelTerminalVerticalStable,
        onNewTerminal: addTerminalSurfaceStable,
        onActiveTerminalChange: activatePanelTerminalStable,
        onCloseTerminal: closePanelTerminalStable,
        splitShortcutLabel: splitTerminalShortcutLabel ?? undefined,
        splitVerticalShortcutLabel: splitTerminalVerticalShortcutLabel ?? undefined,
        newShortcutLabel: newTerminalShortcutLabel ?? undefined,
        closeShortcutLabel: closeTerminalShortcutLabel ?? undefined,
      }}
      pullRequest={{
        capabilityKnown: pullRequestsCapabilityKnown,
        supported: supportsPullRequests,
        projectId: activeThread.projectId,
        pullRequests: visiblePullRequests,
        linkedPullRequest: linkedThreadPullRequest,
        branchPullRequest: activeThreadShell?.branchPullRequest ?? activeThread.branchPullRequest,
        onBack:
          pullRequestsSurfaceAvailable && visiblePullRequestCount > 1
            ? addPullRequestsSurfaceStable
            : undefined,
      }}
      issuesSupported={serverConfig?.environment.capabilities.issues === true}
      files={{
        projectId: activeProject?.id,
        projectName: activeProject?.title ?? null,
        workspaceRoot: activeWorkspaceRoot,
        availableEditors,
        pendingSurfaceIds: pendingFileSurfaceIds,
        onOpenFile: openFileSurfaceStable,
        onAttachFile: canAttachPreviewFile ? onAttachPreviewFile : undefined,
        onPendingChange: handleFilePendingChangeStable,
      }}
    />
  ) : null;
  const panelToggleControlProps = {
    ...(attention
      ? {
          managerActivity: {
            open: activityOpen,
            attention: attention.outstanding > 0,
            toggle: toggleBackgroundRelayInlineCollapsedStable,
          },
        }
      : {}),
    showTerminalControl: !hideBackgroundRelayTurns,
    showBackgroundRelayControl: hideBackgroundRelayTurns,
    backgroundRelayOpen: guaguaDetailsPopoverOpen,
    onToggleBackgroundRelay: toggleGuaguaDetailsPopoverStable,
    terminalAvailable: activeProject !== null,
    terminalOpen: terminalUiState.terminalOpen,
    terminalShortcutLabel: shortcutLabelForCommand(keybindings, "terminal.toggle"),
    threadPanelOpen,
    threadPanelPresentation,
    threadPanelPopoverHandle,
    threadPanelShortcutLabel: shortcutLabelForCommand(keybindings, "threadPanel.toggle"),
    rightPanelAvailable: activeProject !== null,
    rightPanelOpen,
    rightPanelShortcutLabel: shortcutLabelForCommand(keybindings, "rightPanel.toggle"),
    onToggleTerminal: toggleTerminalVisibilityStable,
    onToggleThreadPanel: toggleThreadPanelStable,
    onToggleRightPanel: toggleRightPanelStable,
  } satisfies PanelLayoutControlsProps;
  const rightPanelMaximizeShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "rightPanel.toggleMaximized",
  );
  const panelToggleControls = (
    <PanelLayoutControls
      {...panelToggleControlProps}
      showThreadPanelControl={!inlineRightPanelOwnsTitleBar}
    />
  );
  const threadPanelHeaderControl = <ThreadPanelHeaderControl {...panelToggleControlProps} />;
  const panelLayoutControls = (
    <WorkspaceTitlebarControls
      showMaximizeControl={!shouldUsePlanSidebarSheet}
      rightPanelOpen={rightPanelOpen}
      animationsActive={panelAnimationsActive}
      maximized={rightPanelMaximized}
      onToggleMaximized={toggleRightPanelMaximizedStable}
      maximizeShortcutLabel={rightPanelMaximizeShortcutLabel}
    >
      {panelToggleControls}
    </WorkspaceTitlebarControls>
  );
  const workspaceFileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: setIsWorkspaceFileDragActive,
    addFiles: addDroppedFilesToComposer,
    addFolders: addDroppedFoldersToComposer,
    onUnreadyImages: handleUnreadyDroppedImagesStable,
  });

  // The details fragment's compiler cache depends on these values instead of the whole thread.
  const {
    environmentId: detailsEnvironmentId,
    id: detailsThreadId,
    projectId: detailsProjectId,
    worktreePath: detailsWorktreePath,
  } = activeThread;
  const detailsTaskList = embedded ? null : findLatestTaskList(serverProjection);

  const renderThreadDetailsPanel = (belowCard: ReactNode, belowCardExpanded: boolean) => (
    <ThreadDetailsPanel
      isGuaguaManager={hideBackgroundRelayTurns}
      anchor={threadPanelPopoverAnchorRef}
      handle={threadPanelPopoverHandle}
      forceNewWorktree={multipleModelSelections !== null}
      environmentId={detailsEnvironmentId}
      threadId={detailsThreadId}
      projectId={detailsProjectId}
      worktreePath={detailsWorktreePath}
      isServerThread={isServerThread}
      {...(draftId ? { draftId } : {})}
      composerDraftTarget={composerDraftTarget}
      activeProjectName={activeProject?.title}
      activeProjectScripts={activeProject ? activeProjectScripts : undefined}
      preferredScriptId={
        activeProject ? (lastInvokedScriptByProjectId[activeProject.id] ?? null) : null
      }
      keybindings={keybindings}
      availableEditors={availableEditors}
      showOpenInPicker={showOpenInPicker}
      openInShortcutEnabled={
        !(
          rightPanelOpen &&
          renderedRightPanelSurface?.kind === "file" &&
          renderedRightPanelSurface.attachment === undefined
        )
      }
      gitCwd={gitCwd}
      workspaceMutationId={workspaceRevision.revision}
      isGitRepo={isGitRepo}
      offersWorkspaceModes={workspaceModesOffered}
      envLocked={workspaceLocked}
      availableEnvironments={logicalProjectEnvironments}
      autoEnvironmentLabel={autoEnvironmentLabel}
      onAutoEnvironment={
        draftId &&
        !workspaceLocked &&
        canAutoBalanceEnvironments &&
        loadBalancingSettings.loadBalancingEnabled
          ? onAutoEnvironmentStable
          : undefined
      }
      {...(canChangeEnvironment ? { onEnvironmentChange: onEnvironmentChangeStable } : {})}
      onEnvModeChange={onEnvModeChangeStable}
      envMode={envMode}
      {...(canOverrideServerThreadEnvMode
        ? {
            activeThreadBranchOverride: activeThreadBranch,
            onActiveThreadBranchOverrideChange: setPendingServerThreadBranch,
          }
        : {})}
      startFromOrigin={startFromOrigin}
      onStartFromOriginChange={onStartFromOriginChange}
      {...(canCheckoutPullRequestIntoThread
        ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
        : {})}
      onComposerFocusRequest={scheduleComposerFocusStable}
      {...(isGitRepo ? { onOpenChanges: openChangesFromThreadPanelStable } : {})}
      onRunProjectScript={runProjectScriptStable}
      onAddProjectScript={saveProjectScriptStable}
      onUpdateProjectScript={updateProjectScriptStable}
      onDeleteProjectScript={deleteProjectScriptStable}
      usage={{
        providerInstanceId: activeProviderInstanceId,
        model: activeUsageModel,
        providers: providerStatuses,
        sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,
        contextWindow: activeContextWindow,
      }}
      taskList={detailsTaskList}
      belowCard={belowCard}
      belowCardExpanded={belowCardExpanded}
    />
  );

  const backgroundRail = hideBackgroundRelayTurns ? (
    <BackgroundRelayRail
      key={activeThreadKey}
      environmentId={activeThread.environmentId}
      activeThreadId={activeThread.id}
      snapshot={guaguaWorkflowsLive.data}
      snapshotSummary={guaguaSnapshotSummary}
      timestampFormat={timestampFormat}
      focus="inbox"
      {...(managerTasks && managerRelay && attention
        ? {
            model: managerRelay,
            renderActivity: (inbox, relay, radar) => (
              <GuaguaActivity
                key={activeThreadKey}
                tasks={managerTasks}
                focusManager={() => {
                  setActivityOpen(false);
                  scheduleComposerFocusStable();
                }}
                attention={attention}
                visible={activityOpen}
                onBringToChat={bringGuaguaCardToChatStable}
                open={onOpenRelatedThreadStable}
                toggle={toggleBackgroundRelayInlineCollapsedStable}
                threadRef={routeThreadRef}
                inbox={inbox}
                radar={radar}
                relay={relay}
              />
            ),
          }
        : { renderLayout: renderThreadDetailsPanel })}
      mode="inline"
      collapsed={managerTasks ? false : backgroundRelayCollapsed}
      canAnswer={canAnswerGuaguaWorkflow && isServerThread}
      canCancelWorkflow={canCancelGuaguaWorkflow && isServerThread}
      onToggleCollapsed={toggleBackgroundRelayInlineCollapsedStable}
      onAnswerQuestion={answerGuaguaQuestionStable}
      onCancelWorkflowRun={cancelGuaguaWorkflowRunStable}
      onBringToChat={bringGuaguaCardToChatStable}
      onOpenThread={onOpenRelatedThreadStable}
    />
  ) : null;
  const content = (
    <div
      ref={setWorkspaceLayoutElement}
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
    >
      {rightPanelControlsAtRoot && !embedded ? panelLayoutControls : null}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-col overflow-x-hidden",
          rightPanelMaximized ? "w-0 flex-none" : "flex-1",
        )}
        data-chat-column-maximized-away={rightPanelMaximized ? "true" : "false"}
        data-chat-column
        style={
          {
            "--chat-header-height": embedded ? "0px" : "var(--workspace-topbar-height)",
          } as CSSProperties
        }
        inert={rightPanelMaximized}
        onMouseUp={preventMiddleClickPasteOutsideEditable}
      >
        {embedded ? null : (
          <header
            ref={threadPanelPopoverAnchorRef}
            data-chat-header
            className={cn(
              "relative bg-background [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
              isElectron
                ? cn(
                    "drag-region flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center px-3 sm:px-5",
                    reserveTitleBarControlInset &&
                      !inlineRightPanelOwnsTitleBar &&
                      "wco:pr-(--workspace-native-controls-inset)",
                  )
                : "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            )}
          >
            {isElectron && rightPanelControlsAtRoot ? (
              <span
                aria-hidden
                className="pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] h-[var(--workspace-topbar-height)] w-28 [-webkit-app-region:no-drag]"
              />
            ) : null}
            {!rightPanelControlsAtRoot && !rightPanelControlsInPanel ? panelLayoutControls : null}
            {inlineRightPanelOwnsTitleBar ? threadPanelHeaderControl : null}
            <ChatHeader
              activeThreadEnvironmentId={activeThread.environmentId}
              activeThreadId={activeThread.id}
              isServerThread={isServerThread}
              isGuaguaManager={hideBackgroundRelayTurns}
              activeThreadTitle={activeThread.title}
              activeThreadLinkOrigin={
                activeThreadShell?.linkOrigin == null
                  ? null
                  : (delegatedFromEnvironment?.label ?? activeThreadShell.linkOrigin.label)
              }
              activeProject={activeProject ?? null}
              parentThreadLink={headerParentThreadLink}
              onOpenThread={onOpenRelatedThreadStable}
              rightPanelOpen={inlineRightPanelOwnsTitleBar}
              // A pop-out is pinned to its thread, so its project is a label there.
              {...(poppedOut ? {} : { onNewThreadInProject: handleNewThreadInActiveProjectStable })}
              {...(activeDraftLogicalProjectKey
                ? { onOpenProjectSettings: handleOpenDraftProjectSettingsStable }
                : {})}
              {...(threadFindEnabled ? { onFindInThread: openThreadFindStable } : {})}
            />
          </header>
        )}

        <div
          data-manager-chat={hideBackgroundRelayTurns ? "" : undefined}
          style={
            managerTasks
              ? ({ "--manager-composer-height": composerReservedHeight + "px" } as CSSProperties)
              : undefined
          }
          className="relative flex min-h-0 min-w-0 flex-1"
        >
          <ThreadFindCanvas
            findOptions={{
              skills: timelineSkills,
              progressive: serverConfig?.threadFindProgressive === true,
              serverSkills: serverConfig?.threadFindServerSkills === true,
              providerInstanceId: activeProviderInstanceId,
              thread: activeThreadRef,
              enabled: threadFindEnabled,
            }}
            store={chatCanvasStore}
            rightPanelOpen={rightPanelOpen}
            threadRef={managerTasks ? null : detailsCardThread}
            popoverDetails={managerTasks !== undefined}
            preview={canvasPreview}
            detailsCardTopInset={isThreadFindActive ? THREAD_FIND_BAR_RESERVED_HEIGHT : 0}
            composerOverlayElement={isDraftHeroState ? null : composerOverlayElement}
            data-chat-workspace-drop-target="true"
            onDragEnter={workspaceFileDropHandlers.onDragEnter}
            onDragOver={workspaceFileDropHandlers.onDragOver}
            onDragLeave={workspaceFileDropHandlers.onDragLeave}
            onDrop={workspaceFileDropHandlers.onDrop}
          >
            <ThreadFind stepRef={findStepRef} onClose={focusComposerStable} />
            {isWorkspaceFileDragActive ? <WorkspaceFileDropOverlay /> : null}
            <ChatBannerLane
              environmentId={activeThread.environmentId}
              providerStatus={visibleProviderStatus}
              providerStatusDismissalKey={providerStatusDismissalKey}
              onOpenProviderSetup={openProviderSetupStable}
              threadId={activeThread.id}
              threadError={
                workspaceError && threadErrorIsServerRuntimeError ? null : timelineThreadError
              }
              threadErrorClass={
                threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorClass ?? null) : null
              }
              threadErrorCode={
                threadErrorIsServerRuntimeError ? (serverRuntime?.lastErrorCode ?? null) : null
              }
              threadErrorBannerKey={threadErrorBannerKey}
              setThreadError={setThreadError}
              setThreadErrorBannerDismissTick={setThreadErrorBannerDismissTick}
            />
            <div
              {...conversationArea}
              className="relative flex min-h-0 flex-1 flex-col bg-background"
            >
              <WorkspaceMutationIdContext value={workspaceMutationId}>
                <ThreadTimeline
                  turnNavigationRef={turnNavigationRef}
                  pendingApprovals={pendingApprovals}
                  heldApprovalRequestIds={heldApprovalRequestIds}
                  respondingRequestIds={respondingRequestIds}
                  onRespondToApproval={onRespondToApprovalStable}
                  canOperateThread={canOperateThread}
                  threadDetailRef={routeThreadDetailRef}
                  entriesInput={timelineEntriesInput}
                  draftEntries={isServerThread ? null : draftTimelineEntries}
                  activeThreadKey={activeThreadKey}
                  syncing={threadSyncPhase !== null}
                  detailLoading={threadDetailLoading}
                  citationRequest={citationRequest}
                  citationHistory={citationHistory}
                  onCiteAssistantText={citeAssistantTextStable}
                  getShortcutContext={getShortcutContextStable}
                  {...(sideChat.available && sideChatDisabledReason === null
                    ? { onAskAssistantTextInSideChat: askInSideChatStable }
                    : {})}
                  onReplyToResponse={replyToResponseStable}
                  {...(activeProject && !runsOutsideHostCheckout
                    ? { onRunShellCommand: parentPanel?.runShellCommand ?? runShellCommandStable }
                    : {})}
                  isWorking={
                    isWorking ||
                    // What you just sent is being answered, even before the server says so.
                    (hideBackgroundRelayTurns &&
                      !activeEnvironmentUnavailable &&
                      optimisticUserMessages.length > 0)
                  }
                  runlessWorkActive={runlessWorkStartedAt !== null}
                  isCompacting={isCompacting}
                  awaitingUser={
                    activePendingApproval !== null
                      ? "approval"
                      : activePendingUserInput !== null ||
                          // A secret request has no runtime request; the shell carries it.
                          activeThreadShell?.hasPendingUserInput === true
                        ? "input"
                        : null
                  }
                  awaitingRequestId={
                    activePendingApproval?.requestId ?? activePendingUserInput?.requestId ?? null
                  }
                  activeTurnStartedAt={activeWorkStartedAt}
                  providerStartingLabel={
                    providerStartingRun?.providerStartingLabelMsg
                      ? messages(providerStartingRun.providerStartingLabelMsg)
                      : null
                  }
                  providerStarting={
                    providerStartingRun?.providerStartingLabelMsg
                      ? (providerStartingRun.providerStarting ?? null)
                      : null
                  }
                  worktreeSetup={worktreeSetup}
                  onCancelWorktreeSetup={onCancelWorktreeSetupStable}
                  retryableWorkspacePreparationRunIds={retryableWorkspacePreparationRunIds}
                  onRetryWorkspacePreparation={onRetryWorkspacePreparationStable}
                  {...(draftId
                    ? { onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocallyStable }
                    : {})}
                  {...(onOpenWorktreeSetupTerminal ? { onOpenWorktreeSetupTerminal } : {})}
                  onInterrupt={onInterruptStable}
                  isPreparingWorktree={isPreparingWorktree}
                  footer={timelineFooter}
                  footerStatus={
                    shownThreadSyncPhase === null ? null : (
                      <ThreadSyncStatus phase={shownThreadSyncPhase} />
                    )
                  }
                  listRef={legendListRef}
                  runs={serverProjection?.runs ?? []}
                  latestRun={activeActivityRun}
                  announcedRun={announcedRun(activeActivityRun, serverProjection?.runs ?? [])}
                  detailBehindShell={isDetailBehindShell(
                    activeLatestRun,
                    activeThreadShell?.latestRun ?? null,
                  )}
                  runningRunId={activeRunningTurnId}
                  turnDiffSummaries={turnDiffSummaries}
                  activeThreadEnvironmentId={
                    displayedThreadRef?.environmentId ?? activeThread.environmentId
                  }
                  routeThreadKey={displayedTimelineKey}
                  displayThreadKey={displayedTimelineKey}
                  announceTurnStatus={!isProviderSubagent}
                  onOpenToolDiff={parentPanel?.openToolDiff ?? onOpenToolDiffStable}
                  // A fork would promote the side chat.
                  {...(embedded ? {} : { onForkFromRun: onForkFromRunStable })}
                  onOpenThread={onOpenRelatedThreadStable}
                  subagentRequests={subagentRequests}
                  parentThreadLink={parentThreadLink}
                  workflowOpening={workflowOpening}
                  supportsConversationRollback={supportsConversationRollback}
                  threadStartCheckpointAvailable={threadStartCheckpointAvailable}
                  availableRevertTurnCounts={availableRevertTurnCounts}
                  onRevertToTurnCount={onRevertTimelineTurnStable}
                  onUseArtifactTemplate={insertArtifactTemplateStable}
                  managerQueueActions={managerQueueActions}
                  onSendAppMessage={sendAppMessageStable}
                  isRevertingCheckpoint={isRevertingCheckpoint}
                  onImageExpand={onExpandTimelineImageStable}
                  onFileOpen={openFileAttachmentStable}
                  onFileDownload={downloadFileAttachmentStable}
                  markdownCwd={gitCwd ?? undefined}
                  resolvedTheme={resolvedTheme}
                  timestampFormat={timestampFormat}
                  workspaceRoot={activeWorkspaceRoot}
                  skills={timelineSkills}
                  anchorMessageId={timelineAnchorMessageId}
                  onAnchorReady={onTimelineAnchorReadyStable}
                  onAnchorSizeChanged={onTimelineAnchorSizeChangedStable}
                  contentInsetEndAdjustment={composerTimelineInset}
                  liveFollowEnabled={timelineLiveFollowEnabled}
                  onIsAtEndChange={onIsAtEndChangeStable}
                  onViewportAttach={attachTimelineViewport}
                  onFooterGrow={onTimelineFooterGrowStable}
                  hideEmptyPlaceholder={isDraftHeroState || threadDetailLoading}
                  emptyPlaceholderInset={composerReservedHeight}
                  topFadeEnabled={!hasTimelineTopBanner}
                  hideBackgroundRelayTurns={hideBackgroundRelayTurns}
                  coveredBackgroundSenderCutoffs={coveredBackgroundSenderCutoffs}
                  managerTasks={receiptTasks?.length ? receiptTasks : managerTasks}
                  hideMinimap={hideBackgroundRelayTurns}
                  {...(threadHistoryControls === undefined
                    ? {}
                    : { historyControls: threadHistoryControls })}
                />
              </WorkspaceMutationIdContext>

              {showScrollToBottom && !isThreadFindActive && (
                <ScrollToEndButton
                  bottom={scrollToEndClearance + 4}
                  summary={scrollToEndSummary}
                  onScrollToEnd={() => scrollToEnd(true)}
                />
              )}
            </div>

            <div
              {...workspaceAreaProps(
                "composer",
                2,
                showProviderSubagentBar ? "Subagent" : undefined,
              )}
              ref={(overlay: HTMLDivElement | null) => {
                setComposerOverlayElement(overlay);
                attachFollowComposerOverlay(overlay);
              }}
              inert={isRevertingCheckpoint}
              data-chat-composer-overlay="true"
              className={
                isDraftHeroState
                  ? "pointer-events-none absolute inset-0 z-20 flex flex-col before:basis-[max(0px,calc(50%-5rem))] *:shrink-0 [@media(max-height:34rem)]:before:basis-[max(0px,calc(100%-12rem))]"
                  : "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2"
              }
            >
              <div ref={draftHeroTransitionGroupRef} className="chat-composer-lane w-full">
                <div
                  data-chat-composer-stack="true"
                  className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
                >
                  {isDraftHeroState ? (
                    <div className="absolute inset-x-0 bottom-full">
                      <div
                        // The dictation level pill floats in the same spot, so the headline steps up for it.
                        className="pb-4 group-has-data-[composer-shoulder-tab]/composer-stack:pb-0 group-has-data-[chat-composer-dictation-pill]/composer-stack:pb-14"
                        style={
                          forceExpandedMobileComposer
                            ? { viewTransitionName: MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME }
                            : undefined
                        }
                      >
                        <DraftHeroHeadline
                          draftId={draftId}
                          activeProjectRef={activeProjectRef}
                          activeProjectTitle={activeProject?.title ?? null}
                        />
                      </div>
                    </div>
                  ) : null}
                  <div
                    ref={draftHeroComposerAnchorRef}
                    className="relative z-10"
                    style={
                      forceExpandedMobileComposer
                        ? { viewTransitionName: MOBILE_COMPOSER_VIEW_TRANSITION_NAME }
                        : undefined
                    }
                  >
                    <ChildThreadApprovals threadRef={activeThreadRef} />
                    {composerTaskProgress !== null && (
                      <ComposerTaskProgress key={routeThreadKey} progress={composerTaskProgress} />
                    )}
                    <div className="relative">
                      <ComposerSurface.Shell contextRow={showComposerContextStrip}>
                        <ComposerSurface.Host
                          inert={queuedRunEdit.isSaving}
                          aria-busy={queuedRunEdit.isSaving}
                        >
                          <div className="relative z-10">
                            {showProviderSubagentBar ? (
                              <ProviderSubagentBar
                                provider={selectedProviderEntry ?? null}
                                showInstanceBadge={
                                  selectedProviderEntry !== undefined &&
                                  shouldShowInstanceBadge(
                                    selectedProviderEntry,
                                    providerInstanceEntries,
                                  )
                                }
                                modelLabel={providerSubagentModelLabel}
                                effortLabel={providerSubagentEffortLabel}
                                status={providerSubagentStatus}
                                onOpenParent={parentThreadLink?.open ?? null}
                                actions={
                                  selectedProviderEntry?.driverKind === "antigravity" ? (
                                    <NativeChildWorkDialog
                                      environmentId={environmentId}
                                      threadId={threadId}
                                    />
                                  ) : null
                                }
                              />
                            ) : null}
                            {!composerMounted ? null : (
                              <ChatComposer
                                canOperateThread={canOperateThread}
                                reportedModelSelection={reportedModelSelection}
                                multipleModelSelections={multipleModelSelections}
                                supportsMultipleModels={
                                  serverConfig?.environment.capabilities
                                    .requiredWorktreeBootstrap === true
                                }
                                onMultipleModelSelectionsChange={setMultipleModelSelectionsStable}
                                composerRef={composerRef}
                                composerDraftTarget={composerDraftTarget}
                                environmentId={environmentId}
                                attachmentUploadsCapabilityKnown={attachmentUploadsCapabilityKnown}
                                supportsAttachmentUploads={supportsAttachmentUploads}
                                supportsQuestionAttachments={supportsQuestionAttachments}
                                maxFileAttachmentBytes={maxFileAttachmentBytes}
                                routeKind={routeKind}
                                routeThreadRef={routeThreadRef}
                                draftId={draftId}
                                activeThreadId={activeThreadId}
                                activeThread={activeThread}
                                activeThreadRuns={serverProjection?.runs ?? EMPTY_RUNS}
                                readPromptHistory={readPromptHistoryStable}
                                forceExpandedOnMobile={
                                  forceExpandedMobileComposer && isDraftHeroState
                                }
                                projectSelectionRequired={
                                  isLocalDraftThread && activeProject === null
                                }
                                phase={phase}
                                canSteer={canSteer}
                                canInterrupt={canInterruptRunningThread}
                                isSendBusy={
                                  (isSendBusy &&
                                    !sendQueuesBehindSetup &&
                                    !hideBackgroundRelayTurns) ||
                                  (setupQueueSendThreadKey !== null &&
                                    setupQueueSendThreadKey === activeThreadKey) ||
                                  queuedRunEdit.isSaving ||
                                  isResuming
                                }
                                canResume={canResume && missingWorkspace === null}
                                isRevertingCheckpoint={isRevertingCheckpoint}
                                sendDisabledReason={composerSendDisabledReason}
                                isPreparingWorktree={isPreparingWorktree && !sendQueuesBehindSetup}
                                scrollToEndShown={showScrollToBottom && !isThreadFindActive}
                                bannerItems={
                                  isDraftHeroState || composerBannerItems.length === 0
                                    ? EMPTY_COMPOSER_BANNER_ITEMS
                                    : composerBannerItems
                                }
                                isGuaguaManager={hideBackgroundRelayTurns}
                                onSendQuickReport={
                                  isIdentifiedManager ? onComposerQuickReportStable : undefined
                                }
                                isQuickReportBusy={
                                  isQuickReportSending ||
                                  hasUnackedQuickReport ||
                                  hasQueuedQuickReport
                                }
                                isQuickReportBlocked={hasPendingQuickReportRequest}
                                managerSteering={managerSteering}
                                hasGuaguaCardQuote={quotedGuaguaCard !== null}
                                resumeCompactionTokens={resumeCompactionTokens}
                                keepFullHistory={keepFullHistory}
                                onToggleKeepFullHistory={toggleKeepFullHistoryStable}
                                sideChatAvailable={sideChat.available}
                                sideChatDisabledReason={sideChatDisabledReason}
                                onForkLatest={onForkLatest}
                                onFreshSession={
                                  freshSessionCommandAvailable ? armFreshSessionStable : undefined
                                }
                                onUsageLimitsCommand={
                                  usageLimitsOffered && usageLimitsKey !== null
                                    ? openUsageLimits
                                    : undefined
                                }
                                environmentUnavailable={activeEnvironmentUnavailableState}
                                activePendingApproval={activePendingApproval}
                                pendingApprovals={pendingApprovals}
                                onHeldRequestIdsChange={onHeldRequestIdsChange}
                                pendingUserInputs={pendingUserInputs}
                                activePendingIsResponding={activePendingIsResponding}
                                respondingRequestIds={respondingRequestIds}
                                runtimeMode={runtimeMode}
                                defaultRuntimeMode={defaultRuntimeMode}
                                lockedProvider={modelPickerLockedProvider}
                                providerStatuses={providerStatuses as ServerProvider[]}
                                providerCatalogKnown={serverConfig !== null}
                                activeProjectDefaultModelSelection={
                                  activeProjectDefaultModelSelection
                                }
                                activeThreadModelSelection={composerThreadModelSelection}
                                activeProjectId={activeProject?.id ?? null}
                                projectName={activeProject?.title}
                                compactThreadUnavailable={compactThreadUnavailable}
                                compactDisabled={compactDisabled}
                                resolvedTheme={resolvedTheme}
                                settings={settings}
                                keybindings={keybindings}
                                getShortcutContext={getShortcutContextStable}
                                terminalOpen={Boolean(terminalUiState.terminalOpen)}
                                gitCwd={gitCwd}
                                pullRequestProjectId={
                                  supportsPullRequests ? (activeProject?.id ?? null) : null
                                }
                                pullRequestRepository={
                                  supportsPullRequests ? activeProjectRepository : null
                                }
                                threadPullRequests={
                                  (activeThreadShell ?? activeThread)?.pullRequests
                                }
                                onComposerOverlayHeightChange={publishComposerOverlayHeightStable}
                                permissionsShownInStrip={
                                  showComposerContextStrip && !isServerThread
                                }
                                promptRef={promptRef}
                                composerImagesRef={composerImagesRef}
                                composerFilesRef={composerFilesRef}
                                composerTerminalContextsRef={composerTerminalContextsRef}
                                onPageScrollKeyDown={onComposerPageScrollKeyDownStable}
                                onPageScrollKeyUp={onComposerPageScrollKeyUpStable}
                                onPageScrollRelease={onComposerPageScrollReleaseStable}
                                onCompactContext={onComposerCompactContextStable}
                                onSend={onComposerSendStable}
                                onSteerNextQueuedMessage={steerNextQueuedMessageStable}
                                captureDetachedSend={captureDetachedSend}
                                onResume={onComposerResumeStable}
                                onInterrupt={onInterruptStable}
                                onSelectActivePendingUserInputOption={
                                  onSelectActivePendingUserInputOptionStable
                                }
                                onAdvanceActivePendingUserInput={
                                  onAdvanceActivePendingUserInputStable
                                }
                                onDismissActivePendingUserInput={onDismissUserInputStable}
                                onPreviousActivePendingUserInputQuestion={
                                  onPreviousActivePendingUserInputQuestionStable
                                }
                                onChangeActivePendingUserInputCustomAnswer={
                                  onChangeActivePendingUserInputCustomAnswer
                                }
                                onProviderModelSelect={onProviderModelSelectStable}
                                onOpenProviderSetup={openProviderSetupStable}
                                getModelDisabledReason={getModelDisabledReason}
                                handleRuntimeModeChange={handleRuntimeModeChangeStable}
                                focusComposer={focusComposerStable}
                                scheduleComposerFocus={scheduleComposerFocusStable}
                                setThreadError={setThreadError}
                                onExpandImage={onExpandDraftImage}
                                onFileOpen={openFileAttachmentStable}
                                editingQueuedAttachments={queuedRunEdit.editingAttachments}
                                removedEditingQueuedAttachments={
                                  queuedRunEdit.removedEditingAttachments
                                }
                                onRemoveEditingQueuedAttachment={
                                  queuedRunEdit.removeEditingAttachment
                                }
                                onRestoreEditingQueuedAttachment={
                                  queuedRunEdit.restoreEditingAttachment
                                }
                                canMoveEditingQueuedMessageToStash={
                                  queuedRunEdit.canMoveEditToStash
                                }
                                onMoveEditingQueuedMessageToStash={queuedRunEdit.removeEditedRun}
                              />
                            )}
                          </div>
                        </ComposerSurface.Host>
                        <div className="min-h-0">
                          <div
                            data-terminal-open={terminalUiState.terminalOpen ? "true" : undefined}
                            className="relative z-0"
                          >
                            {showComposerContextStrip && !hideBackgroundRelayTurns && (
                              <div className="pointer-events-auto">
                                <BranchToolbar
                                  forceNewWorktree={multipleModelSelections !== null}
                                  ref={branchToolbarRef}
                                  environmentId={activeThread.environmentId}
                                  threadId={activeThread.id}
                                  projectId={activeThread.projectId}
                                  worktreePath={activeThread.worktreePath}
                                  isServerThread={isServerThread}
                                  showGitControls={workspaceModesOffered}
                                  showBranchControls={isGitRepo}
                                  {...(routeKind === "draft" && draftId ? { draftId } : {})}
                                  onEnvModeChange={onEnvModeChangeStable}
                                  startFromOrigin={startFromOrigin}
                                  onStartFromOriginChange={onStartFromOriginChange}
                                  envMode={envMode}
                                  {...(canOverrideServerThreadEnvMode
                                    ? {
                                        activeThreadBranchOverride: activeThreadBranch,
                                        onActiveThreadBranchOverrideChange:
                                          setPendingServerThreadBranch,
                                      }
                                    : {})}
                                  envLocked={workspaceLocked}
                                  machineLocked={machineLocked}
                                  onComposerFocusRequest={scheduleComposerFocusStable}
                                  {...(canCheckoutPullRequestIntoThread
                                    ? { onCheckoutPullRequestRequest: openPullRequestDialogStable }
                                    : {})}
                                  {...(canChangeEnvironment
                                    ? { onEnvironmentChange: onEnvironmentChangeStable }
                                    : {})}
                                  autoEnvironmentLabel={autoEnvironmentLabel}
                                  onAutoEnvironment={
                                    draftId &&
                                    !machineLocked &&
                                    canAutoBalanceEnvironments &&
                                    loadBalancingSettings.loadBalancingEnabled
                                      ? onAutoEnvironmentStable
                                      : undefined
                                  }
                                  availableEnvironments={logicalProjectEnvironments}
                                  {...(isServerThread
                                    ? {}
                                    : {
                                        trailing: (
                                          <ComposerContextPermissions
                                            environmentId={environmentId}
                                            runtimeMode={runtimeMode}
                                            supportedRuntimeModes={draftSupportedRuntimeModes(
                                              activeProviderStatus?.supportedRuntimeModes,
                                              multipleModelSelections,
                                              providerStatuses,
                                            )}
                                            instanceId={draftRuntimeModeLimitsInstance(
                                              activeProviderStatus?.instanceId,
                                              multipleModelSelections,
                                            )}
                                            cwd={gitCwd}
                                            onRuntimeModeChange={handleRuntimeModeChangeStable}
                                          />
                                        ),
                                      })}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      </ComposerSurface.Shell>
                      {isDraftHeroState &&
                      (showDraftStarterChips || composerBannerItems.length > 0) ? (
                        // Out of flow, like the headline, so notices or starter chips never move the centered composer.
                        // Short windows keep them in flow so they can use the space above.
                        <div className="absolute inset-x-0 top-full flex flex-col gap-3 pt-3 [@media(max-height:34rem)]:static">
                          {showDraftStarterChips ? (
                            <DraftStarterChips onSelectPrompt={onSelectStarterPromptStable} />
                          ) : null}
                          {composerBannerItems.length > 0 ? (
                            <ComposerBannerStack items={composerBannerItems} detached />
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    <div
                      aria-hidden
                      className="h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
                    />
                  </div>
                </div>
              </div>
            </div>

            {canOperatePreview && activeThreadRef && activeEnvironmentServerBrowser ? (
              <PreviewSessionSync threadRef={activeThreadRef} />
            ) : null}
            {activeThreadRef && shownPreviewMiniPlayer && !embedded ? (
              <ThreadPreviewMiniPlayerHost
                key={`${activeThreadKey}:${previewMiniPlayerSourceKey(shownPreviewMiniPlayer.source)}`}
                threadRef={activeThreadRef}
                miniPlayer={shownPreviewMiniPlayer}
              />
            ) : null}

            {embedded ? null : (
              <>
                <BranchRestoreConfirmHost
                  threadKey={activeThreadKey}
                  threadBranch={localCheckoutBranchMismatch?.threadBranch ?? ""}
                  canWriteSourceControl={canWriteSourceControl}
                  onConfirm={handleSwitchCheckoutToThreadStable}
                />

                {backgroundRail && !managerTasks
                  ? backgroundRail
                  : renderThreadDetailsPanel(null, false)}

                {hideBackgroundRelayTurns && guaguaDetailsPopoverOpen ? (
                  <GuaguaDetailsPopover
                    tasks={receiptTasks}
                    key={`${activeThreadKey}:details`}
                    primaryEnvironmentId={activeThread.environmentId}
                    primaryThreadId={activeThread.id}
                    timestampFormat={timestampFormat}
                    previewBrand={guaguaAvatarPreviewBrand}
                    onOpenThread={onOpenRelatedThreadStable}
                    onClose={closeGuaguaDetailsPopoverStable}
                  />
                ) : null}

                <PullRequestThreadDialogHost
                  threadKey={activeThreadKey}
                  environmentId={detailsEnvironmentId}
                  threadId={detailsThreadId}
                  cwd={activeProject?.workspaceRoot ?? null}
                  onPrepared={handlePreparedPullRequestThreadStable}
                />
              </>
            )}
          </ThreadFindCanvas>
          {managerTasks ? backgroundRail : null}
        </div>

        {embedded ? null : (
          <ChatTerminalDrawers
            activeThreadKey={activeThreadKey}
            activeTerminalOpen={Boolean(terminalUiState.terminalOpen)}
            composerHeight={composerReservedHeight}
            launchContext={activeTerminalLaunchContext ?? null}
            onTerminalOpenChange={setTerminalOpenStable}
            toggleShortcutLabel={toggleTerminalShortcutLabel ?? undefined}
            splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
            splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
            newShortcutLabel={newTerminalShortcutLabel ?? undefined}
            closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
            keybindings={keybindings}
            onAddTerminalContext={addTerminalContextToDraftStable}
          />
        )}
        {activeThreadRef && !embedded ? (
          <RightPanelTerminalReconciler threadRef={activeThreadRef} />
        ) : null}
      </div>

      {rightPanelPresent && activeThreadRef && !embedded ? (
        <ChatRightPanel
          ref={rightPanelTabsRef}
          threadRef={activeThreadRef}
          sheet={shouldUsePlanSidebarSheet}
          workspaceLayoutElement={workspaceLayoutElement}
          // `undefined` selects the hook's single app-wide key.
          widthStorageKey={
            settings.sharedPanelWidth ? undefined : `t3code:preview-panel-width:${activeThreadKey}`
          }
          sheetAnimationDurationMs={panelAnimationsActive ? panelAnimationDurationMs : 0}
          onCloseSheet={closePreviewPanelStable}
          open={rightPanelOpen}
          keybindings={keybindings}
          getShortcutContext={getShortcutContextStable}
          maximized={rightPanelMaximized}
          layoutControls={
            rightPanelOpen ? (
              <div className="mr-px flex items-center gap-1">
                <RightPanelMaximizeControl
                  maximized={rightPanelMaximized}
                  onToggle={toggleRightPanelMaximizedStable}
                  shortcutLabel={rightPanelMaximizeShortcutLabel}
                />
                {panelToggleControls}
              </div>
            ) : null
          }
          surfaces={renderedRightPanelSurfaces}
          selectionScope={activeThreadKey}
          environmentId={activeThreadRef.environmentId}
          activeSurfaceId={renderedRightPanelSurface?.id ?? null}
          pendingSurfaceIds={pendingFileSurfaceIds}
          terminalLabelsById={activeTerminalLabelsById}
          onActivate={activateRightPanelSurfaceStable}
          onKeepFile={keepFileSurfaceStable}
          onCloseSurface={closeRightPanelSurfaceStable}
          onCloseSelectedSurfaces={closeSelectedRightPanelSurfaces}
          onOpenInMainView={openSurfaceInMainView}
          onRenameDevice={(surfaceId, title) => {
            if (activeThreadRef)
              useRightPanelStore
                .getState()
                .renameDevice(
                  activeThreadRef,
                  surfaceId,
                  title,
                  messages(msg({ context: "a simulator or emulator" })`Device`),
                );
          }}
          onCloseOtherSurfaces={closeOtherRightPanelSurfacesStable}
          onCloseSurfacesToRight={closeRightPanelSurfacesToRightStable}
          onCloseAllSurfaces={closeAllRightPanelSurfacesStable}
          onMoveSurfaces={moveRightPanelSurfacesStable}
          onCopyFilePath={copyRightPanelFilePathStable}
          onAddBrowser={() => createBrowserSurface()}
          onAddBrowserInProfile={createBrowserSurfaceStable}
          onDuplicateBrowser={duplicateBrowserSurfaceStable}
          onAddTerminal={addTerminalSurfaceStable}
          onAddDiff={addDiffSurfaceStable}
          onAddFiles={managerMode ? undefined : addFilesSurfaceStable}
          onAddPullRequest={addPullRequestSurfaceStable}
          onAddPullRequests={addPullRequestsSurfaceStable}
          onAddDevice={addDeviceSurfaceStable}
          onAddSubagents={isServerThread ? addSubagentsSurfaceStable : undefined}
          onAddSideChat={sideChatsOffered ? openSideChatStable : undefined}
          browserAvailable={canOperatePreview && browserAvailable}
          terminalAvailable={activeProject !== null && canOperateTerminal}
          diffAvailable={diffAvailable}
          filesAvailable={!managerMode && activeProject !== null}
          pullRequestAvailable={pullRequestSurfaceAvailable}
          pullRequestsAvailable={linkedItemsSurfaceAvailable}
          deviceAvailable={false}
          subagentsAvailable={subagentsSurfaceAvailable}
          subagentsStatus={subagentsTabStatus}
          sideChatAvailable={sideChat.available}
          sideChatDisabledReason={sideChatDisabledReason}
        >
          {rightPanelContent}
        </ChatRightPanel>
      ) : null}

      <RevertConfirmHost
        threadKey={routeThreadKey}
        environmentId={environmentId}
        taskFolderPath={activeThreadWorktreePath}
        projection={checkpoints && checkpointScopes ? { checkpoints, checkpointScopes } : null}
        worktreePath={activeThread?.worktreePath ?? null}
        onConfirm={onConfirmRevertStable}
      />
      {embedded ? null : <LinkPullRequestDialogHost />}
      {embedded || backgroundThread || poppedOut ? null : (
        <ThreadHandoffFollower shell={activeThreadShell} />
      )}
      <ThreadVisitWatermark threadRef={routeThreadRef} />
      <ExpandedImageDialogHost
        threadKey={routeThreadKey}
        onAttachFile={canAttachPreviewFile ? onAttachPreviewFile : undefined}
      />
    </div>
  );
  return (
    <FileMetadataThreadProvider
      threadRef={activeThreadRef}
      cwd={activeWorkspaceRoot}
      checkpoints={serverProjection?.checkpoints}
      checkpointScopes={serverProjection?.checkpointScopes}
    >
      {content}
    </FileMetadataThreadProvider>
  );
}

// Keep a standalone handoff footer stable when provider checks only change timestamps.
function usePendingHandoffRow(
  environmentId: EnvironmentId,
  providerEnvironmentId: EnvironmentId | undefined,
  cwd: string | null,
  projection: ThreadStructure | null,
  selection: ModelSelection | null | undefined,
  freshSession: boolean,
) {
  const providers = useAtomValue(
    providersIgnoringCheckedAtAtom(providerEnvironmentId ?? environmentId),
  );
  const available = providerEnvironmentId === undefined ? EMPTY_PROVIDERS : providers;
  const endpoints = resolvePendingHandoff(projection, selection, available, freshSession);
  if (endpoints === null) return null;
  return (
    <div className="chat-content-lane">
      <HandoffRow
        environmentId={environmentId}
        endpoints={endpoints}
        providers={resolveProvidersForCwd(available, cwd)}
        pending
      />
    </div>
  );
}

// Chromium on Linux pastes PRIMARY into the focused editable unless the middle mouseup is cancelled.
function preventMiddleClickPasteOutsideEditable(event: ReactMouseEvent) {
  if (event.button !== 1 || isEditableFocused(event.target)) return;
  event.preventDefault();
}

function PreviewSessionSync(props: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(props.threadRef);
  return null;
}
