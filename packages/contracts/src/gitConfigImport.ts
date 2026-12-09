import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ClientSettingsPatch } from "./settings.ts";

export const GitConfigImportCategory = Schema.Literals(["display", "notifications", "workbench"]);
export type GitConfigImportCategory = typeof GitConfigImportCategory.Type;

export const GitConfigImportSettingEntry = Schema.Struct({
  key: Schema.String,
  category: GitConfigImportCategory,
  valuePreview: Schema.String,
});
export type GitConfigImportSettingEntry = typeof GitConfigImportSettingEntry.Type;

export const GitConfigImportManifestRole = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.String,
  description: Schema.optional(Schema.String),
});
export type GitConfigImportManifestRole = typeof GitConfigImportManifestRole.Type;

export const GitConfigImportManifest = Schema.Struct({
  path: Schema.String,
  name: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  roles: Schema.Array(GitConfigImportManifestRole),
});
export type GitConfigImportManifest = typeof GitConfigImportManifest.Type;

export const ServerPreviewGitConfigImportInput = Schema.Struct({
  source: TrimmedNonEmptyString,
  branch: Schema.optional(TrimmedNonEmptyString),
});
export type ServerPreviewGitConfigImportInput = typeof ServerPreviewGitConfigImportInput.Type;

export const ServerPreviewGitConfigImportResult = Schema.Struct({
  source: Schema.String,
  sourceKind: Schema.Literals(["git", "local"]),
  resolvedRef: Schema.NullOr(Schema.String),
  clientSettingsPath: Schema.NullOr(Schema.String),
  clientSettingsPatch: ClientSettingsPatch,
  importedEntries: Schema.Array(GitConfigImportSettingEntry),
  skippedKeys: Schema.Array(Schema.String),
  manifest: Schema.NullOr(GitConfigImportManifest),
  detectedScripts: Schema.Array(Schema.String),
});
export type ServerPreviewGitConfigImportResult = typeof ServerPreviewGitConfigImportResult.Type;

export class ServerPreviewGitConfigImportError extends Schema.TaggedError<ServerPreviewGitConfigImportError>()(
  "ServerPreviewGitConfigImportError",
  {
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
