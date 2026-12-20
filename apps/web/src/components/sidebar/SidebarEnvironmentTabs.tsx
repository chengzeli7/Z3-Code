import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect } from "react";
import * as Schema from "effect/Schema";
import { getLocalStorageItem, removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { PERSISTED_STATE_KEY, useUiStateStore } from "../../uiStateStore";
import { useEnvironmentIdentities } from "../../state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const LEGACY_PICKER_KEY = "zecode:sidebar:environment-picker:v2";
const ALL_ENVIRONMENTS = "all-environments";

interface SidebarEnvironmentSelection {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly excluded: ReadonlyArray<EnvironmentId>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly select: (environmentId: EnvironmentId | null) => void;
}

function selectedId(
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
  excluded: ReadonlyArray<EnvironmentId>,
): EnvironmentId | null {
  if (environments.length < 2) return null;
  const visible = environments.filter(({ environmentId }) => !excluded.includes(environmentId));
  return visible.length === 1 ? visible[0]!.environmentId : null;
}

export function readSelectedSidebarEnvironmentId(
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
  _primaryEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  return selectedId(environments, useUiStateStore.getState().sidebarExcludedEnvironmentIds);
}

export function useSidebarEnvironmentSelection(
  primaryEnvironmentId: EnvironmentId | null,
  migrate = false,
): SidebarEnvironmentSelection {
  const environments = useEnvironmentIdentities();
  const excluded = useUiStateStore((state) => state.sidebarExcludedEnvironmentIds);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- import the legacy device key only once both local and linked identities are available
  useEffect(() => {
    if (!migrate || environments.length < 2 || excluded.length !== 0) return;
    try {
      const legacy = getLocalStorageItem(LEGACY_PICKER_KEY, Schema.String);
      if (legacy === null) return;
      const saved = getLocalStorageItem(PERSISTED_STATE_KEY, Schema.Unknown);
      if (saved && typeof saved === "object" && "sidebarExcludedEnvironmentIds" in saved) return;
      const selected =
        environments.find((item) => item.environmentId === legacy)?.environmentId ??
        primaryEnvironmentId;
      if (
        legacy !== ALL_ENVIRONMENTS &&
        selected !== null &&
        environments.some((item) => item.environmentId === selected)
      ) {
        useUiStateStore.setState({
          sidebarExcludedEnvironmentIds: environments.flatMap(({ environmentId }) =>
            environmentId === selected ? [] : [environmentId],
          ),
        });
      }
      removeLocalStorageItem(LEGACY_PICKER_KEY);
    } catch {
      // Storage can be disabled. The native filter remains usable in memory.
    }
  }, [migrate, environments, primaryEnvironmentId, excluded]);
  return {
    environments,
    excluded,
    selectedEnvironmentId: selectedId(environments, excluded),
    select: (id) =>
      useUiStateStore.setState({
        sidebarExcludedEnvironmentIds: environments.flatMap(({ environmentId }) =>
          id !== null && id !== environmentId ? [environmentId] : [],
        ),
      }),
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
  const allLabel = gt`All`;
  const visible = environments.filter(
    (entry) => !props.selection.excluded.includes(entry.environmentId),
  );
  const partial = visible.length !== environments.length && visible.length !== 1;
  const label = partial
    ? visible.map((entry) => entry.label).join(", ") || gt`No environments`
    : allLabel;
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
      value={partial ? null : (selected?.environmentId ?? ALL_ENVIRONMENTS)}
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
        aria-label={gt`Devices`}
        title={selected?.label ?? label}
      >
        {selected ? machineIcon(selected.environmentId) : null}
        <SelectValue>{selected?.label ?? label}</SelectValue>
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
