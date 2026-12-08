import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { issueTrackerDetailText } from "@t3tools/client-runtime/state/issue-trackers";
import { issueEntryKey } from "@t3tools/client-runtime/state/issues";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  IssueListCursors,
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
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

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
  linearIssueListTargets,
  mergeLinearIssueAnswers,
  type LinearContinuationTarget,
} from "~/components/issue/issuesSearch.logic";
import {
  issuePanelReference,
  useIssueIntentPrefetch,
} from "~/components/issue/useIssueIntentPrefetch";
import { PullRequestDetailPanel } from "~/components/pullRequest/PullRequestDetailPanel";
import { PULL_REQUEST_STATE_PRESENTATION } from "~/components/pullRequest/pullRequestIcons";
import { PullRequestListGhost } from "~/components/pullRequest/PullRequestGhosts";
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
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { SidebarInset } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { m } from "~/i18n/messages";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import { isTerminalFocused } from "~/lib/terminalFocus";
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
import { useEnvironments, useIssuesSupported } from "~/state/environments";
import { issueEnvironment, useIssueList } from "~/state/issues";
import { useDebouncedValue } from "~/state/queries";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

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

const PAGE_SIZE = 100;
const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_RECORD = {} as const;
const EMPTY_MAP = new Map<string, string>();
const EMPTY_EXTRA_PAGES: ReadonlyMap<
  string,
  { readonly entries: ReadonlyArray<EnvironmentIssueEntry>; readonly nextCursors: IssueListCursors }
> = new Map();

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

function LinearIssueSection({
  title,
  count,
  icon,
  expanded,
  onToggle,
  loading = false,
  emptyText,
  rows,
  selectedEntry,
  showScope,
  environmentLabels,
  multipleEnvironments,
  onSelect,
  onIntent,
  moreError,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  title: string;
  count: number | null;
  icon: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  loading?: boolean;
  emptyText?: string | undefined;
  rows: ReadonlyArray<EnvironmentIssueEntry>;
  selectedEntry: EnvironmentIssueEntry | null;
  showScope: boolean;
  environmentLabels: ReadonlyMap<EnvironmentId, string>;
  multipleEnvironments: boolean;
  onSelect: (entry: IssueRowTarget) => void;
  onIntent: (entry: IssueRowTarget | null) => void;
  moreError?: string | null;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}) {
  return (
    <section className="flex flex-col gap-0.5">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset"
      >
        {expanded ? (
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
        ) : (
          <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
        )}
        <span className="inline-flex shrink-0 items-center">{icon}</span>
        <span className="truncate">{title}</span>
        {count !== null ? (
          <span className="ml-0.5 text-xs font-normal text-muted-foreground/70 tabular-nums">
            {count}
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
          {rows.map((row) => (
            <IssueRow
              key={`${row.environmentId}:${issueEntryKey(row)}`}
              entry={row}
              selected={row === selectedEntry}
              showScope={showScope}
              {...(multipleEnvironments && environmentLabels.has(row.environmentId)
                ? { environmentLabel: environmentLabels.get(row.environmentId) }
                : {})}
              onSelect={onSelect}
              onIntent={onIntent}
            />
          ))}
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
  const navigate = useNavigate({ from: "/issues" });
  const search = useSearch({ from: "/_chat/issues" });
  const who = normalizeIssueListWho(search.who);
  const { environments } = useEnvironments();
  const issuesSupported = useIssuesSupported();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  const capableEnvironments = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.issues === true,
  );
  const capableEnvironmentIds = capableEnvironments.map((environment) => environment.environmentId);
  const environmentLabels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );

  const debouncedQuery = useDebouncedValue(search.q ?? "", 250);
  const [activeExpanded, setActiveExpanded] = useState(true);
  const [backlogExpanded, setBacklogExpanded] = useState(true);
  const [completedExpanded, setCompletedExpanded] = useState(false);

  // Lock every query to `linear.app` + personal involvement so the server skips all GitHub repos.
  const openTargets = linearIssueListTargets(capableEnvironmentIds, {
    who,
    state: "open",
    query: debouncedQuery,
    limit: PAGE_SIZE,
  });
  // Completed issues stay collapsed by default and load lazily on first expand.
  const closedTargets = completedExpanded
    ? linearIssueListTargets(capableEnvironmentIds, {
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
  );
  const closedMerged = mergeLinearIssueAnswers(
    closedTargets,
    closedList.answers,
    activeClosedExtra?.pages ?? EMPTY_EXTRA_PAGES,
    debouncedQuery,
  );

  const linearTracker = openMerged.tracker ?? closedMerged.tracker;
  const activeRows = openMerged.active;
  const backlogRows = openMerged.backlog;
  const completedRows = closedMerged.completed;
  const allRows = [...activeRows, ...backlogRows, ...completedRows];
  const showScope = new Set(allRows.map((row) => row.scope.toLowerCase())).size > 1;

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
  const onFindKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen()) return;
    if (event.key.toLowerCase() !== "f" || !(event.metaKey || event.ctrlKey)) return;
    if (event.altKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest(FIND_BLOCKER_SELECTOR)) return;
    event.preventDefault();
    const input = searchContainerRef.current?.querySelector("input");
    input?.focus();
    input?.select();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to Cmd/Ctrl+F to focus the Linear search input.
  useEffect(() => {
    window.addEventListener("keydown", onFindKeyDown);
    return () => window.removeEventListener("keydown", onFindKeyDown);
  }, []);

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
    capableEnvironments[0]?.environmentId ??
    null;

  const panelListEntry =
    renderedSurface?.kind === "issue"
      ? (allRows.find(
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
    allRows.some(
      (row) =>
        row.environmentId === target.environmentId && issueEntryKey(row) === issueEntryKey(target),
    ),
  );
  const selectEntry = (entry: Omit<IssueRowTarget, "host"> & { readonly host?: string }) => {
    if (rightPanelRef === null) return;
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

  const rightPanelTabsRef = useRef<RightPanelTabsHandle>(null);
  const onRightPanelKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen() || panelSurface === null) return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: { ...getShortcutContext(), rightPanelOpen: rightPanelState.isOpen },
    });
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

  const refreshing = openList.isPending || (completedExpanded && closedList.isPending);
  const handleRefresh = () => {
    setOpenExtra({ scopeKey: openScopeKey, pages: EMPTY_EXTRA_PAGES, error: null });
    openList.refresh();
    if (completedExpanded) {
      setClosedExtra({ scopeKey: closedScopeKey, pages: EMPTY_EXTRA_PAGES, error: null });
      closedList.refresh();
    }
  };

  const noneAnswered = openList.answers.length === 0;
  const multipleEnvironments = capableEnvironments.length > 1;
  const completedCount = closedList.answers.length > 0 ? completedRows.length : null;

  const listBody: ReactNode = !issuesSupported ? (
    <PullRequestsUnavailableState
      title={gt`Linear unavailable`}
      error={gt`Update this environment's Z3 Code server to browse Linear issues.`}
    />
  ) : noneAnswered && openList.isPending ? (
    <PullRequestListGhost />
  ) : noneAnswered && openList.error ? (
    <PullRequestsUnavailableState
      error={openList.error}
      onRetry={openList.retry}
      refreshing={openList.isPending}
    />
  ) : linearTracker === null ? (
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
        <Button variant="outline" onClick={() => void navigate({ to: "/settings/source-control" })}>
          <T>Open settings</T>
        </Button>
      </EmptyContent>
    </Empty>
  ) : !linearTracker.configured ? (
    <Empty>
      <EmptyMedia variant="icon">
        <LinearIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>Linear unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          {linearTracker.detail === null
            ? gt`Linear cannot be read right now.`
            : issueTrackerDetailText(linearTracker.detail, resolve)}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => void navigate({ to: "/settings/source-control" })}>
          <T>Open settings</T>
        </Button>
      </EmptyContent>
    </Empty>
  ) : (
    <div className="flex flex-col gap-5">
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
      <LinearIssueSection
        title={gt({ context: "linear issue group" })`Active`}
        count={activeRows.length}
        icon={<CircleDotIcon aria-hidden className="size-3.5 text-warning" />}
        expanded={activeExpanded}
        onToggle={() => setActiveExpanded((value) => !value)}
        rows={activeRows}
        emptyText={debouncedQuery ? gt`Nothing matches that.` : gt`No active issues in this view.`}
        selectedEntry={panelListEntry}
        showScope={showScope}
        environmentLabels={environmentLabels}
        multipleEnvironments={multipleEnvironments}
        onSelect={selectEntry}
        onIntent={prefetchEntry}
        moreError={backlogRows.length === 0 ? (activeOpenExtra?.error ?? null) : null}
        hasMore={backlogRows.length === 0 && openMerged.continuations.length > 0}
        loadingMore={loadingMoreSection === "open"}
        onLoadMore={() => void loadMoreFor("open", openMerged.continuations, openScopeKey)}
      />
      {backlogRows.length > 0 ? (
        <LinearIssueSection
          title={gt({ context: "linear issue group" })`Backlog`}
          count={backlogRows.length}
          icon={<CircleDashedIcon aria-hidden className="size-3.5 text-muted-foreground/80" />}
          expanded={backlogExpanded}
          onToggle={() => setBacklogExpanded((value) => !value)}
          rows={backlogRows}
          selectedEntry={panelListEntry}
          showScope={showScope}
          environmentLabels={environmentLabels}
          multipleEnvironments={multipleEnvironments}
          onSelect={selectEntry}
          onIntent={prefetchEntry}
          moreError={activeOpenExtra?.error ?? null}
          hasMore={openMerged.continuations.length > 0}
          loadingMore={loadingMoreSection === "open"}
          onLoadMore={() => void loadMoreFor("open", openMerged.continuations, openScopeKey)}
        />
      ) : null}
      <LinearIssueSection
        title={gt({ context: "linear issue group" })`Completed`}
        count={completedCount}
        icon={
          <CircleCheckIcon
            aria-hidden
            className={`size-3.5 ${PULL_REQUEST_STATE_PRESENTATION.merged.toneClassName}`}
          />
        }
        expanded={completedExpanded}
        onToggle={() => setCompletedExpanded((value) => !value)}
        loading={completedExpanded && closedList.isPending}
        emptyText={
          closedList.error
            ? closedList.error
            : debouncedQuery
              ? gt`Nothing matches that.`
              : gt`No completed issues.`
        }
        rows={completedRows}
        selectedEntry={panelListEntry}
        showScope={showScope}
        environmentLabels={environmentLabels}
        multipleEnvironments={multipleEnvironments}
        onSelect={selectEntry}
        onIntent={prefetchEntry}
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
            <div className="min-w-0 flex-1" />
            <div
              className="flex items-center gap-1 [-webkit-app-region:no-drag]"
              data-workspace-titlebar-controls
            >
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
            <WorkspacePageContainer width="expanded" className="min-h-full gap-4">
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
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={gt`Refresh Linear issues`}
                  onClick={handleRefresh}
                  disabled={refreshing}
                >
                  <RefreshIcon size="md" refreshing={refreshing} />
                </Button>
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
    </SidebarInset>
  );
}
