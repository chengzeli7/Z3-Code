// @effect-diagnostics nodeBuiltinImport:off - reads validated OpenMediaFile descriptors and native realpath for ancestor resolution.
import * as NodeFSP from "node:fs/promises";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ServerConfig from "../config.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { openMediaFile, realPathWithoutNativeResolver } from "./MediaFile.ts";

export const DEFAULT_MAX_SNAPSHOT_FILE_BYTES = 15 * 1024 * 1024;
const DEFAULT_MAX_SNAPSHOT_TOTAL_BYTES = 200 * 1024 * 1024;

const MAX_PENDING_CAPTURES = 256;
const READ_CHUNK_BYTES = 64 * 1024;
const BLOB_HASH_PATTERN = /^[a-f0-9]{64}$/;

const SNAPSHOT_IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
};

const ALLOWED_SNAPSHOT_MIME_TYPES = new Set(Object.values(SNAPSHOT_IMAGE_MIME_TYPES));

const SnapshotIndexEntrySchema = Schema.Struct({
  blobHash: Schema.String,
  ext: Schema.String,
  mimeType: Schema.String,
  mtimeMs: Schema.Number,
  sizeBytes: Schema.Number,
  updatedAtMs: Schema.Number,
  lastAccessedAtMs: Schema.Number,
});
type SnapshotIndexEntry = typeof SnapshotIndexEntrySchema.Type;

const SnapshotIndexEntryJson = Schema.fromJsonString(SnapshotIndexEntrySchema);
const decodeSnapshotIndexEntry = Schema.decodeUnknownOption(SnapshotIndexEntryJson);
const encodeSnapshotIndexEntry = Schema.encodeSync(SnapshotIndexEntryJson);

export interface MediaSnapshotStoreOptions {
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
}

interface MediaSnapshotCaptureInput {
  readonly requestedPath: string;
  readonly canonicalPath?: string;
}

interface MediaSnapshotRecord {
  readonly blobHash: string;
  readonly blobPath: string;
  readonly ext: string;
  readonly mimeType: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly updatedAtMs: number;
  readonly lastAccessedAtMs: number;
}

type CaptureQueueItem =
  | { readonly _tag: "capture"; readonly key: string; readonly input: MediaSnapshotCaptureInput }
  | { readonly _tag: "drain"; readonly done: Deferred.Deferred<void> };

function snapshotImageExtension(filePath: string): string | null {
  if (filePath.length === 0 || filePath.includes("\0")) return null;
  const trimmed = filePath.trim();
  const baseName = trimmed.split(/[\\/]/).at(-1) ?? "";
  const dotIndex = baseName.lastIndexOf(".");
  if (dotIndex <= 0) return null;
  const ext = baseName.slice(dotIndex).toLowerCase();
  return Object.hasOwn(SNAPSHOT_IMAGE_MIME_TYPES, ext) ? ext : null;
}

export function isSnapshotableImagePath(filePath: string): boolean {
  return snapshotImageExtension(filePath) !== null;
}

export function isAllowedSnapshotMimeType(mimeType: string): boolean {
  return ALLOWED_SNAPSHOT_MIME_TYPES.has(mimeType);
}

const readBoundedHandleBytes = (handle: NodeFSP.FileHandle, maxBytes: number) =>
  Effect.promise(async (): Promise<Uint8Array | null> => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let offset = 0;
    while (true) {
      const remaining = maxBytes + 1 - total;
      const toRead = Math.min(READ_CHUNK_BYTES, remaining);
      const buffer = new Uint8Array(toRead);
      const { bytesRead } = await handle.read(buffer, 0, toRead, offset);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) return null;
      chunks.push(bytesRead === buffer.byteLength ? buffer : buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const result = new Uint8Array(total);
    let cursor = 0;
    for (const chunk of chunks) {
      result.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
    return result;
  });

const resolvePathWithExistingAncestor = (path: Path.Path, targetPath: string) =>
  Effect.promise(async () => {
    let current = path.resolve(targetPath);
    const trailingSegments: string[] = [];
    while (true) {
      try {
        const resolvedCurrent = await NodeFSP.realpath(current);
        return trailingSegments.length === 0
          ? resolvedCurrent
          : path.join(resolvedCurrent, ...trailingSegments.reverse());
      } catch {
        const parent = path.dirname(current);
        if (parent === current) {
          return path.resolve(targetPath);
        }
        trailingSegments.push(path.basename(current));
        current = parent;
      }
    }
  });

export class MediaSnapshotStore extends Context.Service<
  MediaSnapshotStore,
  {
    readonly capture: (
      input: MediaSnapshotCaptureInput,
    ) => Effect.Effect<MediaSnapshotRecord | null>;
    readonly enqueueCapture: (input: MediaSnapshotCaptureInput) => Effect.Effect<void>;
    readonly lookup: (requestedPath: string) => Effect.Effect<MediaSnapshotRecord | null>;
    readonly resolveBlobPath: (blobHash: string) => Effect.Effect<string | null>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/assets/MediaSnapshotStore") {}

const make = Effect.fn("MediaSnapshotStore.make")(function* (
  options: MediaSnapshotStoreOptions = {},
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const isServerInternalPath = yield* makeIsServerInternalPath;

  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_SNAPSHOT_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_SNAPSHOT_TOTAL_BYTES;
  const snapshotsDir = config.mediaSnapshotsDir;
  const blobsDir = path.join(snapshotsDir, "blobs");
  const indexDir = path.join(snapshotsDir, "index");
  const mutex = yield* Semaphore.make(1);
  const captureQueue = yield* Queue.unbounded<CaptureQueueItem>();
  const pendingKeys = new Set<string>();
  let tempWriteSequence = 0;

  const hashUtf8 = (value: string) =>
    digest.digestHex(Digest.sha256, new TextEncoder().encode(value));

  const ensureStoreDirectories = Effect.all(
    [
      fileSystem.makeDirectory(blobsDir, { recursive: true }),
      fileSystem.makeDirectory(indexDir, { recursive: true }),
    ],
    { concurrency: "unbounded" },
  );

  const writeBytesAtomic = Effect.fn("MediaSnapshotStore.writeBytesAtomic")(function* (
    targetPath: string,
    data: Uint8Array,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const tempPath = `${targetPath}.${nowMs}.${++tempWriteSequence}.tmp`;
    yield* fileSystem.writeFile(tempPath, data).pipe(
      Effect.andThen(fileSystem.rename(tempPath, targetPath)),
      Effect.onError(() => fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore)),
    );
  });

  const writeStringAtomic = (targetPath: string, content: string) =>
    writeBytesAtomic(targetPath, new TextEncoder().encode(content));

  const resolveCanonicalExisting = (filePath: string) =>
    fileSystem.realPath(filePath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound" || error.reason._tag === "Unknown",
        () =>
          realPathWithoutNativeResolver(filePath).pipe(
            Effect.filterOrFail(
              (resolved): resolved is string => resolved !== null,
              () => null,
            ),
          ),
      ),
      Effect.orElseSucceed(() => null),
    );

  const readIndexEntryByHash = (pathHash: string) =>
    fileSystem.readFileString(path.join(indexDir, `${pathHash}.json`)).pipe(
      Effect.map((raw) => {
        const decoded = Option.getOrNull(decodeSnapshotIndexEntry(raw));
        if (
          decoded === null ||
          !BLOB_HASH_PATTERN.test(decoded.blobHash) ||
          !Object.hasOwn(SNAPSHOT_IMAGE_MIME_TYPES, decoded.ext) ||
          SNAPSHOT_IMAGE_MIME_TYPES[decoded.ext] !== decoded.mimeType ||
          !Number.isFinite(decoded.sizeBytes) ||
          decoded.sizeBytes < 0 ||
          !Number.isFinite(decoded.mtimeMs) ||
          !Number.isFinite(decoded.updatedAtMs) ||
          !Number.isFinite(decoded.lastAccessedAtMs)
        ) {
          return null;
        }
        return decoded;
      }),
      Effect.orElseSucceed(() => null),
    );

  const resolveBlobPathInternal = Effect.fn("MediaSnapshotStore.resolveBlobPath")(function* (
    blobHash: string,
  ) {
    if (!BLOB_HASH_PATTERN.test(blobHash)) return null;
    const canonicalBlobsDir = yield* resolveCanonicalExisting(blobsDir);
    if (canonicalBlobsDir === null) return null;
    const canonicalBlob = yield* resolveCanonicalExisting(path.join(canonicalBlobsDir, blobHash));
    if (canonicalBlob === null) return null;
    if (
      !isWithinRoot(path, canonicalBlob, canonicalBlobsDir) ||
      path.dirname(canonicalBlob) !== canonicalBlobsDir
    ) {
      return null;
    }
    const stat = yield* fileSystem.stat(canonicalBlob).pipe(Effect.orElseSucceed(() => null));
    return stat !== null && stat.type === "File" ? canonicalBlob : null;
  });

  // Mutates index/blobs under mutex so eviction never deletes a blob referenced by a concurrent write.
  const enforceCapacityAndSweepOrphans = Effect.fn(
    "MediaSnapshotStore.enforceCapacityAndSweepOrphans",
  )(function* (protectedPathHashes: ReadonlySet<string>, forceOrphanSweep: boolean) {
    const blobNames = yield* fileSystem
      .readDirectory(blobsDir)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    const blobSizes = new Map<string, number>();
    let totalBytes = 0;
    for (const name of blobNames) {
      if (!BLOB_HASH_PATTERN.test(name)) continue;
      const info = yield* fileSystem
        .stat(path.join(blobsDir, name))
        .pipe(Effect.orElseSucceed(() => null));
      if (info !== null && info.type === "File") {
        const size = Number(info.size);
        blobSizes.set(name, size);
        totalBytes += size;
      }
    }
    if (totalBytes <= maxTotalBytes && !forceOrphanSweep) return;

    const indexNames = yield* fileSystem
      .readDirectory(indexDir)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    const entries: Array<{ readonly pathHash: string; readonly entry: SnapshotIndexEntry }> = [];
    const refCountByBlob = new Map<string, number>();
    for (const name of indexNames) {
      if (!name.endsWith(".json")) continue;
      const pathHash = name.slice(0, -".json".length);
      if (!BLOB_HASH_PATTERN.test(pathHash)) continue;
      const entry = yield* readIndexEntryByHash(pathHash);
      if (entry === null) continue;
      entries.push({ pathHash, entry });
      refCountByBlob.set(entry.blobHash, (refCountByBlob.get(entry.blobHash) ?? 0) + 1);
    }

    for (const [blobHash, size] of blobSizes.entries()) {
      if ((refCountByBlob.get(blobHash) ?? 0) === 0) {
        yield* fileSystem
          .remove(path.join(blobsDir, blobHash), { force: true })
          .pipe(Effect.ignore);
        blobSizes.delete(blobHash);
        totalBytes -= size;
      }
    }
    if (totalBytes <= maxTotalBytes) return;

    entries.sort(
      (left, right) =>
        left.entry.lastAccessedAtMs - right.entry.lastAccessedAtMs ||
        left.entry.updatedAtMs - right.entry.updatedAtMs ||
        left.pathHash.localeCompare(right.pathHash),
    );

    for (const { pathHash, entry } of entries) {
      if (totalBytes <= maxTotalBytes) break;
      if (protectedPathHashes.has(pathHash)) continue;
      yield* fileSystem
        .remove(path.join(indexDir, `${pathHash}.json`), { force: true })
        .pipe(Effect.ignore);
      const remainingRefs = (refCountByBlob.get(entry.blobHash) ?? 1) - 1;
      refCountByBlob.set(entry.blobHash, remainingRefs);
      if (remainingRefs <= 0) {
        const size = blobSizes.get(entry.blobHash) ?? entry.sizeBytes;
        yield* fileSystem
          .remove(path.join(blobsDir, entry.blobHash), { force: true })
          .pipe(Effect.ignore);
        blobSizes.delete(entry.blobHash);
        totalBytes = Math.max(0, totalBytes - size);
      }
    }
  });

  const capture: MediaSnapshotStore["Service"]["capture"] = Effect.fn("MediaSnapshotStore.capture")(
    function* (input: MediaSnapshotCaptureInput) {
      const requestedPath = path.resolve(input.requestedPath);
      if (!isSnapshotableImagePath(input.canonicalPath ?? requestedPath)) return null;
      if (yield* isServerInternalPath(requestedPath)) return null;

      const canonicalFile =
        input.canonicalPath !== undefined
          ? path.resolve(input.canonicalPath)
          : yield* resolveCanonicalExisting(requestedPath);
      if (canonicalFile === null) return null;

      const ext = snapshotImageExtension(canonicalFile);
      if (ext === null) return null;
      const mimeType = SNAPSHOT_IMAGE_MIME_TYPES[ext];
      if (mimeType === undefined) return null;
      if (yield* isServerInternalPath(canonicalFile)) return null;

      const indexPaths =
        canonicalFile === requestedPath ? [requestedPath] : [requestedPath, canonicalFile];
      const pathHashes = yield* Effect.forEach(indexPaths, hashUtf8);

      const snapshotData = yield* openMediaFile(canonicalFile).pipe(
        Effect.flatMap((file) =>
          Effect.gen(function* () {
            if (file === null) return null;
            if (file.info.size === 0n || file.info.size > BigInt(maxFileBytes)) return null;
            const sizeBytes = Number(file.info.size);
            const mtimeMs = Number(file.info.mtimeNs) / 1_000_000;

            const existingEntries = yield* Effect.forEach(pathHashes, readIndexEntryByHash);
            const primaryExisting = existingEntries[0] ?? null;
            const allUpToDate =
              primaryExisting !== null &&
              existingEntries.every(
                (entry) =>
                  entry !== null &&
                  entry.blobHash === primaryExisting.blobHash &&
                  entry.ext === ext &&
                  entry.mtimeMs === mtimeMs &&
                  entry.sizeBytes === sizeBytes,
              );
            if (allUpToDate) {
              const existingBlobPath = yield* resolveBlobPathInternal(primaryExisting.blobHash);
              if (existingBlobPath !== null) {
                return {
                  _tag: "unchanged" as const,
                  record: { ...primaryExisting, blobPath: existingBlobPath },
                };
              }
            }

            const bytes = yield* readBoundedHandleBytes(file.handle, maxFileBytes);
            if (bytes === null) return null;
            return {
              _tag: "bytes" as const,
              bytes,
              mtimeMs,
              previousBlobHashes: existingEntries.flatMap((entry) =>
                entry === null ? [] : [entry.blobHash],
              ),
            };
          }),
        ),
        Effect.scoped,
        Effect.orElseSucceed(() => null),
      );
      if (snapshotData === null) return null;
      if (snapshotData._tag === "unchanged") return snapshotData.record;

      const blobHash = yield* digest.digestHex(Digest.sha256, snapshotData.bytes);
      const replacedOldBlob = snapshotData.previousBlobHashes.some((prev) => prev !== blobHash);

      return yield* mutex.withPermits(1)(
        Effect.gen(function* () {
          yield* ensureStoreDirectories;
          const nowMs = yield* Clock.currentTimeMillis;
          const blobPathTarget = path.join(blobsDir, blobHash);
          const blobExists = yield* fileSystem
            .exists(blobPathTarget)
            .pipe(Effect.orElseSucceed(() => false));
          if (!blobExists) {
            yield* writeBytesAtomic(blobPathTarget, snapshotData.bytes);
          }

          const entry: SnapshotIndexEntry = {
            blobHash,
            ext,
            mimeType,
            mtimeMs: snapshotData.mtimeMs,
            sizeBytes: snapshotData.bytes.byteLength,
            updatedAtMs: nowMs,
            lastAccessedAtMs: nowMs,
          };
          const encoded = encodeSnapshotIndexEntry(entry);
          for (const pathHash of pathHashes) {
            yield* writeStringAtomic(path.join(indexDir, `${pathHash}.json`), encoded);
          }

          yield* enforceCapacityAndSweepOrphans(new Set(pathHashes), replacedOldBlob);
          const canonicalBlobPath = yield* resolveBlobPathInternal(blobHash);
          return canonicalBlobPath === null ? null : { ...entry, blobPath: canonicalBlobPath };
        }),
      );
    },
    (effect, input) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("Failed to capture media snapshot.", {
            path: input.requestedPath,
            cause,
          }).pipe(Effect.as(null)),
        ),
      ),
  );

  const worker = Effect.forever(
    Queue.take(captureQueue).pipe(
      Effect.flatMap((item) => {
        if (item._tag === "drain") {
          return Deferred.succeed(item.done, undefined).pipe(Effect.asVoid);
        }
        pendingKeys.delete(item.key);
        return capture(item.input).pipe(Effect.asVoid);
      }),
    ),
  );
  yield* Effect.forkScoped(worker);

  const enqueueCapture: MediaSnapshotStore["Service"]["enqueueCapture"] = Effect.fn(
    "MediaSnapshotStore.enqueueCapture",
  )(function* (input) {
    if (!isSnapshotableImagePath(input.canonicalPath ?? input.requestedPath)) return;
    const key = `${path.resolve(input.requestedPath)}\0${input.canonicalPath ? path.resolve(input.canonicalPath) : ""}`;
    if (pendingKeys.has(key) || pendingKeys.size >= MAX_PENDING_CAPTURES) return;
    pendingKeys.add(key);
    yield* Queue.offer(captureQueue, { _tag: "capture", key, input });
  });

  const lookup: MediaSnapshotStore["Service"]["lookup"] = Effect.fn("MediaSnapshotStore.lookup")(
    function* (requestedPath: string) {
      if (!isSnapshotableImagePath(requestedPath)) return null;
      const normalized = path.resolve(requestedPath);
      if (yield* isServerInternalPath(normalized)) return null;

      const ancestorResolved = yield* resolvePathWithExistingAncestor(path, normalized);
      const candidates = [normalized];
      if (ancestorResolved !== normalized && !(yield* isServerInternalPath(ancestorResolved))) {
        candidates.push(ancestorResolved);
      }

      return yield* mutex.withPermits(1)(
        Effect.gen(function* () {
          for (const candidate of candidates) {
            const pathHash = yield* hashUtf8(candidate);
            const entry = yield* readIndexEntryByHash(pathHash);
            if (entry === null) continue;
            const blobPath = yield* resolveBlobPathInternal(entry.blobHash);
            if (blobPath === null) continue;

            const nowMs = yield* Clock.currentTimeMillis;
            const updatedEntry: SnapshotIndexEntry = { ...entry, lastAccessedAtMs: nowMs };
            yield* writeStringAtomic(
              path.join(indexDir, `${pathHash}.json`),
              encodeSnapshotIndexEntry(updatedEntry),
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logDebug("Failed to update media snapshot access time.", {
                  pathHash,
                  cause,
                }),
              ),
            );
            return { ...updatedEntry, blobPath };
          }
          return null;
        }),
      );
    },
    (effect, requestedPath) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("Failed to look up media snapshot.", {
            path: requestedPath,
            cause,
          }).pipe(Effect.as(null)),
        ),
      ),
  );

  const drain: MediaSnapshotStore["Service"]["drain"] = Effect.gen(function* () {
    const done = yield* Deferred.make<void>();
    yield* Queue.offer(captureQueue, { _tag: "drain", done });
    yield* Deferred.await(done);
  });

  return MediaSnapshotStore.of({
    capture,
    enqueueCapture,
    lookup,
    resolveBlobPath: resolveBlobPathInternal,
    drain,
  });
});

export const layerWithOptions = (options?: MediaSnapshotStoreOptions) =>
  Layer.effect(MediaSnapshotStore, make(options));

export const layer = layerWithOptions();
