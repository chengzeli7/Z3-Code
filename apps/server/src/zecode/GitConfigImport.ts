import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  ClientSettingsPatch,
  type GitConfigImportCategory,
  type GitConfigImportManifest,
  type GitConfigImportManifestRole,
  type GitConfigImportSettingEntry,
  ServerPreviewGitConfigImportError,
  type ServerPreviewGitConfigImportInput,
  type ServerPreviewGitConfigImportResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";

const decodeClientSettingsPatch = Schema.decodeUnknownOption(ClientSettingsPatch);

const MAX_SCAN_DEPTH = 4;
const MAX_SCAN_ENTRIES = 500;
const MAX_DETECTED_SCRIPTS = 50;
const MAX_CONFIG_FILE_BYTES = 512 * 1024;

const CLIENT_SETTINGS_CANDIDATES = [
  "client-settings.json",
  ".z3-code/client-settings.json",
  "z3-code/client-settings.json",
  "config/client-settings.json",
  "settings/client-settings.json",
  "z3-config.json",
] as const;

const MANIFEST_CANDIDATES = [
  "manifest.json",
  ".z3-code/manifest.json",
  "z3-code/manifest.json",
  "config/manifest.json",
] as const;

const SCRIPT_EXTENSIONS = new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".bat",
  ".cmd",
  ".command",
  ".py",
  ".rb",
  ".pl",
  ".mjs",
  ".cjs",
  ".js",
  ".ts",
]);

const SCRIPT_BASENAMES = new Set(["makefile", "justfile", "install", "setup", "bootstrap", "init"]);

const SKIPPED_DIRECTORIES = new Set([".git", "node_modules", ".venv", "dist", "build"]);

/**
 * Safe client preference whitelist: UI, appearance, notification/DND mute, and workbench defaults.
 * Secrets, credentials, binary paths, browser profiles, and arbitrary commands are never imported.
 */
export const SAFE_CLIENT_SETTINGS_WHITELIST: Readonly<Record<string, GitConfigImportCategory>> = {
  // Display & appearance
  language: "display",
  timestampFormat: "display",
  chatWidth: "display",
  htmlPreviewWidth: "display",
  appearanceContrast: "display",
  panelAnimationDurationMs: "display",
  glassOpacity: "display",
  fontSizeInterface: "display",
  fontSizePrompt: "display",
  fontSizeCode: "display",
  fontSizeTerminal: "display",
  fontFamilyCode: "display",
  fontFamilyComposer: "display",
  fontFamilySans: "display",
  fontFamilyTerminal: "display",
  fontSmoothing: "display",
  wordWrap: "display",
  mathRenderingEnabled: "display",
  chatAvatarsEnabled: "display",
  chatAvatarShape: "display",
  diffColorScheme: "display",
  diffLayout: "display",
  diffFilesCollapsed: "display",
  diffIgnoreWhitespace: "display",

  // Notifications & Do Not Disturb
  notificationMode: "notifications",
  inAppNotificationsEnabled: "notifications",
  mutedThreadKeys: "notifications",
  mutedScheduledTaskKeys: "notifications",

  // Workbench & chat ergonomics
  sendShortcut: "workbench",
  followUpBehavior: "workbench",
  composerRichTextEnabled: "workbench",
  showSkillsInSlashMenu: "workbench",
  toolCallVisibility: "workbench",
  effortDisplay: "workbench",
  sidebarWorkingShelfEnabled: "workbench",
  sidebarProjectGroupingMode: "workbench",
  sidebarProjectSortOrder: "workbench",
  sidebarThreadSortOrder: "workbench",
  confirmQuit: "workbench",
  confirmThreadArchive: "workbench",
  confirmTerminalClose: "workbench",
  confirmThreadDelete: "workbench",
  confirmThreadUnpin: "workbench",
  pullRequestLinksOpenInApp: "workbench",
  persistComposerContextStrip: "workbench",
  threadDetailsItems: "workbench",
  threadDetailsOrder: "workbench",
  sidebarRowLayout: "workbench",
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatValuePreview(value: unknown): string {
  if (typeof value === "string") {
    return value.length > 64 ? `${value.slice(0, 61)}...` : value || '""';
  }
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `${value.length} item${value.length === 1 ? "" : "s"}`;
  }
  if (isPlainRecord(value)) {
    const count = Object.keys(value).length;
    return `${count} field${count === 1 ? "" : "s"}`;
  }
  return String(value);
}

export function extractSafeClientSettings(raw: unknown): {
  readonly patch: ClientSettingsPatch;
  readonly entries: ReadonlyArray<GitConfigImportSettingEntry>;
  readonly skippedKeys: ReadonlyArray<string>;
} {
  if (!isPlainRecord(raw)) {
    return { patch: {}, entries: [], skippedKeys: [] };
  }
  const sourceRecord = isPlainRecord(raw.clientSettings)
    ? raw.clientSettings
    : isPlainRecord(raw["client-settings"])
      ? raw["client-settings"]
      : raw;

  const patch: Record<string, unknown> = {};
  const entries: Array<GitConfigImportSettingEntry> = [];
  const skippedKeys: Array<string> = [];

  for (const [key, value] of Object.entries(sourceRecord)) {
    const category = Object.hasOwn(SAFE_CLIENT_SETTINGS_WHITELIST, key)
      ? SAFE_CLIENT_SETTINGS_WHITELIST[key]
      : undefined;
    if (category === undefined) {
      skippedKeys.push(key);
      continue;
    }
    const decoded = decodeClientSettingsPatch({ [key]: value });
    if (Option.isNone(decoded)) {
      skippedKeys.push(key);
      continue;
    }
    const validatedValue = (decoded.value as Record<string, unknown>)[key];
    if (validatedValue === undefined) {
      skippedKeys.push(key);
      continue;
    }
    patch[key] = validatedValue;
    entries.push({
      key,
      category,
      valuePreview: formatValuePreview(validatedValue),
    });
  }

  return {
    patch: patch as ClientSettingsPatch,
    entries,
    skippedKeys,
  };
}

export function parseManifestMetadata(
  relativePath: string,
  raw: unknown,
): GitConfigImportManifest | null {
  if (!isPlainRecord(raw)) return null;
  const readString = (value: unknown): string | null =>
    typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

  const name = readString(raw.name) ?? readString(raw.title);
  const description = readString(raw.description);
  const version = readString(raw.version);

  const roles: Array<GitConfigImportManifestRole> = [];
  const rawRoles = Array.isArray(raw.roles)
    ? raw.roles
    : Array.isArray(raw.profiles)
      ? raw.profiles
      : [];
  for (const item of rawRoles) {
    if (typeof item === "string" && item.trim().length > 0) {
      roles.push({ name: item.trim() });
      continue;
    }
    if (!isPlainRecord(item)) continue;
    const roleName = readString(item.name) ?? readString(item.title) ?? readString(item.id);
    if (!roleName) continue;
    const id = readString(item.id) ?? undefined;
    const roleDescription = readString(item.description) ?? undefined;
    roles.push({
      ...(id ? { id } : {}),
      name: roleName,
      ...(roleDescription ? { description: roleDescription } : {}),
    });
  }

  if (name === null && description === null && version === null && roles.length === 0) {
    return null;
  }

  return {
    path: relativePath,
    name,
    description,
    version,
    roles,
  };
}

export function isExecutableScriptPath(relativePath: string, hasShebang = false): boolean {
  if (hasShebang) return true;
  const normalized = relativePath.replaceAll("\\", "/");
  const baseName = NodePath.posix.basename(normalized).toLowerCase();
  if (SCRIPT_BASENAMES.has(baseName)) return true;
  const ext = NodePath.posix.extname(baseName);
  return SCRIPT_EXTENSIONS.has(ext);
}

export function isRemoteGitSource(source: string): boolean {
  const trimmed = source.trim();
  if (trimmed.length === 0 || trimmed.startsWith("-") || trimmed.includes("\u0000")) {
    return false;
  }
  return (
    /^https?:\/\//i.test(trimmed) ||
    /^ssh:\/\//i.test(trimmed) ||
    /^file:\/\//i.test(trimmed) ||
    /^git@[^:\s]+:.+/.test(trimmed)
  );
}

function expandHomePath(inputPath: string): string {
  if (inputPath === "~") return NodeOS.homedir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return NodePath.join(NodeOS.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

async function readSmallJsonFile(rootDir: string, relativePath: string): Promise<unknown | null> {
  const fullPath = NodePath.resolve(rootDir, relativePath);
  const rel = NodePath.relative(rootDir, fullPath);
  if (rel.startsWith("..") || NodePath.isAbsolute(rel)) return null;
  try {
    const stat = await NodeFSP.lstat(fullPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_CONFIG_FILE_BYTES) {
      return null;
    }
    const content = await NodeFSP.readFile(fullPath, "utf8");
    return JSON.parse(content) as unknown;
  } catch {
    return null;
  }
}

async function fileStartsWithShebang(fullPath: string): Promise<boolean> {
  let handle: NodeFSP.FileHandle | null = null;
  try {
    handle = await NodeFSP.open(fullPath, "r");
    const buffer = Buffer.alloc(2);
    const { bytesRead } = await handle.read(buffer, 0, 2, 0);
    return bytesRead === 2 && buffer[0] === 0x23 && buffer[1] === 0x21;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function scanRepositoryScripts(rootDir: string): Promise<ReadonlyArray<string>> {
  const scripts: Array<string> = [];
  let visited = 0;

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (
      depth > MAX_SCAN_DEPTH ||
      visited >= MAX_SCAN_ENTRIES ||
      scripts.length >= MAX_DETECTED_SCRIPTS
    ) {
      return;
    }
    let entries;
    try {
      entries = await NodeFSP.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (visited >= MAX_SCAN_ENTRIES || scripts.length >= MAX_DETECTED_SCRIPTS) break;
      if (entry.isSymbolicLink()) continue;
      visited += 1;
      const fullPath = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        await walk(fullPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const relPath = NodePath.relative(rootDir, fullPath).replaceAll("\\", "/");
      if (isExecutableScriptPath(relPath)) {
        scripts.push(relPath);
        continue;
      }
      try {
        const stat = await NodeFSP.lstat(fullPath);
        const executableBit = (stat.mode & 0o111) !== 0;
        if (
          executableBit ||
          (stat.size <= MAX_CONFIG_FILE_BYTES && (await fileStartsWithShebang(fullPath)))
        ) {
          scripts.push(relPath);
        }
      } catch {
        // Skip unreadable entries during best-effort script scan.
      }
    }
  };

  await walk(rootDir, 0);
  scripts.sort((a, b) => a.localeCompare(b));
  return scripts;
}

export async function inspectConfigDirectoryReadOnly(
  rootDir: string,
  meta: {
    readonly source: string;
    readonly sourceKind: "git" | "local";
    readonly resolvedRef: string | null;
  },
): Promise<ServerPreviewGitConfigImportResult> {
  let clientSettingsPath: string | null = null;
  let clientSettingsRaw: unknown = null;
  for (const candidate of CLIENT_SETTINGS_CANDIDATES) {
    const parsed = await readSmallJsonFile(rootDir, candidate);
    if (parsed !== null) {
      clientSettingsPath = candidate;
      clientSettingsRaw = parsed;
      break;
    }
  }

  let manifest: GitConfigImportManifest | null = null;
  for (const candidate of MANIFEST_CANDIDATES) {
    const parsed = await readSmallJsonFile(rootDir, candidate);
    if (parsed !== null) {
      const metadata = parseManifestMetadata(candidate, parsed);
      if (metadata !== null) {
        manifest = metadata;
        break;
      }
    }
  }

  const extracted = extractSafeClientSettings(clientSettingsRaw);
  const detectedScripts = await scanRepositoryScripts(rootDir);

  return {
    source: meta.source,
    sourceKind: meta.sourceKind,
    resolvedRef: meta.resolvedRef,
    clientSettingsPath,
    clientSettingsPatch: extracted.patch,
    importedEntries: [...extracted.entries],
    skippedKeys: [...extracted.skippedKeys],
    manifest,
    detectedScripts: [...detectedScripts],
  };
}

export class GitConfigImport extends Context.Service<
  GitConfigImport,
  {
    readonly preview: (
      input: ServerPreviewGitConfigImportInput,
    ) => Effect.Effect<ServerPreviewGitConfigImportResult, ServerPreviewGitConfigImportError>;
  }
>()("t3/zecode/GitConfigImport") {}

const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;

  const preview = Effect.fn("GitConfigImport.preview")(function* (
    input: ServerPreviewGitConfigImportInput,
  ) {
    const source = input.source.trim();
    const branch = input.branch?.trim();
    if (source.startsWith("-") || source.includes("\u0000")) {
      return yield* new ServerPreviewGitConfigImportError({
        detail: "Invalid repository URL or local folder path.",
      });
    }
    if (branch !== undefined && (branch.startsWith("-") || branch.includes("\u0000"))) {
      return yield* new ServerPreviewGitConfigImportError({
        detail: "Invalid branch name.",
      });
    }

    const expandedLocal = NodePath.resolve(expandHomePath(source));
    const localStat = yield* Effect.tryPromise(() => NodeFSP.stat(expandedLocal)).pipe(
      Effect.option,
    );

    if (Option.isSome(localStat)) {
      if (!localStat.value.isDirectory()) {
        return yield* new ServerPreviewGitConfigImportError({
          detail: "The specified local path is not a directory.",
        });
      }
      return yield* Effect.tryPromise({
        try: () =>
          inspectConfigDirectoryReadOnly(expandedLocal, {
            source,
            sourceKind: "local",
            resolvedRef: null,
          }),
        catch: (cause) =>
          new ServerPreviewGitConfigImportError({
            detail: "Could not read configuration files from the local directory.",
            cause,
          }),
      });
    }

    if (!isRemoteGitSource(source)) {
      return yield* new ServerPreviewGitConfigImportError({
        detail:
          "Enter an existing local folder path or a valid Git repository URL (https://, ssh://, git@, or file://).",
      });
    }

    const tempRoot = yield* Effect.tryPromise({
      try: () => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "z3-config-import-")),
      catch: (cause) =>
        new ServerPreviewGitConfigImportError({
          detail: "Could not create a temporary directory to preview the repository.",
          cause,
        }),
    });

    const cloneDir = NodePath.join(tempRoot, "repo");
    const runCloneAndInspect = Effect.gen(function* () {
      const args = [
        "clone",
        "--depth",
        "1",
        "--single-branch",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.symlinks=false",
        "-c",
        "filter.lfs.smudge=",
        "-c",
        "filter.lfs.process=",
        "-c",
        "protocol.ext.allow=never",
        ...(branch ? ["--branch", branch] : []),
        "--",
        source,
        cloneDir,
      ];
      const cloned = yield* processes
        .run({
          command: "git",
          args,
          cwd: tempRoot,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: "0",
          },
          timeout: "45 seconds",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ServerPreviewGitConfigImportError({
                detail: "Could not clone the Git repository for read-only preview.",
                cause,
              }),
          ),
        );

      if (cloned.code !== 0) {
        const stderr = cloned.stderr.trim();
        return yield* new ServerPreviewGitConfigImportError({
          detail: stderr
            ? `Git clone failed: ${stderr.split("\n")[0]}`
            : "Git clone failed. Check the repository URL and access permissions.",
        });
      }

      const headSha = yield* processes
        .run({
          command: "git",
          args: ["rev-parse", "--short", "HEAD"],
          cwd: cloneDir,
          timeout: "5 seconds",
        })
        .pipe(
          Effect.map((result) => (result.code === 0 ? result.stdout.trim() || null : null)),
          Effect.catch(() => Effect.succeed(null)),
        );

      return yield* Effect.tryPromise({
        try: () =>
          inspectConfigDirectoryReadOnly(cloneDir, {
            source,
            sourceKind: "git",
            resolvedRef: headSha,
          }),
        catch: (cause) =>
          new ServerPreviewGitConfigImportError({
            detail: "Could not inspect configuration files in the cloned repository.",
            cause,
          }),
      });
    });

    return yield* runCloneAndInspect.pipe(
      Effect.ensuring(
        Effect.tryPromise(() => NodeFSP.rm(tempRoot, { recursive: true, force: true })).pipe(
          Effect.ignore,
        ),
      ),
    );
  });

  return GitConfigImport.of({ preview });
});

export const layer = Layer.effect(GitConfigImport, make);
