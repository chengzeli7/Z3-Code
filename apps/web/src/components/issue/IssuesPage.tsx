import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { issueTrackerDetailText } from "@t3tools/client-runtime/state/issue-trackers";
import { issueEntryKey } from "@t3tools/client-runtime/state/issues";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  IssueListCursors,
  IssueState,
  IssueTrackerKind,
  ProjectId,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  FlameIcon,
  LayersIcon,
  MessageSquareIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { LinearIcon } from "~/components/Icons";
import { IssueDetailPanel } from "~/components/issue/IssueDetailPanel";
import { IssueRow, type IssueRowTarget } from "~/components/issue/IssueRow";
import {
  normalizeIssueListState,
  normalizeIssueListWho,
  writeIssueListPreferences,
  type IssueListPreferences,
  type LinearMyIssuesScope,
} from "~/components/issue/issueListPreferences";
import {
  applyLinearQuickFilters,
  buildLinearIssueThreadPrompt,
  EMPTY_LINEAR_QUICK_FILTERS,
  hasActiveLinearQuickFilters,
  indexThreadsByIssue,
  isLinearHighPriority,
  isLinearIssueStarted,
  issueThreadLookupKey,
  linearIssueListTargets,
  mergeLinearIssueAnswers,
  resolveLinearPageViewState,
  selectLinearEnvironmentCandidates,
  stepLinearSelectionIndex,
  type IssueLinkedThreadSummary,
  type LinearContinuationTarget,
  type LinearQuickFilters,
} from "~/components/issue/issuesSearch.logic";
import {
  applyOptimisticLinearStateOverrides,
  linearTeamStatesKey,
  reconcileOptimisticIssueStateOverrides,
} from "~/components/issue/linearOptimisticState.logic";
import {
  optimisticIssueStateOverridesAtom,
  useLinearTeamWorkflowStates,
  useOptimisticIssueStateChange,
} from "~/components/issue/useLinearOptimisticState";
import { LinearCreateIssueDialog } from "~/components/issue/LinearCreateIssueDialog";
import {
  issuePanelReference,
  useIssueIntentPrefetch,
} from "~/components/issue/useIssueIntentPrefetch";
import { PullRequestDetailPanel } from "~/components/pullRequest/PullRequestDetailPanel";
import { GhostBar } from "~/components/pullRequest/PullRequestGhosts";
import { PullRequestSearchInput } from "~/components/pullRequest/PullRequestListFilters";
import { PullRequestMarkdownPanelContext } from "~/components/pullRequest/PullRequestMarkdown";
import { PullRequestsUnavailableState } from "~/components/pullRequest/PullRequestsUnavailableState";
import { RightPanelTabs, type RightPanelTabsHandle } from "~/components/RightPanelTabs";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "~/components/chat/composerFocusRedirect";
import { PanelLayoutControls } from "~/components/chat/PanelLayoutControls";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarInset } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { useActiveCopyReferenceReader } from "~/hooks/useActiveCopyReferenceTarget";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { m } from "~/i18n/messages";
import { copyActiveReference } from "~/lib/copyThreadReference";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { usePanelAnimationSettings, usePanelPresence } from "~/panelAnimations";
import {
  ISSUES_PANEL_REF,
  selectActiveRightPanelSurface,
  selectSelectedRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
  type PullRequestSurface,
  type RightPanelSurface,
} from "~/rightPanelStore";
import { isRightPanelShortcutBlockedByContextMenu } from "~/shortcuts/rightPanelShortcuts";
import { useVisibleThreadShells } from "~/state/entities";
import { useEnvironments, useIssuesSupported } from "~/state/environments";
import { issueEnvironment, useIssueList } from "~/state/issues";
import { issueTrackerEnvironment } from "~/state/issueTrackers";
import { useDebouncedValue } from "~/state/queries";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

export interface IssuesSearch extends IssueListPreferences {
  readonly selectedEnvironmentId?: EnvironmentId | undefined;
  readonly selectedProjectId?: ProjectId | undefined;
  /** Part of the panel tab's identity, so a link reopens the tab a row press opened. */
  readonly selectedHost?: string | undefined;
  readonly tracker?: string | undefined;
  readonly scope?: string | undefined;
  readonly key?: string | undefined;
}

const SCOPE_TABS = [
  { value: "assigned", label: msg({ context: "linear my issues tab" })`Assigned` },
  { value: "authored", label: msg({ context: "linear my issues tab" })`Created` },
  { value: "all", label: msg({ context: "linear my issues tab" })`All mine` },
] as const satisfies ReadonlyArray<{
  readonly value: LinearMyIssuesScope;
  readonly label: string | Msg;
}>;

const FIND_BLOCKER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"], dialog[open], [data-keybinding-capture]';
const EDITABLE_TARGET_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"]';

const PAGE_SIZE = 100;
const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_ENV_SET: ReadonlySet<EnvironmentId> = new Set();
const EMPTY_RECORD = {} as const;
const EMPTY_MAP = new Map<string, string>();
const EMPTY_EXTRA_PAGES: ReadonlyMap<
  string,
  { readonly entries: ReadonlyArray<EnvironmentIssueEntry>; readonly nextCursors: IssueListCursors }
> = new Map();
const GHOST_TITLE_WIDTHS = ["w-2/5", "w-3/5", "w-1/2", "w-2/3", "w-1/3", "w-1/2", "w-3/5"];

function getShortcutContext() {
  return {
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: false,
    previewOpen: false,
    modelPickerOpen: false,
    isWeb: !isElectron,
    isDesktop: isElectron,
  };
}

function rowIdentifier(
  entry: Pick<EnvironmentIssueEntry, "environmentId" | "projectId" | "host" | "scope" | "key">,
) {
  return `${entry.environmentId}:${issueEntryKey(entry)}`;
}

interface ExtraPagesState {
  readonly scopeKey: string;
  readonly pages: ReadonlyMap<
    string,
    {
      readonly entries: ReadonlyArray<EnvironmentIssueEntry>;
      readonly nextCursors: IssueListCursors;
    }
  >;
  readonly error: string | null;
}

function LinearListGhost({ rows = 7 }: { rows?: number }) {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading Linear issues`}
      className="motion-safe:animate-skeleton space-y-3"
    >
      <div className="flex items-center gap-2 px-2 py-1">
        <GhostBar className="size-3.5 rounded-full" />
        <GhostBar className="w-16" />
        <GhostBar className="w-5" />
      </div>
      <div className="space-y-0.5">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="flex h-9 items-center gap-2.5 rounded-md px-2.5">
            <GhostBar className="size-3.5 shrink-0 rounded-full" />
            <GhostBar className="size-3.5 shrink-0 rounded-xs" />
            <GhostBar className="w-16 shrink-0" />
            <GhostBar
              className={cn("h-3.5", GHOST_TITLE_WIDTHS[index % GHOST_TITLE_WIDTHS.length])}
            />
            <span className="flex-1" />
            <GhostBar className="hidden w-14 sm:block" />
            <GhostBar className="w-10 shrink-0" />
          </div>
        ))}
      </div>
    </div>
  );
}

function QuickFilterPill({
  active,
  icon,
  label,
  count,
  onClick,
}: {
  active: boolean;
  icon?: ReactNode;
  label: string;
  count?: number | undefined;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset",
        active
          ? "border-border bg-accent text-foreground"
          : "border-border/60 bg-transparent text-muted-foreground hover:border-border hover:bg-accent/50 hover:text-foreground",
      )}
    >
      {icon}
      <span>{label}</span>
      {count !== undefined ? (
        <span
          className={cn("tabular-nums", active ? "text-foreground/75" : "text-muted-foreground/70")}
        >
          {count}
        </span>
      ) : null}
    </button>
  );
}

function LinearIssueSection({
  title,
  count,
  totalCount,
  icon,
  expanded,
  onToggle,
  loading = false,
  emptyText,
  rows,
  selectedRowKey,
  showScope,
  showProject,
  threadsByIssue,
  teamWorkflowStates,
  loadingTeamKeys,
  onLoadStates,
  onChangeState,
  onSelect,
  onIntent,
  onWorkOnIssue,
  onOpenExternal,
  moreError,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  title: string;
  count: number | null;
  totalCount?: number | null;
  icon: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  loading?: boolean;
  emptyText?: string | undefined;
  rows: ReadonlyArray<EnvironmentIssueEntry>;
  selectedRowKey: string | null;
  showScope: boolean;
  showProject: boolean;
  threadsByIssue: ReadonlyMap<string, IssueLinkedThreadSummary>;
  teamWorkflowStates: ReadonlyMap<string, ReadonlyArray<IssueState>>;
  loadingTeamKeys: ReadonlySet<string>;
  onLoadStates: (entry: EnvironmentIssueEntry) => void;
  onChangeState: (entry: EnvironmentIssueEntry, nextState: IssueState) => void;
  onSelect: (entry: IssueRowTarget) => void;
  onIntent: (entry: IssueRowTarget | null) => void;
  onWorkOnIssue: (entry: EnvironmentIssueEntry, linked: IssueLinkedThreadSummary | null) => void;
  onOpenExternal: (url: string, event: MouseEvent<HTMLElement>) => void;
  moreError?: string | null;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}) {
  const showFraction =
    count !== null && totalCount !== undefined && totalCount !== null && totalCount !== count;
  return (
    <section className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center gap-1.5 border-b border-border/40 px-2 pb-1.5 pt-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset"
      >
        {expanded ? (
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
        ) : (
          <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
        )}
        <span className="inline-flex shrink-0 items-center">{icon}</span>
        <span className="truncate">{title}</span>
        {count !== null ? (
          <span className="ml-0.5 text-xs font-normal text-muted-foreground/75 tabular-nums">
            {showFraction ? `${count} / ${totalCount}` : count}
          </span>
        ) : null}
      </button>
      {expanded ? (
        <div className="flex flex-col gap-0.5">
          {loading && rows.length === 0 ? (
            <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
              <Spinner aria-hidden />
              <T>Loading…</T>
            </div>
          ) : null}
          {!loading && rows.length === 0 && emptyText ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">{emptyText}</p>
          ) : null}
          {rows.map((row) => {
            const key = rowIdentifier(row);
            const teamKey = linearTeamStatesKey(row.environmentId, row);
            return (
              <IssueRow
                key={key}
                rowKey={key}
                entry={row}
                selected={key === selectedRowKey}
                showScope={showScope}
                showProject={showProject}
                linkedThread={threadsByIssue.get(issueThreadLookupKey(row)) ?? null}
                availableStates={teamWorkflowStates.get(teamKey)}
                loadingStates={loadingTeamKeys.has(teamKey)}
                onLoadStates={onLoadStates}
                onChangeState={onChangeState}
                onSelect={onSelect}
                onIntent={onIntent}
                onWorkOnIssue={onWorkOnIssue}
                onOpenExternal={onOpenExternal}
              />
            );
          })}
          {moreError ? <p className="px-3 py-1 text-xs text-destructive">{moreError}</p> : null}
          {hasMore && onLoadMore ? (
            <div className="px-1 pt-1">
              <Button size="sm" variant="ghost-muted" disabled={loadingMore} onClick={onLoadMore}>
                {loadingMore ? <T>Loading…</T> : moreError ? <T>Retry</T> : <T>Load more</T>}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function IssuesPage() {
  const gt = useGT();
  const resolve = useMessages();
  const registry = useContext(RegistryContext);
  const navigate = useNavigate({ from: "/issues" });
  const search = useSearch({ from: "/_chat/issues" });
  const who = normalizeIssueListWho(search.who);
  const environmentsState = useEnvironments();
  const { environments } = environmentsState;
  const issuesSupported = useIssuesSupported();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const linearConfiguredOverrides = useAtomValue(issueTrackerEnvironment.linearConfiguredOverrides);
  const optimisticStateOverrides = useAtomValue(optimisticIssueStateOverridesAtom);
  const { teamWorkflowStates, loadingTeamKeys, loadTeamStates, prewarmTeamScopes } =
    useLinearTeamWorkflowStates();
  const changeIssueState = useOptimisticIssueStateChange();
  const visibleThreads = useVisibleThreadShells();
  const newThread = useNewThreadHandler();
  const openLink = useOpenLink(null);

  const capableEnvironments = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.issues === true,
  );

  const [knownLinearEnvs, setKnownLinearEnvs] = useState<ReadonlySet<EnvironmentId>>(EMPTY_ENV_SET);
  const [knownNonLinearEnvs, setKnownNonLinearEnvs] =
    useState<ReadonlySet<EnvironmentId>>(EMPTY_ENV_SET);
  const [quickFilters, setQuickFilters] = useState<LinearQuickFilters>(EMPTY_LINEAR_QUICK_FILTERS);
  const [keyboardRowKey, setKeyboardRowKey] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const linearSelection = selectLinearEnvironmentCandidates(
    environments.map((environment) => ({
      environmentId: environment.environmentId,
      issuesSupported: environment.serverConfig?.environment.capabilities.issues === true,
      linearConfigured:
        linearConfiguredOverrides.get(environment.environmentId) ??
        environment.serverConfig?.environment.capabilities.linearConfigured,
      connectionPhase: environment.connection?.phase,
    })),
    knownLinearEnvs,
    knownNonLinearEnvs,
  );
  const queriedEnvironmentIds = linearSelection.environmentIds;

  const debouncedQuery = useDebouncedValue(search.q ?? "", 250);
  const [activeExpanded, setActiveExpanded] = useState(true);
  const [backlogExpanded, setBacklogExpanded] = useState(true);
  const [completedExpanded, setCompletedExpanded] = useState(false);

  // Lock every query to `linear.app` + personal involvement so the server skips all GitHub repos.
  const openTargets = linearIssueListTargets(queriedEnvironmentIds, {
    who,
    state: "open",
    query: debouncedQuery,
    limit: PAGE_SIZE,
  });
  // Completed issues stay collapsed by default and load lazily on first expand.
  const closedTargets = completedExpanded
    ? linearIssueListTargets(queriedEnvironmentIds, {
        who,
        state: "closed",
        query: debouncedQuery,
        limit: PAGE_SIZE,
      })
    : [];

  const openList = useIssueList(openTargets);
  const closedList = useIssueList(closedTargets);

  const openScopeKey = JSON.stringify(openTargets);
  const closedScopeKey = JSON.stringify(closedTargets);

  useLiveRefresh(
    () => {
      if (!openList.isPending) openList.reload();
      if (completedExpanded && !closedList.isPending) closedList.reload();
    },
    { key: `${openScopeKey}:${completedExpanded ? closedScopeKey : ""}` },
  );

  const [openExtra, setOpenExtra] = useState<ExtraPagesState>({
    scopeKey: openScopeKey,
    pages: EMPTY_EXTRA_PAGES,
    error: null,
  });
  const [closedExtra, setClosedExtra] = useState<ExtraPagesState>({
    scopeKey: closedScopeKey,
    pages: EMPTY_EXTRA_PAGES,
    error: null,
  });
  const [loadingMoreSection, setLoadingMoreSection] = useState<"open" | "closed" | null>(null);

  const activeOpenExtra = openExtra.scopeKey === openScopeKey ? openExtra : null;
  const activeClosedExtra = closedExtra.scopeKey === closedScopeKey ? closedExtra : null;

  const activeScopeRef = useRef({ open: openScopeKey, closed: closedScopeKey });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tracks the mounted scope keys when Load more settles.
  useLayoutEffect(() => {
    activeScopeRef.current = { open: openScopeKey, closed: closedScopeKey };
  }, [openScopeKey, closedScopeKey]);

  const loadPage = useAtomCommand(issueEnvironment.listPage, { reportFailure: false });
  const loadMoreFor = async (
    section: "open" | "closed",
    continuations: ReadonlyArray<LinearContinuationTarget>,
    scopeKey: string,
  ) => {
    if (continuations.length === 0 || loadingMoreSection !== null) return;
    setLoadingMoreSection(section);
    const results = await Promise.all(
      continuations.map(async (continuation) => {
        const result = await loadPage({
          environmentId: continuation.environmentId,
          input: { ...continuation.input, cursors: continuation.cursors },
        });
        return { continuation, result };
      }),
    );
    setLoadingMoreSection(null);
    if (activeScopeRef.current[section] !== scopeKey) return;

    const setExtra = section === "open" ? setOpenExtra : setClosedExtra;
    setExtra((current) => {
      const basePages = current.scopeKey === scopeKey ? current.pages : EMPTY_EXTRA_PAGES;
      const nextPages = new Map(basePages);
      let firstError: string | null = null;
      for (const { continuation, result } of results) {
        if (result._tag === "Failure") {
          const failure = squashAtomCommandFailure(result);
          if (firstError === null) {
            firstError =
              failure instanceof Error ? failure.message : m(msg("The next page failed."));
          }
          continue;
        }
        const previous = nextPages.get(continuation.key);
        const arrived = result.value.entries.map((entry) => ({
          ...entry,
          environmentId: continuation.environmentId,
        }));
        nextPages.set(continuation.key, {
          entries: previous ? [...previous.entries, ...arrived] : arrived,
          nextCursors: result.value.nextCursors,
        });
      }
      return { scopeKey, pages: nextPages, error: firstError };
    });
  };

  const openMerged = mergeLinearIssueAnswers(
    openTargets,
    openList.answers,
    activeOpenExtra?.pages ?? EMPTY_EXTRA_PAGES,
    debouncedQuery,
    openList.targetAnswers,
  );
  const closedMerged = mergeLinearIssueAnswers(
    closedTargets,
    closedList.answers,
    activeClosedExtra?.pages ?? EMPTY_EXTRA_PAGES,
    debouncedQuery,
    closedList.targetAnswers,
  );

  // Record which environments actually host Linear once a settled answer arrives, so subsequent
  // tab switches, searches, and lazy Completed loads skip non-Linear remote machines.
  if (!openList.isPending) {
    let linearChanged = false;
    for (const id of openMerged.linearEnvironmentIds) {
      if (!knownLinearEnvs.has(id)) {
        linearChanged = true;
        break;
      }
    }
    let nonLinearChanged = false;
    for (const id of openMerged.nonLinearEnvironmentIds) {
      if (!knownNonLinearEnvs.has(id) && !knownLinearEnvs.has(id)) {
        nonLinearChanged = true;
        break;
      }
    }
    if (linearChanged) {
      const nextLinear = new Set(knownLinearEnvs);
      for (const id of openMerged.linearEnvironmentIds) nextLinear.add(id);
      setKnownLinearEnvs(nextLinear);
    }
    if (nonLinearChanged) {
      const nextNonLinear = new Set(knownNonLinearEnvs);
      for (const id of openMerged.nonLinearEnvironmentIds) {
        if (!openMerged.linearEnvironmentIds.has(id) && !knownLinearEnvs.has(id)) {
          nextNonLinear.add(id);
        }
      }
      setKnownNonLinearEnvs(nextNonLinear);
    }
  }

  const linearTracker = openMerged.tracker ?? closedMerged.tracker;
  const viewState = resolveLinearPageViewState({
    issuesSupported,
    environmentsReady: environmentsState.isReady,
    linearTracker,
    isPending: openList.isPending,
    answersCount: openList.answers.length,
    error: openList.error,
    anyConnecting: linearSelection.anyConnecting,
    allExplicitlyUnconfigured: linearSelection.allExplicitlyUnconfigured,
  });

  const threadsByIssue = indexThreadsByIssue(visibleThreads);

  const optimisticLists = applyOptimisticLinearStateOverrides({
    active: openMerged.active,
    backlog: openMerged.backlog,
    completed: closedMerged.completed,
    overrides: optimisticStateOverrides,
  });
  const rawActiveRows = optimisticLists.active;
  const rawBacklogRows = optimisticLists.backlog;
  const rawCompletedRows = optimisticLists.completed;
  const rawOpenRows = [...rawActiveRows, ...rawBacklogRows];
  const rawAllRows = [...rawOpenRows, ...rawCompletedRows];

  const availableScopes = [...new Set(rawAllRows.map((row) => row.scope))].sort((a, b) =>
    a.localeCompare(b),
  );
  const effectiveQuickFilters: LinearQuickFilters =
    quickFilters.scope !== null &&
    !availableScopes.some((scope) => scope.toLowerCase() === quickFilters.scope!.toLowerCase())
      ? { ...quickFilters, scope: null }
      : quickFilters;
  const filtersActive = hasActiveLinearQuickFilters(effectiveQuickFilters);

  const activeRows = applyLinearQuickFilters(rawActiveRows, effectiveQuickFilters, threadsByIssue);
  const backlogRows = applyLinearQuickFilters(
    rawBacklogRows,
    effectiveQuickFilters,
    threadsByIssue,
  );
  const completedRows = applyLinearQuickFilters(
    rawCompletedRows,
    effectiveQuickFilters,
    threadsByIssue,
  );
  const visibleNavRows = [
    ...(activeExpanded ? activeRows : []),
    ...(backlogExpanded ? backlogRows : []),
    ...(completedExpanded ? completedRows : []),
  ];

  const startedCount = rawOpenRows.filter(isLinearIssueStarted).length;
  const highPriorityCount = rawOpenRows.filter((row) => isLinearHighPriority(row.priority)).length;
  const linkedCount = rawAllRows.filter((row) =>
    threadsByIssue.has(issueThreadLookupKey(row)),
  ).length;
  const showScope = availableScopes.length > 1;
  const showProject = new Set(rawAllRows.map((row) => row.projectTitle)).size > 1;
  const linearScopes = openMerged.scopes.length > 0 ? openMerged.scopes : closedMerged.scopes;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Background prewarm of team workflow states so opening any row's inline status menu is instantaneous.
  useEffect(() => {
    if (viewState !== "ready" || linearScopes.length === 0) return;
    prewarmTeamScopes(linearScopes);
  }, [viewState, linearScopes, prewarmTeamScopes]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Prunes settled optimistic state overrides once refreshed server lists reflect the target state.
  useEffect(() => {
    if (
      optimisticStateOverrides.size === 0 ||
      openList.isPending ||
      (completedExpanded && closedList.isPending)
    ) {
      return;
    }
    const reconciled = reconcileOptimisticIssueStateOverrides(
      optimisticStateOverrides,
      [...openMerged.active, ...openMerged.backlog],
      closedMerged.completed,
      {
        hasOpenList: openList.answers.length > 0,
        hasClosedList: closedList.answers.length > 0,
      },
    );
    if (reconciled !== optimisticStateOverrides) {
      registry.set(optimisticIssueStateOverridesAtom, reconciled);
    }
  }, [
    optimisticStateOverrides,
    openList.isPending,
    openList.answers,
    closedList.isPending,
    closedList.answers,
    completedExpanded,
    openMerged.active,
    openMerged.backlog,
    closedMerged.completed,
    registry,
  ]);

  const handleLoadStatesForEntry = (entry: EnvironmentIssueEntry) => {
    void loadTeamStates(
      {
        environmentId: entry.environmentId,
        projectId: entry.projectId,
        tracker: entry.tracker,
        host: entry.host,
        scope: entry.scope,
      },
      entry,
    );
  };

  const handleChangeIssueState = (entry: EnvironmentIssueEntry, nextState: IssueState) => {
    void changeIssueState({
      environmentId: entry.environmentId,
      reference: {
        projectId: entry.projectId,
        tracker: entry.tracker,
        host: entry.host,
        scope: entry.scope,
        key: entry.key,
      },
      currentState: entry.state,
      nextState,
      entrySnapshot: entry,
    });
  };

  const updateSearch = (patch: { [Key in keyof IssuesSearch]?: IssuesSearch[Key] | undefined }) => {
    const merged = { ...search, ...patch };
    const nextWho = normalizeIssueListWho(merged.who);
    const nextStatus = normalizeIssueListState(merged.status);
    const next: IssuesSearch = {
      who: nextWho,
      status: nextStatus,
      q: merged.q || undefined,
      ...(merged.selectedEnvironmentId
        ? { selectedEnvironmentId: merged.selectedEnvironmentId }
        : {}),
      ...(merged.selectedProjectId ? { selectedProjectId: merged.selectedProjectId } : {}),
      ...(merged.selectedHost ? { selectedHost: merged.selectedHost } : {}),
      ...(merged.tracker ? { tracker: merged.tracker } : {}),
      ...(merged.scope ? { scope: merged.scope } : {}),
      ...(merged.key ? { key: merged.key } : {}),
    };
    writeIssueListPreferences({ who: nextWho, status: nextStatus });
    void navigate({ search: next, replace: true });
  };

  const clearedSelection = {
    selectedEnvironmentId: undefined,
    selectedProjectId: undefined,
    selectedHost: undefined,
    tracker: undefined,
    scope: undefined,
    key: undefined,
  } as const;

  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  // One shared right panel for the page, with a fixed sentinel ref, as the pull-request page does.
  const rightPanelRef = capableEnvironments.length === 0 ? null : ISSUES_PANEL_REF;
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, rightPanelRef),
  );
  const selectedSurface = useRightPanelStore((state) =>
    selectSelectedRightPanelSurface(state.byThreadKey, rightPanelRef),
  );
  const panelSurface =
    selectedSurface?.kind === "issue" || selectedSurface?.kind === "pull-request"
      ? selectedSurface
      : null;
  const { active: panelAnimationsActive, durationMs } = usePanelAnimationSettings();
  const presenceValue = { activeSurface: panelSurface, surfaces: rightPanelState.surfaces };
  const presence = usePanelPresence(
    rightPanelState.isOpen && panelSurface !== null,
    presenceValue,
    panelAnimationsActive,
    rightPanelRef?.threadId ?? null,
    durationMs,
  );
  const renderedSurface = presence.value?.activeSurface ?? null;
  const panelEnvironmentId =
    (renderedSurface?.environmentId as EnvironmentId | undefined) ??
    queriedEnvironmentIds[0] ??
    capableEnvironments[0]?.environmentId ??
    null;

  const panelListEntry =
    renderedSurface?.kind === "issue"
      ? (rawAllRows.find(
          (row) =>
            row.environmentId === panelEnvironmentId &&
            issueEntryKey(row) ===
              issueEntryKey({
                ...renderedSurface,
                host: renderedSurface.host ?? row.host,
                projectId: renderedSurface.projectId as ProjectId,
              }),
        ) ?? null)
      : null;
  const panelRowKey =
    rightPanelState.isOpen && panelListEntry !== null ? rowIdentifier(panelListEntry) : null;
  const activeRowKey =
    panelRowKey ??
    (keyboardRowKey !== null && visibleNavRows.some((row) => rowIdentifier(row) === keyboardRowKey)
      ? keyboardRowKey
      : null);

  const selectSurfaceInUrl = (surface: RightPanelSurface | null) =>
    updateSearch(
      surface?.kind === "issue"
        ? {
            selectedEnvironmentId: surface.environmentId as EnvironmentId | undefined,
            selectedProjectId: surface.projectId as ProjectId,
            selectedHost: surface.host,
            tracker: surface.tracker,
            scope: surface.scope,
            key: surface.key,
          }
        : clearedSelection,
    );

  const prefetchEntry = useIssueIntentPrefetch((target) =>
    rawAllRows.some(
      (row) =>
        row.environmentId === target.environmentId && issueEntryKey(row) === issueEntryKey(target),
    ),
  );
  const selectEntry = (entry: Omit<IssueRowTarget, "host"> & { readonly host?: string }) => {
    if (rightPanelRef === null) return;
    setKeyboardRowKey(null);
    useRightPanelStore.getState().openIssue(rightPanelRef, entry);
    updateSearch({
      selectedEnvironmentId: entry.environmentId,
      selectedProjectId: entry.projectId,
      selectedHost: entry.host,
      tracker: entry.tracker,
      scope: entry.scope,
      key: entry.key,
    });
  };

  const handleWorkOnIssue = (
    entry: EnvironmentIssueEntry,
    linked: IssueLinkedThreadSummary | null,
  ) => {
    if (linked !== null) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams({
          environmentId: linked.primaryThread.environmentId,
          threadId: linked.primaryThread.threadId,
        }),
      });
      return;
    }
    void newThread(scopeProjectRef(entry.environmentId, entry.projectId), {
      prompt: buildLinearIssueThreadPrompt(entry),
    }).then((opened) => {
      if (opened !== null) return;
      toastManager.add({
        type: "error",
        title: m(msg("Could not start a thread")),
        description: m(msg("Open the project first or try again.")),
      });
    });
  };

  const handleOpenExternal = (url: string, event: MouseEvent<HTMLElement>) => {
    void openLink(url, { event }).catch(console.error);
  };

  // A link into the page names an issue before any row was pressed.
  const urlNamedIssueRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors the URL-linked issue into the right panel store, hiding it when history clears the selection.
  useEffect(() => {
    const wasNamed = urlNamedIssueRef.current;
    urlNamedIssueRef.current = false;
    if (rightPanelRef === null) return;
    if (!search.tracker || !search.scope || !search.key || !search.selectedProjectId) {
      const store = useRightPanelStore.getState();
      const active = selectActiveRightPanelSurface(store.byThreadKey, rightPanelRef);
      if (wasNamed && active?.kind === "issue") store.close(rightPanelRef);
      return;
    }
    urlNamedIssueRef.current = true;
    useRightPanelStore.getState().openIssue(rightPanelRef, {
      ...(search.selectedEnvironmentId === undefined
        ? {}
        : { environmentId: search.selectedEnvironmentId }),
      projectId: search.selectedProjectId,
      ...(search.selectedHost === undefined ? {} : { host: search.selectedHost }),
      tracker: search.tracker,
      scope: search.scope,
      key: search.key,
    });
  }, [
    rightPanelRef,
    search.tracker,
    search.scope,
    search.key,
    search.selectedProjectId,
    search.selectedHost,
    search.selectedEnvironmentId,
  ]);

  const closeSurfaces = (surfaces: readonly RightPanelSurface[]) => {
    if (rightPanelRef === null) return;
    useRightPanelStore.getState().closeSurfaces(
      rightPanelRef,
      surfaces.map((surface) => surface.id),
    );
    selectSurfaceInUrl(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, rightPanelRef),
    );
  };
  const toggleRightPanel = () => {
    if (rightPanelRef === null) return;
    if (rightPanelState.isOpen) {
      useRightPanelStore.getState().close(rightPanelRef);
      updateSearch(clearedSelection);
      return;
    }
    if (panelSurface === null) return;
    useRightPanelStore.getState().show(rightPanelRef);
    selectSurfaceInUrl(panelSurface);
  };

  const refreshing = openList.isPending || (completedExpanded && closedList.isPending);
  const handleRefresh = () => {
    // Re-probe all capable environments on explicit refresh in case Linear was just bound.
    setKnownNonLinearEnvs(EMPTY_ENV_SET);
    setOpenExtra({ scopeKey: openScopeKey, pages: EMPTY_EXTRA_PAGES, error: null });
    openList.refresh();
    if (completedExpanded) {
      setClosedExtra({ scopeKey: closedScopeKey, pages: EMPTY_EXTRA_PAGES, error: null });
      closedList.refresh();
    }
  };

  const scrollRowIntoView = (rowKey: string) => {
    const target = listContainerRef.current?.querySelector<HTMLElement>(
      `[data-issue-row-key="${CSS.escape(rowKey)}"]`,
    );
    target?.scrollIntoView({ block: "nearest" });
  };

  const onPageKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(FIND_BLOCKER_SELECTOR)) return;

    const lower = event.key.toLowerCase();
    if (lower === "f" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const input = searchContainerRef.current?.querySelector("input");
      input?.focus();
      input?.select();
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (target?.closest(EDITABLE_TARGET_SELECTOR)) return;

    const livePanelOpen =
      rightPanelRef !== null &&
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, rightPanelRef).isOpen;

    if (event.key === "Escape") {
      if (livePanelOpen && rightPanelRef !== null) {
        event.preventDefault();
        setKeyboardRowKey(null);
        useRightPanelStore.getState().close(rightPanelRef);
        updateSearch(clearedSelection);
      } else if (keyboardRowKey !== null) {
        event.preventDefault();
        setKeyboardRowKey(null);
      }
      return;
    }

    if (viewState !== "ready") return;

    if (lower === "r" && !event.shiftKey && !event.repeat) {
      if (!refreshing) {
        event.preventDefault();
        handleRefresh();
      }
      return;
    }

    if (
      (lower === "j" || event.key === "ArrowDown" || lower === "k" || event.key === "ArrowUp") &&
      !event.shiftKey &&
      visibleNavRows.length > 0
    ) {
      event.preventDefault();
      const direction: 1 | -1 = lower === "j" || event.key === "ArrowDown" ? 1 : -1;
      const currentIndex =
        activeRowKey === null
          ? -1
          : visibleNavRows.findIndex((row) => rowIdentifier(row) === activeRowKey);
      const nextIndex = stepLinearSelectionIndex(visibleNavRows.length, currentIndex, direction);
      const nextRow = visibleNavRows[nextIndex];
      if (!nextRow) return;
      const nextKey = rowIdentifier(nextRow);
      prefetchEntry(nextRow);
      scrollRowIntoView(nextKey);
      if (livePanelOpen) {
        selectEntry(nextRow);
      } else {
        setKeyboardRowKey(nextKey);
      }
      return;
    }

    if (event.key === "Enter" && !event.shiftKey && activeRowKey !== null) {
      const targetRow = visibleNavRows.find((row) => rowIdentifier(row) === activeRowKey);
      if (targetRow && !livePanelOpen) {
        event.preventDefault();
        selectEntry(targetRow);
      }
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to Linear keyboard navigation, refresh, and Cmd/Ctrl+F shortcuts.
  useEffect(() => {
    window.addEventListener("keydown", onPageKeyDown);
    return () => window.removeEventListener("keydown", onPageKeyDown);
  }, []);

  const readActiveCopyTarget = useActiveCopyReferenceReader({
    panelRef: rightPanelRef,
    fallbackEnvironmentId: panelEnvironmentId,
    fallbackIssueUrl: panelListEntry?.url ?? null,
    thread: null,
  });

  const rightPanelTabsRef = useRef<RightPanelTabsHandle>(null);
  const onRightPanelKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen() || panelSurface === null) return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: { ...getShortcutContext(), rightPanelOpen: rightPanelState.isOpen },
    });
    if (command === "thread.copyReference") {
      const target = readActiveCopyTarget();
      if (target === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void copyActiveReference(target, { notifySuccess: true });
      return;
    }
    if (command === "rightPanel.close" && !rightPanelState.isOpen) return;
    if (command !== "rightPanel.toggle" && command !== "rightPanel.close") return;
    if (isRightPanelShortcutBlockedByContextMenu(command)) return;
    if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (command === "rightPanel.close") {
      if (!rightPanelTabsRef.current?.closeSelectedTabs()) closeSurfaces([panelSurface]);
    } else toggleRightPanel();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the document right panel shortcut.
  useEffect(() => {
    document.addEventListener("keydown", onRightPanelKeyDown);
    return () => document.removeEventListener("keydown", onRightPanelKeyDown);
  }, []);

  const completedCount =
    closedList.answers.length > 0 || rawCompletedRows.length > 0 ? completedRows.length : null;
  const completedTotalCount =
    closedList.answers.length > 0 || rawCompletedRows.length > 0 ? rawCompletedRows.length : null;
  const canCreate =
    viewState === "ready" &&
    linearScopes.length > 0 &&
    linearTracker?.capabilities?.create !== false;

  const listBody: ReactNode =
    viewState === "unsupported" ? (
      <PullRequestsUnavailableState
        title={gt`Linear unavailable`}
        error={gt`Update this environment's Z3 Code server to browse Linear issues.`}
      />
    ) : viewState === "loading" ? (
      <LinearListGhost />
    ) : viewState === "error" ? (
      <PullRequestsUnavailableState
        error={openList.error ?? gt`Linear cannot be read right now.`}
        onRetry={openList.retry}
        refreshing={openList.isPending}
      />
    ) : viewState === "no-team" ? (
      <Empty>
        <EmptyMedia variant="icon">
          <LinearIcon />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>
            <T>No Linear team connected</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>Connect Linear and bind a team to a project in Settings.</T>
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            variant="outline"
            onClick={() => void navigate({ to: "/settings/source-control" })}
          >
            <T>Open settings</T>
          </Button>
        </EmptyContent>
      </Empty>
    ) : viewState === "unconfigured" ? (
      <Empty>
        <EmptyMedia variant="icon">
          <LinearIcon />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>
            <T>Linear not connected</T>
          </EmptyTitle>
          <EmptyDescription>
            {linearTracker?.detail == null
              ? gt`Connect your Linear account in Settings to view and track issues here.`
              : issueTrackerDetailText(linearTracker.detail, resolve)}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            variant="outline"
            onClick={() => void navigate({ to: "/settings/source-control" })}
          >
            <T>Open settings</T>
          </Button>
        </EmptyContent>
      </Empty>
    ) : (
      <div ref={listContainerRef} className="flex flex-col gap-5">
        {openList.error ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs">
            <span>
              <T>
                <Var>{openList.error}</Var> Showing the issues that loaded.
              </T>
            </span>
            <Button size="xs" variant="outline" onClick={openList.retry}>
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
        {openMerged.errors.map((error) => (
          <p
            key={`${error.environmentId}:${error.projectTitle}:${error.message}`}
            className="px-3 text-xs text-destructive"
          >
            {error.projectTitle}: {error.message}
          </p>
        ))}
        {filtersActive &&
        activeRows.length === 0 &&
        backlogRows.length === 0 &&
        (!completedExpanded || completedRows.length === 0) ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
            <span>
              <T>No issues match the active filters.</T>
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => setQuickFilters(EMPTY_LINEAR_QUICK_FILTERS)}
            >
              <T>Clear filters</T>
            </Button>
          </div>
        ) : null}
        <LinearIssueSection
          title={gt({ context: "linear issue group" })`Active`}
          count={activeRows.length}
          totalCount={filtersActive ? rawActiveRows.length : null}
          icon={<CircleDotIcon aria-hidden className="size-3.5 text-linear-progress" />}
          expanded={activeExpanded}
          onToggle={() => setActiveExpanded((value) => !value)}
          rows={activeRows}
          emptyText={
            debouncedQuery || filtersActive
              ? gt`Nothing matches that.`
              : gt`No active issues in this view.`
          }
          selectedRowKey={activeRowKey}
          showScope={showScope}
          showProject={showProject}
          threadsByIssue={threadsByIssue}
          teamWorkflowStates={teamWorkflowStates}
          loadingTeamKeys={loadingTeamKeys}
          onLoadStates={handleLoadStatesForEntry}
          onChangeState={handleChangeIssueState}
          onSelect={selectEntry}
          onIntent={prefetchEntry}
          onWorkOnIssue={handleWorkOnIssue}
          onOpenExternal={handleOpenExternal}
          moreError={backlogRows.length === 0 ? (activeOpenExtra?.error ?? null) : null}
          hasMore={backlogRows.length === 0 && openMerged.continuations.length > 0}
          loadingMore={loadingMoreSection === "open"}
          onLoadMore={() => void loadMoreFor("open", openMerged.continuations, openScopeKey)}
        />
        {backlogRows.length > 0 ? (
          <LinearIssueSection
            title={gt({ context: "linear issue group" })`Backlog`}
            count={backlogRows.length}
            totalCount={filtersActive ? rawBacklogRows.length : null}
            icon={<CircleDashedIcon aria-hidden className="size-3.5 text-muted-foreground/80" />}
            expanded={backlogExpanded}
            onToggle={() => setBacklogExpanded((value) => !value)}
            rows={backlogRows}
            selectedRowKey={activeRowKey}
            showScope={showScope}
            showProject={showProject}
            threadsByIssue={threadsByIssue}
            teamWorkflowStates={teamWorkflowStates}
            loadingTeamKeys={loadingTeamKeys}
            onLoadStates={handleLoadStatesForEntry}
            onChangeState={handleChangeIssueState}
            onSelect={selectEntry}
            onIntent={prefetchEntry}
            onWorkOnIssue={handleWorkOnIssue}
            onOpenExternal={handleOpenExternal}
            moreError={activeOpenExtra?.error ?? null}
            hasMore={openMerged.continuations.length > 0}
            loadingMore={loadingMoreSection === "open"}
            onLoadMore={() => void loadMoreFor("open", openMerged.continuations, openScopeKey)}
          />
        ) : null}
        <LinearIssueSection
          title={gt({ context: "linear issue group" })`Completed`}
          count={completedCount}
          totalCount={filtersActive ? completedTotalCount : null}
          icon={<CircleCheckIcon aria-hidden className="size-3.5 text-linear-done" />}
          expanded={completedExpanded}
          onToggle={() => setCompletedExpanded((value) => !value)}
          loading={completedExpanded && closedList.isPending}
          emptyText={
            closedList.error
              ? closedList.error
              : debouncedQuery || filtersActive
                ? gt`Nothing matches that.`
                : gt`No completed issues.`
          }
          rows={completedRows}
          selectedRowKey={activeRowKey}
          showScope={showScope}
          showProject={showProject}
          threadsByIssue={threadsByIssue}
          teamWorkflowStates={teamWorkflowStates}
          loadingTeamKeys={loadingTeamKeys}
          onLoadStates={handleLoadStatesForEntry}
          onChangeState={handleChangeIssueState}
          onSelect={selectEntry}
          onIntent={prefetchEntry}
          onWorkOnIssue={handleWorkOnIssue}
          onOpenExternal={handleOpenExternal}
          moreError={activeClosedExtra?.error ?? null}
          hasMore={closedMerged.continuations.length > 0}
          loadingMore={loadingMoreSection === "closed"}
          onLoadMore={() => void loadMoreFor("closed", closedMerged.continuations, closedScopeKey)}
        />
      </div>
    );

  return (
    <SidebarInset
      {...workspaceAreaProps("issues", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="relative flex min-h-0 flex-1">
        <div className="@container/issue-list flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={!rightPanelState.isOpen}
            className="relative bg-background"
          >
            <WorkspaceBreadcrumb ariaLabel={gt`Linear breadcrumb`}>
              <WorkspaceBreadcrumbItem current>
                <h1 className="flex min-w-0 items-center gap-2 truncate">
                  <LinearIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product brand name */}
                  <span className="truncate">Linear</span>
                </h1>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
            {viewState === "ready" && refreshing ? (
              <span className="ml-2 inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <Spinner aria-hidden />
                <span className="hidden sm:inline">
                  <T>Syncing…</T>
                </span>
              </span>
            ) : null}
            <div className="min-w-0 flex-1" />
            <div
              className="flex items-center gap-1 [-webkit-app-region:no-drag]"
              data-workspace-titlebar-controls
            >
              {canCreate ? (
                <Button size="xs" variant="outline" onClick={() => setCreateOpen(true)}>
                  <PlusIcon aria-hidden />
                  <T>New issue</T>
                </Button>
              ) : null}
              <PanelLayoutControls
                showTerminalControl={false}
                showThreadPanelControl={false}
                terminalAvailable={false}
                terminalOpen={false}
                terminalShortcutLabel={null}
                threadPanelOpen={false}
                threadPanelPresentation="inline"
                threadPanelShortcutLabel={null}
                onToggleThreadPanel={() => undefined}
                rightPanelAvailable={panelSurface !== null}
                rightPanelOpen={rightPanelState.isOpen}
                rightPanelShortcutLabel={shortcutLabelForCommand(keybindings, "rightPanel.toggle")}
                rightPanelUnavailableLabel={gt`Select an issue first`}
                onToggleTerminal={() => undefined}
                onToggleRightPanel={toggleRightPanel}
              />
            </div>
          </WorkspacePageHeader>

          <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <WorkspacePageContainer width="expanded" className="min-h-full gap-3.5">
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="shrink-0">
                    <ToggleGroup
                      aria-label={gt`Filter Linear issues`}
                      value={[who]}
                      onValueChange={([next]) => {
                        if (next === "assigned" || next === "authored" || next === "all") {
                          updateSearch({ who: next });
                        }
                      }}
                    >
                      {SCOPE_TABS.map((option) => (
                        <Toggle key={option.value} value={option.value}>
                          {resolve(option.label)}
                        </Toggle>
                      ))}
                    </ToggleGroup>
                  </div>
                  <div ref={searchContainerRef} className="min-w-40 flex-1">
                    <PullRequestSearchInput
                      value={search.q ?? ""}
                      label={gt`Search Linear issues`}
                      placeholder={gt`Search Linear issues`}
                      busy={
                        (search.q ?? "") !== debouncedQuery ||
                        (debouncedQuery.length > 0 && refreshing)
                      }
                      onChange={(q) => updateSearch({ q: q || undefined })}
                      onSubmit={(q) => updateSearch({ q: q || undefined })}
                    />
                  </div>
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label={gt`Refresh Linear issues`}
                        onClick={handleRefresh}
                        disabled={refreshing}
                      >
                        <RefreshIcon size="md" refreshing={refreshing} />
                      </Button>
                    }
                    label={gt`Refresh (R)`}
                  />
                </div>

                {viewState === "ready" ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <QuickFilterPill
                      active={effectiveQuickFilters.onlyStarted}
                      icon={<CircleDotIcon aria-hidden className="size-3 text-linear-progress" />}
                      label={gt({ context: "linear quick filter" })`In progress`}
                      count={startedCount}
                      onClick={() =>
                        setQuickFilters((current) => ({
                          ...current,
                          onlyStarted: !current.onlyStarted,
                        }))
                      }
                    />
                    <QuickFilterPill
                      active={effectiveQuickFilters.highPriorityOnly}
                      icon={<FlameIcon aria-hidden className="size-3 text-linear-triage" />}
                      label={gt({ context: "linear quick filter" })`Urgent & High`}
                      count={highPriorityCount}
                      onClick={() =>
                        setQuickFilters((current) => ({
                          ...current,
                          highPriorityOnly: !current.highPriorityOnly,
                        }))
                      }
                    />
                    {linkedCount > 0 ? (
                      <QuickFilterPill
                        active={effectiveQuickFilters.linkedOnly}
                        icon={<MessageSquareIcon aria-hidden className="size-3 text-info" />}
                        label={gt({ context: "linear quick filter" })`Has thread`}
                        count={linkedCount}
                        onClick={() =>
                          setQuickFilters((current) => ({
                            ...current,
                            linkedOnly: !current.linkedOnly,
                          }))
                        }
                      />
                    ) : null}
                    {availableScopes.length > 1 ? (
                      <Menu>
                        <MenuTrigger
                          render={
                            <button
                              type="button"
                              aria-label={gt`Filter by Linear team`}
                              className={cn(
                                "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset",
                                effectiveQuickFilters.scope !== null
                                  ? "border-border bg-accent text-foreground"
                                  : "border-border/60 bg-transparent text-muted-foreground hover:border-border hover:bg-accent/50 hover:text-foreground",
                              )}
                            />
                          }
                        >
                          <LayersIcon aria-hidden className="size-3" />
                          <span>
                            {effectiveQuickFilters.scope !== null
                              ? effectiveQuickFilters.scope
                              : gt({ context: "linear team filter" })`All teams`}
                          </span>
                          <ChevronDownIcon aria-hidden className="size-3 opacity-70" />
                        </MenuTrigger>
                        <MenuPopup align="start">
                          <MenuItem
                            onClick={() =>
                              setQuickFilters((current) => ({ ...current, scope: null }))
                            }
                          >
                            <T context="linear team filter">All teams</T>
                          </MenuItem>
                          {availableScopes.map((scope) => (
                            <MenuItem
                              key={scope}
                              onClick={() => setQuickFilters((current) => ({ ...current, scope }))}
                            >
                              {scope}
                            </MenuItem>
                          ))}
                        </MenuPopup>
                      </Menu>
                    ) : null}
                    {filtersActive ? (
                      <Button
                        size="micro"
                        variant="ghost-muted"
                        onClick={() => setQuickFilters(EMPTY_LINEAR_QUICK_FILTERS)}
                      >
                        <XIcon aria-hidden />
                        <T>Clear</T>
                      </Button>
                    ) : null}
                    <span className="ml-auto hidden text-xs text-muted-foreground/75 tabular-nums sm:inline">
                      {filtersActive
                        ? gt`${{ shown: activeRows.length + backlogRows.length }} of ${{ total: rawOpenRows.length }} open`
                        : gt`${plural(
                            { count: rawOpenRows.length },
                            {
                              one: part`${{ count: rawOpenRows.length }} open`,
                              other: part`${{ count: rawOpenRows.length }} open`,
                            },
                          )}`}
                    </span>
                  </div>
                ) : null}
              </div>
              {listBody}
            </WorkspacePageContainer>
          </div>
        </div>

        {presence.present &&
        renderedSurface &&
        panelEnvironmentId !== null &&
        rightPanelRef !== null ? (
          <RightPanelTabs
            ref={rightPanelTabsRef}
            mode="inline"
            open={rightPanelState.isOpen}
            keybindings={keybindings}
            getShortcutContext={getShortcutContext}
            widthStorageKey="t3code:issue-panel-width"
            defaultWidth={typeof window === "undefined" ? 640 : Math.floor(window.innerWidth / 2)}
            surfaces={presence.value?.surfaces ?? []}
            environmentId={panelEnvironmentId}
            activeSurfaceId={renderedSurface.id}
            pendingSurfaceIds={EMPTY_SET}
            previewSessions={EMPTY_RECORD}
            desktopByTabId={EMPTY_RECORD}
            terminalLabelsById={EMPTY_MAP}
            onActivate={(surface) => {
              useRightPanelStore.getState().activateSurface(rightPanelRef, surface.id);
              selectSurfaceInUrl(surface);
            }}
            onCloseSurface={(surface) => closeSurfaces([surface])}
            onCloseSelectedSurfaces={closeSurfaces}
            onCloseOtherSurfaces={(surface) => {
              useRightPanelStore.getState().closeOtherSurfaces(rightPanelRef, surface.id);
              selectSurfaceInUrl(surface);
            }}
            onCloseSurfacesToRight={(surface) => {
              useRightPanelStore.getState().closeSurfacesToRight(rightPanelRef, surface.id);
              selectSurfaceInUrl(
                selectActiveRightPanelSurface(
                  useRightPanelStore.getState().byThreadKey,
                  rightPanelRef,
                ),
              );
            }}
            onCloseAllSurfaces={() => {
              useRightPanelStore.getState().closeAllSurfaces(rightPanelRef);
              selectSurfaceInUrl(null);
            }}
            onMoveSurfaces={(surfaceIds, targetId) =>
              useRightPanelStore.getState().moveSurfaces(rightPanelRef, surfaceIds, targetId)
            }
            onCopyFilePath={() => undefined}
            onAddBrowser={() => undefined}
            onAddBrowserInProfile={() => undefined}
            onAddTerminal={() => undefined}
            onAddDiff={() => undefined}
            onAddFiles={() => undefined}
            onAddPullRequest={() => undefined}
            onAddPullRequests={() => undefined}
            onAddDevice={() => undefined}
            browserAvailable={false}
            terminalAvailable={false}
            diffAvailable={false}
            filesAvailable={false}
            pullRequestAvailable={false}
            pullRequestsAvailable={false}
            deviceAvailable={false}
          >
            <PullRequestMarkdownPanelContext value={rightPanelRef}>
              {renderedSurface.kind === "issue" ? (
                <IssueDetailPanel
                  key={`${panelEnvironmentId}:${renderedSurface.id}`}
                  environmentId={panelEnvironmentId}
                  listEntry={panelListEntry}
                  reference={issuePanelReference({
                    projectId: renderedSurface.projectId as ProjectId,
                    tracker: renderedSurface.tracker as IssueTrackerKind,
                    host: renderedSurface.host,
                    scope: renderedSurface.scope,
                    key: renderedSurface.key,
                  })}
                  onSelectPullRequest={(reference) => {
                    useRightPanelStore.getState().openPullRequest(rightPanelRef, {
                      projectId: reference.projectId,
                      repository: reference.repository,
                      number: reference.number,
                      ...(reference.host === undefined ? {} : { host: reference.host }),
                      environmentId: panelEnvironmentId,
                    });
                  }}
                  onSelectIssue={({ host, ...reference }) =>
                    selectEntry({
                      ...reference,
                      ...(host === undefined ? {} : { host }),
                      environmentId: panelEnvironmentId,
                    })
                  }
                />
              ) : (
                <PullRequestDetailPanel
                  key={renderedSurface.id}
                  getShortcutContext={getShortcutContext}
                  shortcutsEnabled={panelSurface?.id === renderedSurface.id}
                  environmentId={panelEnvironmentId}
                  reference={{
                    projectId: (renderedSurface as PullRequestSurface).projectId as ProjectId,
                    repository: (renderedSurface as PullRequestSurface).repository,
                    number: (renderedSurface as PullRequestSurface).number,
                    ...((renderedSurface as PullRequestSurface).host
                      ? { host: (renderedSurface as PullRequestSurface).host }
                      : {}),
                  }}
                />
              )}
            </PullRequestMarkdownPanelContext>
          </RightPanelTabs>
        ) : null}
      </div>

      <LinearCreateIssueDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        scopes={linearScopes}
        defaultScope={effectiveQuickFilters.scope}
        onCreated={(created) => selectEntry(created)}
      />
    </SidebarInset>
  );
}
