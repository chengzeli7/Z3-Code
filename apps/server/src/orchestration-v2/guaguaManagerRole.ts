import { ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts";
import {
  isDelegatedThread,
  isGuaguaControlProject,
  type GuaguaManagerIdentity,
  type GuaguaProjectLike,
  type GuaguaThreadLike,
} from "@t3tools/shared/guaguaManagerThread";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const decodeGuaguaMainThreadFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      thread_id: Schema.optional(TrimmedNonEmptyString),
    }),
  ),
);

export type ActiveManagerCandidate = GuaguaThreadLike & {
  readonly deletedAt?: unknown;
};

export interface GuaguaManagerRoleResolver {
  readonly readMainThreadId: (
    workspaceRoot: string | null | undefined,
  ) => Effect.Effect<string | null>;
  readonly resolveManagerIdentity: (input: {
    readonly project: GuaguaProjectLike | null | undefined;
    readonly thread?: ActiveManagerCandidate | null | undefined;
    readonly findThread?:
      | ((threadId: ThreadId) => Effect.Effect<ActiveManagerCandidate | null, unknown>)
      | undefined;
  }) => Effect.Effect<GuaguaManagerIdentity | null>;
}

function isActivePinnedManagerCandidate(
  candidate: ActiveManagerCandidate | null | undefined,
  expectedProjectId?: string | null | undefined,
): boolean {
  if (candidate == null) return false;
  if (candidate.deletedAt != null) return false;
  if (candidate.archivedAt != null) return false;
  if (candidate.pinnedAt == null) return false;
  if (isDelegatedThread(candidate)) return false;
  if (
    expectedProjectId != null &&
    candidate.projectId != null &&
    candidate.projectId !== expectedProjectId
  ) {
    return false;
  }
  return true;
}

/**
 * Captures optional `FileSystem` and `Path` services at layer build time so service methods with
 * `R = never` can still read `<workspaceRoot>/state/main_thread.json` consistently.
 */
export const makeGuaguaManagerRoleResolver: Effect.Effect<GuaguaManagerRoleResolver> = Effect.gen(
  function* () {
    const fsOption = yield* Effect.serviceOption(FileSystem.FileSystem);
    const pathOption = yield* Effect.serviceOption(Path.Path);

    const readMainThreadId = Effect.fn("guaguaManagerRole.readMainThreadId")(function* (
      workspaceRoot: string | null | undefined,
    ) {
      if (typeof workspaceRoot !== "string" || workspaceRoot.trim().length === 0) {
        return null;
      }
      if (Option.isNone(fsOption)) return null;
      const filePath = Option.isSome(pathOption)
        ? pathOption.value.join(workspaceRoot, "state", "main_thread.json")
        : `${workspaceRoot.replace(/[\\/]+$/, "")}/state/main_thread.json`;
      const raw = yield* fsOption.value.readFileString(filePath).pipe(Effect.option);
      if (Option.isNone(raw)) return null;
      const parsed = yield* decodeGuaguaMainThreadFile(raw.value).pipe(Effect.option);
      return Option.isSome(parsed) ? (parsed.value.thread_id ?? null) : null;
    });

    const resolveManagerIdentity: GuaguaManagerRoleResolver["resolveManagerIdentity"] = Effect.fn(
      "guaguaManagerRole.resolveManagerIdentity",
    )(function* (input) {
      if (!isGuaguaControlProject(input.project)) return null;
      const mainThreadId = yield* readMainThreadId(input.project?.workspaceRoot);
      if (mainThreadId === null) return null;
      const projectId = input.project?.id ?? input.project?.projectId ?? null;
      if (input.thread != null && input.thread.id === mainThreadId) {
        return isActivePinnedManagerCandidate(input.thread, projectId)
          ? { projectId, threadId: mainThreadId }
          : null;
      }
      if (input.findThread !== undefined) {
        const candidate = yield* input
          .findThread(ThreadId.make(mainThreadId))
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        return isActivePinnedManagerCandidate(candidate, projectId)
          ? { projectId, threadId: mainThreadId }
          : null;
      }
      return { projectId, threadId: mainThreadId };
    });

    return { readMainThreadId, resolveManagerIdentity };
  },
);

/** Convenience helper for one-shot effects that already run inside a Fiber with FS/Path in context. */
export const resolveGuaguaManagerIdentity = (
  input: Parameters<GuaguaManagerRoleResolver["resolveManagerIdentity"]>[0],
): Effect.Effect<GuaguaManagerIdentity | null> =>
  makeGuaguaManagerRoleResolver.pipe(
    Effect.flatMap((resolver) => resolver.resolveManagerIdentity(input)),
  );
