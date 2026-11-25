import { createFileRoute } from "@tanstack/react-router";

import { ScheduledTasksSettings } from "../components/settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { validateScheduledTasksSearch } from "../components/settings/scheduledTasksSettings.logic";
import { useSidebarEnvironmentSelection } from "../components/sidebar/SidebarEnvironmentTabs";
import { SidebarInset } from "../components/ui/sidebar";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";

function ScheduledTasksWorkspaceRoute() {
  const search = Route.useSearch();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environments = useEnvironmentIdentities();
  const { selectedEnvironmentId } = useSidebarEnvironmentSelection(primaryEnvironmentId);
  const environmentId =
    selectedEnvironmentId ?? primaryEnvironmentId ?? environments[0]?.environmentId;
  return (
    <SidebarInset
      {...workspaceAreaProps("scheduled-tasks", 1)}
      role="main"
      surface="plain"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <SettingsScopeProvider
        search={environmentId ? { machine: environmentId } : {}}
        onChange={() => {}}
      >
        <ScheduledTasksSettings
          key={environmentId}
          {...(environmentId ? { environmentId } : {})}
          taskId={
            search.environmentId === undefined || search.environmentId === environmentId
              ? search.taskId
              : undefined
          }
          page="workspace"
        />
      </SettingsScopeProvider>
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/scheduled-tasks")({
  validateSearch: validateScheduledTasksSearch,
  component: ScheduledTasksWorkspaceRoute,
});
