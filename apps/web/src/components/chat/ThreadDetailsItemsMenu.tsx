import type { ServerProvider } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import {
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../ui/menu";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  isDefaultThreadDetailsSettings,
  resolveThreadDetailsVisibility,
  RESET_THREAD_DETAILS_ITEMS,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
  toggleThreadDetailsUsageProvider,
} from "./threadDetailsItems";
import { collectConfigurableUsageProviders } from "./ThreadDetailsUsage.logic";

/** Menu body that shows and hides thread details items. The card's context menu and Settings share it. */
export function ThreadDetailsItemsMenuItems({
  providers,
}: {
  readonly providers?: readonly ServerProvider[] | undefined;
} = {}) {
  const visibility = useClientSettings(resolveThreadDetailsVisibility);
  const pinnedUsageProviders = useClientSettings(
    (settings) => settings.threadDetailsUsageProviders,
  );
  const isDefault = useClientSettings(isDefaultThreadDetailsSettings);
  const environmentProviders = useEnvironmentProviders();
  const m = useMessages();
  const configurableProviders = collectConfigurableUsageProviders(
    providers ?? Array.from(environmentProviders.values()).flat(),
  );
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>
          <T>Show in thread details</T>
        </MenuGroupLabel>
        {THREAD_DETAILS_ITEMS.map((item) => (
          <MenuCheckboxItem
            key={item.id}
            checked={visibility[item.id]}
            onCheckedChange={(checked) =>
              updateClientSettings({
                threadDetailsItems: setThreadDetailsItem(getClientSettings(), item, checked),
              })
            }
          >
            {m(item.label)}
          </MenuCheckboxItem>
        ))}
      </MenuGroup>
      {configurableProviders.length > 0 ? (
        <>
          <MenuSeparator />
          <MenuSub>
            <MenuSubTrigger>
              <T>Pinned usage limits</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              {configurableProviders.map((provider) => (
                <MenuCheckboxItem
                  key={provider.instanceId}
                  checked={pinnedUsageProviders.includes(provider.instanceId)}
                  onCheckedChange={(checked) => {
                    const current = getClientSettings();
                    const nextPinned = toggleThreadDetailsUsageProvider(
                      current.threadDetailsUsageProviders,
                      provider.instanceId,
                      checked,
                    );
                    const usageItem = THREAD_DETAILS_ITEMS.find((item) => item.id === "usage");
                    updateClientSettings({
                      threadDetailsUsageProviders: nextPinned,
                      ...(checked && usageItem && !resolveThreadDetailsVisibility(current).usage
                        ? { threadDetailsItems: setThreadDetailsItem(current, usageItem, true) }
                        : {}),
                    });
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <ProviderInstanceIcon
                      driverKind={provider.driver}
                      displayName={provider.label}
                      accentColor={provider.accentColor}
                      acpRegistryIconUrl={provider.iconUrl}
                      size="compact"
                      iconClassName="size-3.5"
                      className="z-0"
                    />
                    <span className="truncate">{provider.label}</span>
                  </span>
                </MenuCheckboxItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
        </>
      ) : null}
      <MenuSeparator />
      <MenuItem
        disabled={isDefault}
        onClick={() => updateClientSettings(RESET_THREAD_DETAILS_ITEMS)}
      >
        <T>Reset to default</T>
      </MenuItem>
    </>
  );
}
