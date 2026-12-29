import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { stopOnLauncherLoss } from "./launcherWatch.ts";

const launcherPid = 4100;
// Orphans are adopted by init or a subreaper, so the new parent is not always 1.
const subreaperPid = 1800;

it.effect("exits when shutdown after launcher loss outlasts the grace period", () =>
  Effect.gen(function* () {
    let exits = 0;
    const cleanupDone = yield* Deferred.make<void>();
    const stuckCleanup = Effect.never.pipe(Effect.onInterrupt(() => Deferred.await(cleanupDone)));
    const fiber = yield* Effect.forkChild(
      stopOnLauncherLoss(stuckCleanup, {
        launcherPid,
        getParentPid: () => subreaperPid,
        shutdownGrace: "5 seconds",
        exit: () => void exits++,
      }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
    );
    yield* Effect.yieldNow;
    yield* TestClock.adjust("4 seconds");
    assert.strictEqual(exits, 0);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(exits, 1);
    yield* Deferred.succeed(cleanupDone, undefined);
    yield* Fiber.await(fiber);
  }),
);

it.effect("bounds stuck cleanup when runMain interrupts before the parent poll", () =>
  Effect.gen(function* () {
    let exits = 0;
    const cleaning = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const run = Effect.never.pipe(
      Effect.onInterrupt(() =>
        Deferred.succeed(cleaning, undefined).pipe(Effect.andThen(Deferred.await(release))),
      ),
    );
    const fiber = yield* Effect.forkChild(
      stopOnLauncherLoss(run, {
        launcherPid,
        getParentPid: () => launcherPid,
        exit: () => void exits++,
      }).pipe(Effect.provideService(HostProcess.Platform, "darwin")),
    );
    yield* Effect.yieldNow;
    fiber.interruptUnsafe();
    yield* Deferred.await(cleaning);
    yield* TestClock.adjust("4 seconds");
    assert.strictEqual(exits, 0);
    fiber.interruptUnsafe();
    yield* TestClock.adjust("1 second");
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.await(fiber);
    assert.strictEqual(exits, 1);
  }),
);

it.effect("disarms the deadline after a clean launcher shutdown", () =>
  Effect.gen(function* () {
    let exits = 0;
    yield* stopOnLauncherLoss(Effect.never, {
      launcherPid,
      getParentPid: () => 1,
      exit: () => void exits++,
    }).pipe(Effect.provideService(HostProcess.Platform, "darwin"), Effect.exit);
    yield* TestClock.adjust("10 seconds");
    assert.strictEqual(exits, 0);
  }),
);
