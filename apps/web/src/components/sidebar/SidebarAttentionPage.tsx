import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { THREAD_STATUS_TEXT } from "@t3tools/client-runtime/state/thread-activity-announcement";
import { Link } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";
import { ActivityIcon, HourglassIcon, InboxIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadShells } from "../../state/entities";
import { resolveGuaguaThreadDisplayTitle, useGuaguaAvatarStore } from "~/guaguaAvatarStore";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { buildThreadRouteParams } from "../../threadRoutes";
import { resolveSidebarRowStatus } from "../Sidebar.logic";
import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { useSidebarEnvironmentSelection } from "./SidebarEnvironmentTabs";

const attentionGroups = [
  { statuses: ["approval"], label: THREAD_STATUS_TEXT.approval },
  { statuses: ["input", "request"], label: THREAD_STATUS_TEXT.input },
  { statuses: ["failed", "limited"], label: THREAD_STATUS_TEXT.failed },
] as const;

const views = {
  attention: {
    label: msg("Needs your attention"),
    empty: msg("No threads need your attention."),
    icon: InboxIcon,
    groups: attentionGroups,
  },
  running: {
    label: THREAD_STATUS_TEXT.working,
    empty: msg("No threads are running."),
    icon: ActivityIcon,
    groups: [{ statuses: ["preparing", "working"], label: THREAD_STATUS_TEXT.working }],
  },
  waiting: {
    label: msg("Waiting"),
    empty: msg("No threads are waiting."),
    icon: HourglassIcon,
    groups: [{ statuses: ["waiting"], label: msg("Waiting") }],
  },
} as const;

export function SidebarAttentionPage() {
  const resolve = useMessages();
  const [view, setView] = useState<keyof typeof views>("attention");
  const threads = useQuietThreadShells();
  const { environments } = useEnvironments();
  const guaguaCustomName = useGuaguaAvatarStore((state) => state.customName);
  const managerIdentityByEnvironmentId = new Map(
    environments.flatMap((environment) =>
      environment.serverConfig?.guaguaManagerIdentity
        ? [[environment.environmentId, environment.serverConfig.guaguaManagerIdentity] as const]
        : [],
    ),
  );
  const projectGroups = useSidebarProjectGroups();
  const selection = useSidebarEnvironmentSelection(usePrimaryEnvironmentId());
  const projectByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjects.map(
        (project) => [`${project.environmentId}:${project.id}`, project] as const,
      ),
    ),
  );
  const projectGroupNames = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjects.map(
        (project) => [`${project.environmentId}:${project.id}`, group.displayName] as const,
      ),
    ),
  );
  const active = threads
    .filter((thread) => thread.archivedAt === null)
    .map((thread) => ({ thread, status: resolveSidebarRowStatus(thread) }));
  const groups = views[view].groups.flatMap(({ statuses, label }) => {
    const entries = active.filter(({ status }) =>
      statuses.some((candidate) => candidate === status),
    );
    return entries.length > 0 ? [{ entries, label }] : [];
  });
  const pageTitle = resolve(views.attention.label);
  const EmptyIcon = views[view].icon;

  return (
    <SidebarInset
      {...workspaceAreaProps("attention", 1)}
      role="main"
      surface="plain"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron}>
        <h1 className="text-sm font-semibold">{pageTitle}</h1>
      </WorkspacePageHeader>
      <div className="px-4 pt-2 sm:px-5">
        <ToggleGroup
          aria-label={pageTitle}
          value={[view]}
          onValueChange={([next]) => {
            if (next === "attention" || next === "running" || next === "waiting") setView(next);
          }}
        >
          <Toggle value="attention">{pageTitle}</Toggle>
          <Toggle value="running">{resolve(THREAD_STATUS_TEXT.working)}</Toggle>
          <Toggle value="waiting">{resolve(views.waiting.label)}</Toggle>
        </ToggleGroup>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-5">
        {groups.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia>
                <span className="grid size-12 place-items-center rounded-xl bg-muted/50 text-muted-foreground">
                  <EmptyIcon aria-hidden className="size-5" />
                </span>
              </EmptyMedia>
              <EmptyTitle>{resolve(views[view].empty)}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          groups.map(({ entries, label }) => (
            <section key={resolve(label)}>
              <h3 className="mb-2 text-xs font-medium text-muted-foreground">{resolve(label)}</h3>
              <ul className="space-y-2">
                {entries.map(({ thread }) => {
                  const ref = scopeThreadRef(thread.environmentId, thread.id);
                  const displayTitle = resolveGuaguaThreadDisplayTitle({
                    project: projectByKey.get(`${thread.environmentId}:${thread.projectId}`),
                    thread,
                    managerIdentity:
                      managerIdentityByEnvironmentId.get(thread.environmentId) ?? null,
                    customName: guaguaCustomName,
                    resolve,
                  });
                  return (
                    <li key={scopedThreadKey(ref)}>
                      <Link
                        to="/$environmentId/$threadId"
                        params={buildThreadRouteParams(ref)}
                        onClick={() => {
                          if (selection.selectedEnvironmentId !== null) {
                            selection.select(thread.environmentId);
                          }
                        }}
                        className="flex min-h-10 min-w-0 items-center justify-between gap-4 rounded-lg border border-border/70 px-3 py-2 text-sm hover:bg-accent focus-visible:outline-ring"
                      >
                        <span className="min-w-0 truncate">{displayTitle}</span>
                        <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
                          {projectGroupNames.get(`${thread.environmentId}:${thread.projectId}`)}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </SidebarInset>
  );
}
