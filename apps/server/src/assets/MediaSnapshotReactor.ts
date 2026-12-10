// @effect-diagnostics nodeBuiltinImport:off - fileURLToPath converts file:// image URLs cleanly across OSes.
import * as NodeURL from "node:url";

import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { toHostDrivePath } from "../workspace/hostDrivePath.ts";
import * as MediaSnapshotStore from "./MediaSnapshotStore.ts";

const MAX_EXTRACTED_PATHS_PER_ITEM = 32;
const MARKDOWN_IMAGE_PATTERN =
  /!\[[^\]]*\]\(\s*(?:<([^>\r\n]+)>|([^\s)\r\n]+))(?:\s+["'(][^)\r\n]*)?\s*\)/g;
const HTML_IMG_SRC_PATTERN = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)')/gi;
const TOOL_INPUT_PATH_KEYS = [
  "file_path",
  "path",
  "filePath",
  "Path",
  "image_path",
  "imagePath",
] as const;

function normalizeExtractedDestination(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 4096 || /[\0\r\n]/.test(trimmed)) return null;
  if (/^(?:https?:|data:|blob:|mailto:|javascript:|\/\/)/i.test(trimmed)) return null;

  let candidate = trimmed;
  if (/^file:/i.test(candidate)) {
    try {
      candidate = NodeURL.fileURLToPath(candidate);
    } catch {
      return null;
    }
  } else {
    candidate = candidate.split(/[?#]/, 1)[0] ?? "";
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep literal path when it contains an unescaped percent sign.
    }
  }
  return MediaSnapshotStore.isSnapshotableImagePath(candidate) ? candidate : null;
}

function extractSnapshotImagePathsFromTurnItem(
  item: OrchestrationV2TurnItem,
): ReadonlyArray<string> {
  if (item.status !== "completed") return [];
  const results = new Set<string>();
  const addCandidate = (raw: unknown) => {
    if (typeof raw !== "string" || results.size >= MAX_EXTRACTED_PATHS_PER_ITEM) return;
    const normalized = normalizeExtractedDestination(raw);
    if (normalized !== null) results.add(normalized);
  };

  if (item.type === "dynamic_tool") {
    addCandidate(item.viewedImagePath);
    if (item.input !== null && typeof item.input === "object" && !Array.isArray(item.input)) {
      const record = item.input as Record<string, unknown>;
      for (const key of TOOL_INPUT_PATH_KEYS) {
        addCandidate(record[key]);
      }
    }
  } else if (item.type === "assistant_message" && !item.streaming && item.text.length > 0) {
    for (const match of item.text.matchAll(MARKDOWN_IMAGE_PATTERN)) {
      addCandidate(match[1] ?? match[2]);
    }
    for (const match of item.text.matchAll(HTML_IMG_SRC_PATTERN)) {
      addCandidate(match[1] ?? match[2]);
    }
  }

  return [...results];
}

/** Pre-snapshots local images referenced by persisted turn items before files or worktrees vanish. */
export class MediaSnapshotReactor extends Context.Service<
  MediaSnapshotReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/assets/MediaSnapshotReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const snapshotStore = yield* MediaSnapshotStore.MediaSnapshotStore;
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const resolveThreadWorkspaceRoot = Effect.fn("MediaSnapshotReactor.resolveThreadWorkspaceRoot")(
    function* (threadId: ThreadId) {
      const thread = yield* projections.getThread(threadId);
      if (thread.worktreePath !== null) return thread.worktreePath;
      const project = yield* projectStore.get(thread.projectId);
      return Option.isSome(project) ? project.value.workspaceRoot : null;
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => null)),
  );

  const handle: MediaSnapshotReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event: OrchestrationV2DomainEvent) {
      if (event.type !== "turn-item.updated") return;
      const rawPaths = extractSnapshotImagePathsFromTurnItem(event.payload);
      if (rawPaths.length === 0) return;

      let cachedWorkspaceRoot: string | null | undefined;
      for (const rawPath of rawPaths) {
        const hostPath = yield* toHostDrivePath(rawPath).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
        );
        const expanded = expandHomePath(hostPath, homeDirectory);
        if (isNetworkPath(expanded)) continue;

        if (path.isAbsolute(expanded)) {
          yield* snapshotStore.enqueueCapture({ requestedPath: expanded });
          continue;
        }

        if (cachedWorkspaceRoot === undefined) {
          cachedWorkspaceRoot = yield* resolveThreadWorkspaceRoot(event.payload.threadId);
        }
        if (cachedWorkspaceRoot === null) continue;
        const resolved = path.resolve(cachedWorkspaceRoot, expanded);
        if (!isWithinRoot(path, resolved, path.resolve(cachedWorkspaceRoot))) continue;
        yield* snapshotStore.enqueueCapture({ requestedPath: resolved });
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("Pre-snapshotting media from turn item failed.", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: MediaSnapshotReactor["Service"]["start"] = Effect.fn("MediaSnapshotReactor.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, handle).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Media snapshot reactor event stream failed.", { cause }),
          ),
        ),
      );
    },
  );

  return MediaSnapshotReactor.of({ start, handle });
});

export const layer = Layer.effect(MediaSnapshotReactor, make);
