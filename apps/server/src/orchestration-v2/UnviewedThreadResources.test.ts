import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as PreviewManager from "../preview/Manager.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as UnviewedThreadResources from "./UnviewedThreadResources.ts";

const makeFixture = (options: { readonly busy?: ReadonlySet<string> } = {}) =>
  Effect.gen(function* () {
    const closedPreviews = yield* Ref.make<ReadonlyArray<string>>([]);
    const closedIdleTerminals = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = Layer.mergeAll(
      ThreadViewers.layer,
      Layer.succeed(PreviewManager.PreviewManager, {
        threadIds: Effect.succeed(["tabs", "both"]),
        close: (input: { readonly threadId: string }) =>
          Ref.update(closedPreviews, (ids) => [...ids, input.threadId]),
      } as unknown as PreviewManager.PreviewManager["Service"]),
      Layer.succeed(TerminalManager.TerminalManager, {
        threadIdsWithRunningSessions: Effect.succeed(["shells", "both"]),
        closeIdle: (input: { readonly threadId: string }) =>
          Ref.update(closedIdleTerminals, (ids) => [...ids, input.threadId]),
      } as unknown as TerminalManager.TerminalManager["Service"]),
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        getThreadShell: (threadId: string) =>
          Effect.succeed({
            status: options.busy?.has(threadId) ? "running" : "idle",
            activityRunStatus: null,
            pendingRuntimeRequest: null,
          } as unknown as OrchestrationV2ThreadShell),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
    );
    return { closedPreviews, closedIdleTerminals, layer };
  });

const almostTimeout = Duration.subtract(
  UnviewedThreadResources.UNVIEWED_THREAD_RESOURCE_TIMEOUT,
  Duration.minutes(1),
);

describe("UnviewedThreadResources", () => {
  it.effect("closes tabs and idle shells of threads nobody viewed for the timeout", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const service = yield* UnviewedThreadResources.make;
        yield* TestClock.adjust(almostTimeout);
        yield* service.sweep();
        assert.deepStrictEqual(yield* Ref.get(fixture.closedPreviews), []);
        assert.deepStrictEqual(yield* Ref.get(fixture.closedIdleTerminals), []);

        yield* TestClock.adjust(Duration.minutes(1));
        yield* service.sweep();
        assert.sameMembers([...(yield* Ref.get(fixture.closedPreviews))], ["tabs", "both"]);
        assert.sameMembers([...(yield* Ref.get(fixture.closedIdleTerminals))], ["shells", "both"]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("keeps a viewed thread's resources and restarts the wait when the viewer leaves", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const viewers = yield* ThreadViewers.ThreadViewers;
        const service = yield* UnviewedThreadResources.make;
        const viewing = yield* Scope.make();
        yield* viewers.view("both").pipe(Scope.provide(viewing));

        yield* TestClock.adjust(UnviewedThreadResources.UNVIEWED_THREAD_RESOURCE_TIMEOUT);
        yield* service.sweep();
        assert.notInclude(yield* Ref.get(fixture.closedPreviews), "both");

        yield* Scope.close(viewing, Exit.void);
        yield* TestClock.adjust(almostTimeout);
        yield* service.sweep();
        assert.notInclude(yield* Ref.get(fixture.closedPreviews), "both");
        assert.notInclude(yield* Ref.get(fixture.closedIdleTerminals), "both");

        yield* TestClock.adjust(Duration.minutes(1));
        yield* service.sweep();
        assert.include(yield* Ref.get(fixture.closedPreviews), "both");
        assert.include(yield* Ref.get(fixture.closedIdleTerminals), "both");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("leaves threads with a live run alone", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture({ busy: new Set(["both"]) });
      yield* Effect.gen(function* () {
        const service = yield* UnviewedThreadResources.make;
        yield* TestClock.adjust(UnviewedThreadResources.UNVIEWED_THREAD_RESOURCE_TIMEOUT);
        yield* service.sweep();
        assert.deepStrictEqual(yield* Ref.get(fixture.closedPreviews), ["tabs"]);
        assert.deepStrictEqual(yield* Ref.get(fixture.closedIdleTerminals), ["shells"]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );
});
