import { assert, describe, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../Story.ts";

describe("Spec: Delegated Completion Delivery", () => {
  const story = Story.make({ name: "delegated-completion" });

  it.effect(
    "wakes an idle parent when an async delegated child finishes and marks delivery delivered",
    () => {
      const parent = Thread.ref("wake-parent");
      const child = Thread.ref("wake-child");
      return story(
        Story.runningTurn(parent, "delegate a review"),
        Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /review diff/),

        // Parent finishes its own turn while the child is still running.
        Story.emit(Provider.turnCompleted(parent)),

        // Child produces its answer and completes -> continuation worker automatically wakes parent.
        Story.emit(Provider.assistantMessage(child, "FOUND_BUG_42")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /FOUND_BUG_42/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "completed");
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "batches sibling completions into one queued wake, rewrites on partial ack, and cancels once all are acked",
    () => {
      const parent = Thread.ref("batch-parent");
      const first = Thread.ref("batch-first");
      const second = Thread.ref("batch-second");
      return story(
        Story.runningTurn(parent, "spawn two workers"),
        Story.when(Thread.delegate(parent, "worker one", { as: first, completionWake: "always" })),
        Story.turnStarts(first, /worker one/),

        Story.when(Thread.delegate(parent, "worker two", { as: second, completionWake: "always" })),
        Story.turnStarts(second, /worker two/),

        // First child finishes while parent is running; provider declines live steer -> queues wake.
        Story.emit(Provider.assistantMessage(first, "RESULT_ONE")),
        Story.emit(Provider.turnCompleted(first)),
        Story.call(Provider.steerTurn, { threadId: parent }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),

        // Second child finishes while wake is queued -> batched into the same queued wake.
        Story.emit(Provider.assistantMessage(second, "RESULT_TWO")),
        Story.emit(Provider.turnCompleted(second)),

        Story.runs(parent, ["running", "queued"]),

        // Acknowledging the first child rewrites the queued wake to contain only the second child.
        Story.when(Thread.acknowledgeDelegated(parent, first)),
        Story.projection(parent, (p) => {
          const queuedWake = p.runs.find((r) => r.status === "queued");
          assert.isDefined(queuedWake);
          const wakeMessage = p.messages.find((m) => m.id === queuedWake.userMessageId);
          assert.isDefined(wakeMessage);
          assert.notInclude(wakeMessage.text, "RESULT_ONE");
          assert.include(wakeMessage.text, "RESULT_TWO");
        }),

        // Acknowledging the second child cancels the queued wake completely.
        Story.when(Thread.acknowledgeDelegated(parent, second)),
        Story.runs(parent, ["running", "cancelled"]),
        Story.projection(parent, (p) => {
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),

        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "treats repeated acknowledge and dispose with distinct command IDs as idempotent no-ops and never revives disposed",
    () => {
      const parent = Thread.ref("idempotent-parent");
      const child = Thread.ref("idempotent-child");
      return story(
        Story.runningTurn(parent, "start task"),
        Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /child job/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "DONE_JOB")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /DONE_JOB/),
        Story.emit(Provider.turnCompleted(parent)),

        // Repeated acknowledge stays acknowledged.
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "acknowledged");
        }),

        // Repeated dispose stays disposed, and a stale acknowledge after dispose never revives it.
        Story.when(Thread.disposeDelegated(parent, child)),
        Story.when(Thread.disposeDelegated(parent, child)),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect(
    "interrupting a completion wake disposes both cohorts and ignores late child results",
    () => {
      const parent = Thread.ref("interrupt-wake-parent");
      const round1 = Thread.ref("interrupt-wake-round1");
      const round2 = Thread.ref("interrupt-wake-round2");
      return story(
        Story.runningTurn(parent, "kick off round 1"),
        Story.when(Thread.delegate(parent, "round 1", { as: round1, completionWake: "always" })),
        Story.turnStarts(round1, /round 1/),
        Story.emit(Provider.turnCompleted(parent)),

        // Round 1 finishes -> wake run starts on parent and delegates round 2.
        Story.emit(Provider.assistantMessage(round1, "ROUND_1_DONE")),
        Story.emit(Provider.turnCompleted(round1)),
        Story.turnStarts(parent, /ROUND_1_DONE/),
        Story.when(Thread.delegate(parent, "round 2", { as: round2, completionWake: "always" })),
        Story.turnStarts(round2, /round 2/),

        // User interrupts the wake run -> both cohorts are stopped and both tasks are disposed.
        Story.when(Thread.interrupt(parent)),
        Story.turnInterrupts(parent),
        Story.projection(parent, (p) => {
          assert.equal(p.runs[0]?.delegatedCompletion?.disposition, "stopped");
          assert.equal(p.runs[1]?.delegatedCompletion?.disposition, "stopped");
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
          assert.equal(p.subagents[1]?.completionDelivery?.state, "disposed");
        }),

        // Round 2 finishes later -> records result while staying disposed and never wakes parent.
        Story.emit(Provider.assistantMessage(round2, "LATE_ROUND_2")),
        Story.emit(Provider.turnCompleted(round2)),
        Story.runs(parent, ["completed", "interrupted"]),
        Story.projection(parent, (p) => {
          const late = p.subagents[1];
          assert.equal(late?.status, "completed");
          assert.equal(late?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect("waits for a child's self-queued run before settling and waking the parent", () => {
    const parent = Thread.ref("self-queued-parent");
    const child = Thread.ref("self-queued-child");
    return story(
      Story.runningTurn(parent, "delegate multi-step child"),
      Story.when(Thread.delegate(parent, "step 1", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /step 1/),
      Story.emit(Provider.turnCompleted(parent)),

      // Child queues a follow-up on its own thread before finishing step 1.
      Story.when(Thread.queue(child, "step 2")),
      Story.emit(Provider.assistantMessage(child, "INTERMEDIATE_STEP_1")),
      Story.emit(Provider.turnCompleted(child)),

      // Step 2 starts on child; parent's delegated task is still running (not settled on step 1).
      Story.turnStarts(child, "step 2"),
      Story.projection(parent, (p) => {
        assert.notEqual(p.subagents[0]?.status, "completed");
      }),

      // Once step 2 finishes, child settles and wakes parent with step 2's final answer.
      Story.emit(Provider.assistantMessage(child, "FINAL_STEP_2")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /FINAL_STEP_2/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.runs(parent, ["completed", "completed"]),
    );
  });

  it.effect(
    "recovers a stale-session 404 once in a fresh session and marks delegated completion delivered",
    () => {
      const parent = Thread.ref("stale-404-parent");
      const child = Thread.ref("stale-404-child");
      return story(
        Story.runningTurn(parent, "delegate review on aging session"),
        Story.when(
          Thread.delegate(parent, "inspect patch", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /inspect patch/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "PATCH_VERIFIED")),
        Story.emit(Provider.turnCompleted(child)),

        // Parent wake hits a stale-session 404 before any tool call or model output.
        Story.turnStarts(parent, /PATCH_VERIFIED/),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "Requested entity was not found.",
            code: "NOT_FOUND",
            retryable: true,
            threadDisposition: "broken",
            promptDropped: true,
            waitForSettle: false,
          }),
        ),

        // Engine opens a fresh native session with recovered context and retries the wake once.
        Story.turnStarts(parent, /PATCH_VERIFIED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "completed");
          assert.equal(task.completionDelivery?.state, "delivered");
          const activeProviderThread = p.providerThreads.find(
            (candidate) => candidate.id === p.thread.activeProviderThreadId,
          );
          assert.include(activeProviderThread?.nativeThreadRef?.nativeId ?? "", "native:fresh:");
        }),
      );
    },
  );

  it.effect(
    "bounds stale-session 404 recovery to one retry and leaves delivery pending when the fresh session also fails",
    () => {
      const parent = Thread.ref("stale-404-bounded-parent");
      const child = Thread.ref("stale-404-bounded-child");
      return story(
        Story.runningTurn(parent, "delegate task"),
        Story.when(Thread.delegate(parent, "run check", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /run check/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECK_RESULT")),
        Story.emit(Provider.turnCompleted(child)),

        // First attempt hits stale-session 404 -> retries once in a fresh session.
        Story.turnStarts(parent, /CHECK_RESULT/),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "Requested entity was not found.",
            code: "NOT_FOUND",
            retryable: true,
            threadDisposition: "broken",
            promptDropped: true,
            waitForSettle: false,
          }),
        ),

        // Fresh session also fails with 404 -> must stop retrying and settle failed.
        Story.turnStarts(parent, /CHECK_RESULT/),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "Requested entity was not found.",
            code: "NOT_FOUND",
            retryable: true,
            threadDisposition: "broken",
            promptDropped: true,
          }),
        ),

        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),
      );
    },
  );

  it.effect("does not retry stale-session 404 after a tool call has already executed", () => {
    const parent = Thread.ref("stale-404-tool-parent");
    const child = Thread.ref("stale-404-tool-child");
    return story(
      Story.runningTurn(parent, "delegate task"),
      Story.when(Thread.delegate(parent, "build app", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /build app/),
      Story.emit(Provider.turnCompleted(parent)),

      Story.emit(Provider.assistantMessage(child, "BUILD_OK")),
      Story.emit(Provider.turnCompleted(child)),

      Story.turnStarts(parent, /BUILD_OK/),
      Story.emit(
        Provider.commandItem(parent, { id: "cmd-1", command: "echo hi", status: "completed" }),
      ),
      Story.emit(
        Provider.turnFailed(parent, {
          message: "Requested entity was not found.",
          code: "NOT_FOUND",
          retryable: true,
          threadDisposition: "broken",
          promptDropped: true,
        }),
      ),

      Story.runs(parent, ["completed", "failed"]),
      Story.projection(parent, (p) => {
        assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
        assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        const activeProviderThread = p.providerThreads.find(
          (candidate) => candidate.id === p.thread.activeProviderThreadId,
        );
        assert.notInclude(activeProviderThread?.nativeThreadRef?.nativeId ?? "", "native:fresh:");
      }),
    );
  });

  it.effect(
    "keeps delegated completion pending on wake failure and redelivers once a later parent turn completes",
    () => {
      const parent = Thread.ref("failed-wake-parent");
      const child = Thread.ref("failed-wake-child");
      return story(
        Story.runningTurn(parent, "delegate analysis"),
        Story.when(
          Thread.delegate(parent, "analyze logs", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /analyze logs/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "ANALYSIS_REPORT")),
        Story.emit(Provider.turnCompleted(child)),

        // Wake run fails -> task returns to pending without looping automatically.
        Story.turnStarts(parent, /ANALYSIS_REPORT/),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "Upstream error",
            code: "INTERNAL",
          }),
        ),
        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),

        // A subsequent user turn succeeds -> pending delegated completion is reliably redelivered.
        Story.when(Thread.send(parent, "please continue")),
        Story.turnStarts(parent, "please continue"),
        Story.emit(Provider.turnCompleted(parent)),

        Story.turnStarts(parent, /ANALYSIS_REPORT/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "failed", "completed", "completed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "does not duplicate a pending delegated completion if a later parent turn already acknowledged it",
    () => {
      const parent = Thread.ref("ack-after-fail-parent");
      const child = Thread.ref("ack-after-fail-child");
      return story(
        Story.runningTurn(parent, "delegate job"),
        Story.when(
          Thread.delegate(parent, "compute summary", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /compute summary/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "SUMMARY_TEXT")),
        Story.emit(Provider.turnCompleted(child)),

        // Wake run fails -> task returns to pending.
        Story.turnStarts(parent, /SUMMARY_TEXT/),
        Story.emit(Provider.turnFailed(parent, { message: "Temporary failure" })),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
        }),

        // Next turn explicitly reads/acknowledges the task before completing -> no duplicate wake.
        Story.when(Thread.send(parent, "check task status")),
        Story.turnStarts(parent, "check task status"),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "failed", "completed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "acknowledged");
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),
      );
    },
  );

  it.effect(
    "keeps delegated completion pending when a wake run ends interrupted without a user stop and redelivers later",
    () => {
      const parent = Thread.ref("unexpected-interrupt-parent");
      const child = Thread.ref("unexpected-interrupt-child");
      return story(
        Story.runningTurn(parent, "delegate work"),
        Story.when(
          Thread.delegate(parent, "audit config", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /audit config/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "AUDIT_DONE")),
        Story.emit(Provider.turnCompleted(child)),

        // Wake run ends interrupted unexpectedly (no user Stop request) -> stays pending, no loop.
        Story.turnStarts(parent, /AUDIT_DONE/),
        Story.emit(Provider.turnInterrupted(parent)),
        Story.runs(parent, ["completed", "interrupted"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),

        // Next completed parent turn redelivers the pending completion.
        Story.when(Thread.send(parent, "resume")),
        Story.turnStarts(parent, "resume"),
        Story.emit(Provider.turnCompleted(parent)),
        Story.turnStarts(parent, /AUDIT_DONE/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "interrupted", "completed", "completed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
        }),
      );
    },
  );
});
