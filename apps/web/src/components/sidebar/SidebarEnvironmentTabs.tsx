import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentIdentities } from "../../state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";

// Ze Code: the sidebar lists one machine's threads at a time, picked from tabs.
const SIDEBAR_ENVIRONMENT_TAB_KEY = "zecode:sidebar:environment-tab:v1";
const StoredEnvironmentTab = Schema.NullOr(Schema.String);

export interface SidebarEnvironmentTabState {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  /** Null lists every machine's threads. */
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly select: (environmentId: EnvironmentId | null) => void;
}

export function useSidebarEnvironmentTab(): SidebarEnvironmentTabState {
  const environments = useEnvironmentIdentities();
  const [storedEnvironmentId, setStoredEnvironmentId] = useLocalStorage(
    SIDEBAR_ENVIRONMENT_TAB_KEY,
    null,
    StoredEnvironmentTab,
  );
  // A removed machine, or a single machine, reads as "All" without clearing the stored tab.
  const selected =
    environments.length > 1
      ? (environments.find((environment) => environment.environmentId === storedEnvironmentId)
          ?.environmentId ?? null)
      : null;
  return {
    environments,
    selectedEnvironmentId: selected,
    select: (environmentId) => setStoredEnvironmentId(environmentId),
  };
}

function TabButton(props: {
  readonly selected: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={props.selected}
      onClick={props.onClick}
      className={cn(
        "inline-flex h-6 min-w-0 max-w-40 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.selected
          ? "bg-sidebar-row-selected font-medium text-sidebar-foreground"
          : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
      )}
    >
      {props.children}
    </button>
  );
}

export function SidebarEnvironmentTabs(props: {
  readonly tab: SidebarEnvironmentTabState;
  readonly machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly onSelect: (environmentId: EnvironmentId | null) => void;
}) {
  const gt = useGT();
  const { environments, selectedEnvironmentId } = props.tab;
  if (environments.length < 2) return null;
  const allLabel = gt("All");
  return (
    <div
      role="tablist"
      aria-label={gt("Devices")}
      className="-mx-0.5 mb-1.5 flex min-w-0 items-center gap-0.5 overflow-x-auto px-0.5 [scrollbar-width:none]"
    >
      <TabButton selected={selectedEnvironmentId === null} onClick={() => props.onSelect(null)}>
        {allLabel}
      </TabButton>
      {environments.map((environment) => (
        <TabButton
          key={environment.environmentId}
          selected={selectedEnvironmentId === environment.environmentId}
          onClick={() => props.onSelect(environment.environmentId)}
        >
          <EnvironmentMachineIcon
            aria-hidden
            kind={props.machineByEnvironmentId.get(environment.environmentId) ?? "server"}
            className="size-3 shrink-0"
          />
          <span className="min-w-0 truncate">{environment.label}</span>
        </TabButton>
      ))}
    </div>
  );
}
