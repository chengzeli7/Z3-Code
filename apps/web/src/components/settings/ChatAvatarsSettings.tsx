import {
  DEFAULT_UNIFIED_SETTINGS,
  type ChatAvatarShape,
  type UserAvatarPreset,
} from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";
import { UploadIcon, UserRoundIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { formatBytes } from "../../lib/formatBytes";
import { GeometricPresetArtwork, ModelAvatar, UserAvatar } from "../chat/ChatAvatar";
import {
  USER_AVATAR_PRESETS,
  compressAvatarImageFile,
  displayAvatarInitials,
  estimateDataUrlBytes,
  normalizeAvatarInitialsInput,
  userAvatarPresetMeta,
} from "../chat/chatAvatar.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

function ChatAvatarLivePreview({
  enabled,
  shape,
  preset,
  initials,
  image,
}: {
  readonly enabled: boolean;
  readonly shape: ChatAvatarShape;
  readonly preset: UserAvatarPreset;
  readonly initials: string;
  readonly image: string | null;
}) {
  const gt = useGT();

  return (
    <div className="px-3 pt-3 pb-1 sm:px-4" aria-label={gt`Chat avatar preview`}>
      <div className="rounded-lg border border-border/70 bg-background/70 px-14 py-3.5">
        <div className="flex flex-col gap-3">
          <div className="relative flex justify-end">
            <div className="max-w-[82%] rounded-2xl bg-message px-3 py-1.5 text-xs text-message-foreground">
              {gt`How do the chat avatars look?`}
            </div>
            {enabled ? (
              <div className="pointer-events-none absolute -end-10 top-0.5" aria-hidden="true">
                <UserAvatar shape={shape} preset={preset} initials={initials} image={image} />
              </div>
            ) : null}
          </div>

          <div className="relative flex items-start">
            {enabled ? (
              <div className="pointer-events-none absolute -start-10 top-0.5" aria-hidden="true">
                <ModelAvatar brand="gemini" />
              </div>
            ) : null}
            <div className="space-y-1.5 text-xs leading-relaxed text-foreground">
              <p>{gt`Clean and balanced. Model icons update per turn, while your avatar stays on your messages.`}</p>
              <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <span>{gt`Brand icons:`}</span>
                <span className="inline-flex items-center gap-1.5" aria-hidden="true">
                  <ModelAvatar brand="gemini" size="xs" />
                  <ModelAvatar brand="openai" size="xs" />
                  <ModelAvatar brand="claude" size="xs" />
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ChatAvatarsSection() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

  const shape = settings.chatAvatarShape;
  const preset = settings.userAvatarPreset;
  const initials = settings.userAvatarInitials;
  const image = settings.userAvatarImage;
  const presetMeta = userAvatarPresetMeta(preset);
  const displayedInitials = displayAvatarInitials(initials);

  const userAvatarCustomized =
    image !== DEFAULT_UNIFIED_SETTINGS.userAvatarImage ||
    preset !== DEFAULT_UNIFIED_SETTINGS.userAvatarPreset ||
    initials !== DEFAULT_UNIFIED_SETTINGS.userAvatarInitials;

  const imageBytes = image ? estimateDataUrlBytes(image) : 0;
  const presetName = m(presetMeta.label);
  const currentAvatarLabel = image
    ? gt`Custom image`
    : presetMeta.geometric || !displayedInitials
      ? gt`Preset · ${{ name: presetName }}`
      : gt`Preset · ${{ name: presetName }} (${{ initials: displayedInitials }})`;
  const currentAvatarMeta = image
    ? gt`Cropped to 128×128 · ${{ size: formatBytes(imageBytes) }}`
    : gt`Built-in · 0 KB stored`;

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setUploading(true);
    void compressAvatarImageFile(file).then(
      (result) => {
        setUploading(false);
        updateSettings({ userAvatarImage: result.dataUrl });
      },
      () => {
        setUploading(false);
        toastManager.add({
          type: "error",
          title: gt`Could not use image`,
          description: gt`Choose a PNG, JPEG, or WebP image.`,
        });
      },
    );
  };

  const handleSelectPreset = (nextPreset: UserAvatarPreset) => {
    updateSettings({
      userAvatarPreset: nextPreset,
      userAvatarImage: null,
    });
  };

  const handleInitialsChange = (nextValue: string) => {
    const normalized = normalizeAvatarInitialsInput(nextValue);
    updateSettings({
      userAvatarInitials: normalized,
      ...(image !== null ? { userAvatarImage: null } : {}),
      ...(preset === "geometric"
        ? { userAvatarPreset: DEFAULT_UNIFIED_SETTINGS.userAvatarPreset }
        : {}),
    });
  };

  const handleResetUserAvatar = () => {
    updateSettings({
      userAvatarImage: DEFAULT_UNIFIED_SETTINGS.userAvatarImage,
      userAvatarPreset: DEFAULT_UNIFIED_SETTINGS.userAvatarPreset,
      userAvatarInitials: DEFAULT_UNIFIED_SETTINGS.userAvatarInitials,
    });
  };

  return (
    <SettingsSection id="appearance-avatars" title={gt`Chat avatars`}>
      <ChatAvatarLivePreview
        enabled={settings.chatAvatarsEnabled}
        shape={shape}
        preset={preset}
        initials={initials}
        image={image}
      />

      <SettingsRow
        {...searchableSetting("chat-avatars")}
        title={gt`Show chat avatars`}
        description={gt`Display model brand icons and your avatar in the outer margins on wide screens. Automatically hidden in narrow or split views.`}
        resetAction={
          settings.chatAvatarsEnabled !== DEFAULT_UNIFIED_SETTINGS.chatAvatarsEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset chat avatars to default`}
              onClick={() =>
                updateSettings({
                  chatAvatarsEnabled: DEFAULT_UNIFIED_SETTINGS.chatAvatarsEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.chatAvatarsEnabled}
            onCheckedChange={(checked) => updateSettings({ chatAvatarsEnabled: Boolean(checked) })}
            aria-label={gt`Show chat avatars`}
          />
        }
      />

      <SettingsRow
        title={gt`Avatar shape`}
        description={gt`Choose between a rounded square or circle frame for your avatar.`}
        resetAction={
          shape !== DEFAULT_UNIFIED_SETTINGS.chatAvatarShape ? (
            <SettingResetButton
              ariaLabel={gt`Reset avatar shape to default`}
              onClick={() =>
                updateSettings({ chatAvatarShape: DEFAULT_UNIFIED_SETTINGS.chatAvatarShape })
              }
            />
          ) : null
        }
        control={
          <ToggleGroup
            value={[shape]}
            onValueChange={(values) => {
              const next = values[0];
              if (next === "squircle" || next === "circle") {
                updateSettings({ chatAvatarShape: next });
              }
            }}
            aria-label={gt`Avatar shape`}
          >
            <Toggle value="squircle">{gt`Rounded square`}</Toggle>
            <Toggle value="circle">{gt`Circle`}</Toggle>
          </ToggleGroup>
        }
      />

      <SettingsRow
        title={gt`Your avatar`}
        description={gt`Shown beside your own messages. Upload an image (cropped and compressed to 128×128) or pick a built-in badge.`}
        resetAction={
          userAvatarCustomized ? (
            <SettingResetButton
              ariaLabel={gt`Reset your avatar to default`}
              onClick={handleResetUserAvatar}
            />
          ) : null
        }
      >
        <div className="mt-3 mb-2 rounded-lg border border-border/70 bg-muted/25 p-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <UserAvatar
                shape={shape}
                preset={preset}
                initials={initials}
                image={image}
                size="lg"
              />
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-foreground">{currentAvatarLabel}</p>
                <p className="text-2xs text-muted-foreground tabular-nums">{currentAvatarMeta}</p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                onChange={handleFileChange}
                className="sr-only"
                aria-label={gt`Upload avatar image`}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadIcon aria-hidden="true" />
                {uploading ? gt`Processing…` : gt`Upload image`}
              </Button>
              {userAvatarCustomized ? (
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="sm"
                  onClick={handleResetUserAvatar}
                >
                  {gt`Reset to default`}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
            <div
              className="flex flex-wrap items-center gap-2"
              role="group"
              aria-label={gt`Avatar presets`}
            >
              {USER_AVATAR_PRESETS.map((item) => {
                const selected = image === null && preset === item.id;
                const itemLabel = m(item.label);
                return (
                  <SharedTooltipTrigger
                    key={item.id}
                    label={itemLabel}
                    render={
                      <button
                        type="button"
                        aria-label={itemLabel}
                        aria-pressed={selected}
                        onClick={() => handleSelectPreset(item.id)}
                        className={cn(
                          "flex size-8 cursor-pointer items-center justify-center overflow-hidden border p-0.5 transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          shape === "circle" ? "rounded-full" : "rounded-lg",
                          selected ? "border-primary bg-primary/15" : "border-border/80",
                        )}
                      />
                    }
                  >
                    <span
                      className={cn(
                        "flex size-full items-center justify-center overflow-hidden",
                        shape === "circle" ? "rounded-full" : "rounded-md",
                      )}
                    >
                      {item.geometric ? (
                        <GeometricPresetArtwork />
                      ) : (
                        <span
                          className={cn(
                            "flex size-full items-center justify-center font-semibold tracking-tight text-white",
                            item.swatchClassName,
                            displayedInitials.length > 1 ? "text-2xs" : "text-xs",
                          )}
                        >
                          {displayedInitials || (
                            <UserRoundIcon className="size-3.5" aria-hidden="true" />
                          )}
                        </span>
                      )}
                    </span>
                  </SharedTooltipTrigger>
                );
              })}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <span>{gt`Badge text`}</span>
              <div className="w-16">
                <Input
                  size="compact"
                  value={initials}
                  onValueChange={handleInitialsChange}
                  maxLength={4}
                  placeholder={gt({ context: "placeholder for 1-2 character avatar initials" })`Me`}
                  aria-label={gt`Avatar badge text`}
                />
              </div>
            </label>
          </div>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
