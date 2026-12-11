import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as MediaSnapshotReactor from "./MediaSnapshotReactor.ts";
import * as MediaSnapshotStore from "./MediaSnapshotStore.ts";

const makePng = (width: number, height: number, extraBytes = 0) => {
  const bytes = new Uint8Array(24 + extraBytes);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  for (let index = 24; index < bytes.byteLength; index += 1) {
    bytes[index] = (width + height + index) & 0xff;
  }
  return bytes;
};

const makeStoreLayer = (options?: MediaSnapshotStore.MediaSnapshotStoreOptions) => {
  const layerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
    prefix: "t3-media-snapshot-test-",
  });
  return Layer.mergeAll(
    layerConfig,
    MediaSnapshotStore.layerWithOptions(options).pipe(Layer.provide(layerConfig)),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
};

describe("MediaSnapshotStore", () => {
  it.effect("deduplicates blobs by SHA-256 and survives deleting the original image", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const store = yield* MediaSnapshotStore.MediaSnapshotStore;

      const workDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-snap-src-" }),
      );
      const firstPath = path.join(workDir, "first.png");
      const secondPath = path.join(workDir, "second.png");
      const pngBytes = makePng(320, 240, 32);
      yield* fs.writeFile(firstPath, pngBytes);
      yield* fs.writeFile(secondPath, pngBytes);

      const first = yield* store.capture({ requestedPath: firstPath });
      const second = yield* store.capture({ requestedPath: secondPath });
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(first?.blobHash).toBe(second?.blobHash);
      expect(first?.mimeType).toBe("image/png");

      const blobs = yield* fs.readDirectory(path.join(config.mediaSnapshotsDir, "blobs"));
      expect(blobs).toEqual([first!.blobHash]);

      yield* fs.remove(firstPath);
      const fallback = yield* store.lookup(firstPath);
      expect(fallback?.blobHash).toBe(first!.blobHash);
      expect(new Uint8Array(yield* fs.readFile(fallback!.blobPath))).toEqual(pngBytes);
    }).pipe(Effect.provide(makeStoreLayer())),
  );

  it.effect("refreshes the snapshot when the source file changes and sweeps replaced blobs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const store = yield* MediaSnapshotStore.MediaSnapshotStore;

      const workDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-snap-update-" }),
      );
      const imagePath = path.join(workDir, "chart.png");
      const v1 = makePng(100, 100, 16);
      const v2 = makePng(200, 150, 48);
      yield* fs.writeFile(imagePath, v1);

      const first = yield* store.capture({ requestedPath: imagePath });
      expect(first).not.toBeNull();

      yield* fs.writeFile(imagePath, v2);
      const second = yield* store.capture({ requestedPath: imagePath });
      expect(second).not.toBeNull();
      expect(second?.blobHash).not.toBe(first?.blobHash);

      const blobs = yield* fs.readDirectory(path.join(config.mediaSnapshotsDir, "blobs"));
      expect(blobs).toEqual([second!.blobHash]);

      yield* fs.remove(imagePath);
      const fallback = yield* store.lookup(imagePath);
      expect(fallback?.blobHash).toBe(second!.blobHash);
      expect(new Uint8Array(yield* fs.readFile(fallback!.blobPath))).toEqual(v2);
    }).pipe(Effect.provide(makeStoreLayer())),
  );

  it.effect(
    "rejects internal server paths, non-images, and files above the single-file limit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const store = yield* MediaSnapshotStore.MediaSnapshotStore;

        const workDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-snap-guard-" }),
        );
        const textFile = path.join(workDir, "notes.txt");
        const svgFile = path.join(workDir, "vector.svg");
        const oversizedPng = path.join(workDir, "huge.png");
        const maxAllowedPng = path.join(workDir, "ok.png");
        const secretPng = path.join(config.secretsDir, "token.png");
        const internalSnapPng = path.join(config.mediaSnapshotsDir, "leak.png");

        yield* fs.makeDirectory(config.secretsDir, { recursive: true });
        yield* fs.makeDirectory(config.mediaSnapshotsDir, { recursive: true });
        yield* fs.writeFileString(textFile, "hello");
        yield* fs.writeFileString(svgFile, "<svg></svg>");
        yield* fs.writeFile(oversizedPng, makePng(10, 10, 1024));
        yield* fs.writeFile(maxAllowedPng, makePng(10, 10, 1000));
        yield* fs.writeFile(secretPng, makePng(10, 10));
        yield* fs.writeFile(internalSnapPng, makePng(10, 10));

        expect(yield* store.capture({ requestedPath: textFile })).toBeNull();
        expect(yield* store.capture({ requestedPath: svgFile })).toBeNull();
        expect(yield* store.capture({ requestedPath: oversizedPng })).toBeNull();
        expect(yield* store.capture({ requestedPath: secretPng })).toBeNull();
        expect(yield* store.capture({ requestedPath: internalSnapPng })).toBeNull();

        const ok = yield* store.capture({ requestedPath: maxAllowedPng });
        expect(ok?.sizeBytes).toBe(1024);
      }).pipe(Effect.provide(makeStoreLayer({ maxFileBytes: 1024 }))),
  );

  it.effect("evicts least-recently-accessed entries and unreferenced blobs over quota", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const store = yield* MediaSnapshotStore.MediaSnapshotStore;

      const workDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-snap-lru-" }),
      );
      const imageA = path.join(workDir, "a.png");
      const imageB = path.join(workDir, "b.png");
      const imageC = path.join(workDir, "c.png");
      yield* fs.writeFile(imageA, makePng(11, 11, 376));
      yield* fs.writeFile(imageB, makePng(22, 22, 376));
      yield* fs.writeFile(imageC, makePng(33, 33, 376));

      const snapA = yield* store.capture({ requestedPath: imageA });
      yield* TestClock.adjust("1 second");
      const snapB = yield* store.capture({ requestedPath: imageB });
      expect(snapA).not.toBeNull();
      expect(snapB).not.toBeNull();

      // Reading A bumps its lastAccessedAtMs past B, making B the oldest entry.
      yield* TestClock.adjust("1 second");
      const refreshedA = yield* store.lookup(imageA);
      expect(refreshedA?.lastAccessedAtMs).toBeGreaterThan(snapB!.lastAccessedAtMs);

      yield* TestClock.adjust("1 second");
      const snapC = yield* store.capture({ requestedPath: imageC });
      expect(snapC).not.toBeNull();

      yield* fs.remove(imageA);
      yield* fs.remove(imageB);
      yield* fs.remove(imageC);

      expect(yield* store.lookup(imageB)).toBeNull();
      expect((yield* store.lookup(imageA))?.blobHash).toBe(snapA!.blobHash);
      expect((yield* store.lookup(imageC))?.blobHash).toBe(snapC!.blobHash);

      const blobs = yield* fs.readDirectory(path.join(config.mediaSnapshotsDir, "blobs"));
      expect(new Set(blobs)).toEqual(new Set([snapA!.blobHash, snapC!.blobHash]));
    }).pipe(Effect.provide(makeStoreLayer({ maxTotalBytes: 900 }))),
  );

  it.effect("pre-snapshots images from completed tool and assistant turn items", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const store = yield* MediaSnapshotStore.MediaSnapshotStore;

      const worktreeDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-snap-reactor-" }),
      );
      const viewedPath = path.join(worktreeDir, "viewed.png");
      const relativeViewed = "nested/relative.webp";
      const relativeAbsPath = path.join(worktreeDir, relativeViewed);
      const markdownPath = path.join(worktreeDir, "embedded.png");
      const streamingPath = path.join(worktreeDir, "streaming.png");

      yield* fs.makeDirectory(path.dirname(relativeAbsPath), { recursive: true });
      yield* fs.writeFile(viewedPath, makePng(120, 80));
      yield* fs.writeFile(relativeAbsPath, makePng(64, 64));
      yield* fs.writeFile(markdownPath, makePng(400, 300));
      yield* fs.writeFile(streamingPath, makePng(50, 50));

      const now = DateTime.makeUnsafe("2026-12-10T00:00:00.000Z");
      const threadId = ThreadId.make("thread-snap-reactor");
      const baseFields = {
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };

      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make("evt-snap-1"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...baseFields,
            id: TurnItemId.make("item-viewed-abs"),
            type: "dynamic_tool",
            status: "completed",
            toolName: "view_image",
            viewedImagePath: viewedPath,
            input: { path: viewedPath },
          },
        },
        {
          id: EventId.make("evt-snap-2"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...baseFields,
            id: TurnItemId.make("item-viewed-rel"),
            type: "dynamic_tool",
            status: "completed",
            toolName: "Read",
            viewedImagePath: relativeViewed,
            input: { file_path: relativeViewed },
          },
        },
        {
          id: EventId.make("evt-snap-3"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...baseFields,
            id: TurnItemId.make("item-assistant-done"),
            type: "assistant_message",
            status: "completed",
            messageId: MessageId.make("msg-1"),
            text: `Here is the capture:\n![embedded](${markdownPath})\n![remote](https://example.com/a.png)`,
            streaming: false,
          },
        },
        {
          id: EventId.make("evt-snap-4"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...baseFields,
            id: TurnItemId.make("item-assistant-streaming"),
            type: "assistant_message",
            status: "running",
            messageId: MessageId.make("msg-2"),
            text: `![streaming](${streamingPath})`,
            streaming: true,
          },
        },
      ];

      const reactorLayer = MediaSnapshotReactor.layer.pipe(
        Layer.provide(Layer.succeed(MediaSnapshotStore.MediaSnapshotStore, store)),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.empty,
          }),
        ),
        Layer.provide(
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () =>
              Effect.succeed({
                projectId: ProjectId.make("proj-snap"),
                worktreePath: worktreeDir,
              } as never),
          }),
        ),
        Layer.provide(
          Layer.mock(ProjectStore.ProjectStoreV2)({
            get: () => Effect.succeedNone,
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const reactor = yield* MediaSnapshotReactor.MediaSnapshotReactor;
        for (const event of events) {
          yield* reactor.handle(event);
        }
      }).pipe(Effect.provide(reactorLayer));
      yield* store.drain;

      // Simulate deleting the entire worktree before the user ever opens or scrolls to the images.
      yield* fs.remove(worktreeDir, { recursive: true });

      expect(yield* store.lookup(viewedPath)).not.toBeNull();
      expect(yield* store.lookup(relativeAbsPath)).not.toBeNull();
      expect(yield* store.lookup(markdownPath)).not.toBeNull();
      expect(yield* store.lookup(streamingPath)).toBeNull();
    }).pipe(Effect.provide(makeStoreLayer())),
  );
});
