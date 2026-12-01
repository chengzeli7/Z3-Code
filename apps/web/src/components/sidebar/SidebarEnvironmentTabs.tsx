import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentIdentities } from "../../state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const SIDEBAR_ENVIRONMENT_KEY = "zecode:sidebar:environment-picker:v2";
const ALL_ENVIRONMENTS = "all-environments";

interface SidebarEnvironmentSelection {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly select: (environmentId: EnvironmentId | null) => void;
}

function resolveSelectedSidebarEnvironmentId(input: {
  readonly environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly stored: string | null;
}): EnvironmentId | null {
  if (input.environments.length < 2 || input.stored === ALL_ENVIRONMENTS) {
    return null;
  }
  const selected = input.environments.find(
    (environment) => environment.environmentId === input.stored,
  );
  const primary = input.environments.find(
    (environment) => environment.environmentId === input.primaryEnvironmentId,
  );
  return (selected ?? primary)?.environmentId ?? null;
}

export function readSelectedSidebarEnvironmentId(
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
  primaryEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  let stored: string | null = null;
  try {
    stored = getLocalStorageItem(SIDEBAR_ENVIRONMENT_KEY, Schema.String);
  } catch {
    stored = null;
  }
  return resolveSelectedSidebarEnvironmentId({ environments, primaryEnvironmentId, stored });
}

export function useSidebarEnvironmentSelection(
  primaryEnvironmentId: EnvironmentId | null,
): SidebarEnvironmentSelection {
  const environments = useEnvironmentIdentities();
  const [stored, setStored] = useLocalStorage(SIDEBAR_ENVIRONMENT_KEY, "", Schema.String);
  return {
    environments,
    selectedEnvironmentId: resolveSelectedSidebarEnvironmentId({
      environments,
      primaryEnvironmentId,
      stored,
    }),
    select: (environmentId) => setStored(environmentId ?? ALL_ENVIRONMENTS),
  };
}

export function SidebarEnvironmentPicker(props: {
  readonly selection: SidebarEnvironmentSelection;
  readonly machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly onSelect: (environmentId: EnvironmentId | null) => void;
}) {
  const gt = useGT();
  const { environments, selectedEnvironmentId } = props.selection;
  if (environments.length < 2) return null;
  const allLabel = gt("All");
  const selected = environments.find(
    (environment) => environment.environmentId === selectedEnvironmentId,
  );
  const machineIcon = (environmentId: EnvironmentId) => (
    <EnvironmentMachineIcon
      aria-hidden
      kind={props.machineByEnvironmentId.get(environmentId) ?? "server"}
      className="size-3 shrink-0"
    />
  );
  return (
    <Select
      value={selected?.environmentId ?? ALL_ENVIRONMENTS}
      onValueChange={(value) => {
        if (value === ALL_ENVIRONMENTS) {
          props.onSelect(null);
          return;
        }
        const option = environments.find((environment) => environment.environmentId === value);
        if (option) props.onSelect(option.environmentId);
      }}
    >
      <SelectTrigger
        size="compact"
        variant="ghost"
        className="mb-1.5 w-full min-w-0"
        aria-label={gt("Devices")}
        title={selected?.label ?? allLabel}
      >
        {selected ? machineIcon(selected.environmentId) : null}
        <SelectValue>{selected?.label ?? allLabel}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        <SelectItem value={ALL_ENVIRONMENTS}>{allLabel}</SelectItem>
        {environments.map((environment) => (
          <SelectItem key={environment.environmentId} value={environment.environmentId}>
            {machineIcon(environment.environmentId)}
            <span className="truncate">{environment.label}</span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
