import type {
  ClientSettingsPatch,
  GitConfigImportCategory,
  GitConfigImportSettingEntry,
  ServerPreviewGitConfigImportResult,
} from "@t3tools/contracts";
import { msg } from "gt-react";

export const GIT_CONFIG_CATEGORY_ORDER: ReadonlyArray<GitConfigImportCategory> = [
  "display",
  "notifications",
  "workbench",
];

export const GIT_CONFIG_CATEGORY_LABELS: Readonly<Record<GitConfigImportCategory, string>> = {
  display: msg("Display & appearance"),
  notifications: msg("Notifications & Do Not Disturb"),
  workbench: msg("Workbench & chat"),
};

export function groupGitConfigImportEntries(
  entries: ReadonlyArray<GitConfigImportSettingEntry>,
): ReadonlyArray<{
  readonly category: GitConfigImportCategory;
  readonly entries: ReadonlyArray<GitConfigImportSettingEntry>;
}> {
  return GIT_CONFIG_CATEGORY_ORDER.map((category) => ({
    category,
    entries: entries.filter((entry) => entry.category === category),
  })).filter((group) => group.entries.length > 0);
}

export function buildSelectedGitConfigPatch(
  preview: ServerPreviewGitConfigImportResult,
  selectedKeys: ReadonlySet<string>,
): ClientSettingsPatch {
  const result: Record<string, unknown> = {};
  const sourcePatch = preview.clientSettingsPatch as Record<string, unknown>;
  for (const entry of preview.importedEntries) {
    if (!selectedKeys.has(entry.key)) continue;
    if (Object.hasOwn(sourcePatch, entry.key) && sourcePatch[entry.key] !== undefined) {
      result[entry.key] = sourcePatch[entry.key];
    }
  }
  return result as ClientSettingsPatch;
}
