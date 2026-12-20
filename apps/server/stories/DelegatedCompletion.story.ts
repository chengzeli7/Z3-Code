import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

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
          const wakeRun = p.runs[1];
          assert.isDefined(wakeRun);
          const wakeMessage = p.messages.find((message) => message.id === wakeRun.userMessageId);
          assert.isDefined(wakeMessage);
          assert.include(wakeMessage.text, "PATCH_VERIFIED");
          assert.deepEqual(wakeMessage.delegatedCompletion?.taskIds, [task.id]);
          const activeProviderThread = p.providerThreads.find(
            (candidate) => candidate.id === p.thread.activeProviderThreadId,
          );
          assert.isDefined(activeProviderThread);
          assert.include(activeProviderThread.nativeThreadRef?.nativeId ?? "", "native:fresh:");
          const finalAttempt = p.attempts.find((attempt) => attempt.id === wakeRun.activeAttemptId);
          assert.isDefined(finalAttempt);
          assert.equal(finalAttempt.providerThreadId, activeProviderThread.id);
          assert.equal(finalAttempt.nativeThreadId, activeProviderThread.nativeThreadRef?.nativeId);
          const wakeTurns = p.providerTurns.filter(
            (turn) => turn.runAttemptId === wakeRun.activeAttemptId,
          );
          assert.equal(wakeTurns.length, 2);
          const recoveredTurn = wakeTurns.at(-1);
          assert.isDefined(recoveredTurn);
          assert.notEqual(recoveredTurn.id, wakeTurns[0]?.id);
          assert.equal(finalAttempt.providerTurnId, recoveredTurn.id);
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
        Story.call(Provider.interruptTurn, { threadId: parent }),
        Story.succeed(Provider.interruptTurn),
        Story.turnStarts(parent, /Note: T3 Code stopped your prev[\s\S]*please continue/),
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

  it.effect(
    "recovers HTTP 404 Not Found identically to gRPC NOT_FOUND and persists the recovered attempt",
    () => {
      const parent = Thread.ref("http-404-parent");
      const child = Thread.ref("http-404-child");
      return story(
        Story.runningTurn(parent, "delegate http 404 check"),
        Story.when(
          Thread.delegate(parent, "verify status", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /verify status/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "HTTP_404_RECOVERED")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /HTTP_404_RECOVERED/),
        Story.emit(
          Provider.turnFailed(parent, {
            message: "Requested entity was not found.",
            code: "404 Not Found",
            retryable: true,
            threadDisposition: "broken",
            promptDropped: true,
            waitForSettle: false,
          }),
        ),

        Story.turnStarts(parent, /HTTP_404_RECOVERED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
          const wakeRun = p.runs[1];
          assert.isDefined(wakeRun);
          const attempt = p.attempts.find((candidate) => candidate.id === wakeRun.activeAttemptId);
          assert.include(attempt?.nativeThreadId ?? "", "native:fresh:");
          const recoveredTurn = p.providerTurns
            .filter((turn) => turn.runAttemptId === wakeRun.activeAttemptId)
            .at(-1);
          assert.isDefined(recoveredTurn);
          assert.equal(attempt?.providerTurnId, recoveredTurn.id);
        }),
      );
    },
  );

  it.effect(
    "does not replay stale-session 404 after partial substantive assistant text, but retries after a pure error notice",
    () => {
      const partialParent = Thread.ref("partial-reply-404-parent");
      const partialChild = Thread.ref("partial-reply-404-child");
      const noticeParent = Thread.ref("error-notice-404-parent");
      const noticeChild = Thread.ref("error-notice-404-child");
      return story(
        Story.runningTurn(partialParent, "delegate partial check"),
        Story.when(
          Thread.delegate(partialParent, "check logs", {
            as: partialChild,
            completionWake: "always",
          }),
        ),
        Story.turnStarts(partialChild, /check logs/),
        Story.emit(Provider.turnCompleted(partialParent)),

        Story.emit(Provider.assistantMessage(partialChild, "PARTIAL_CASE_DONE")),
        Story.emit(Provider.turnCompleted(partialChild)),

        Story.turnStarts(partialParent, /PARTIAL_CASE_DONE/),
        Story.emit(
          Provider.assistantMessage(
            partialParent,
            "HTTP 404 means the route is missing. I checked the logs and changed the config.",
          ),
        ),
        Story.emit(
          Provider.turnFailed(partialParent, {
            message: "Requested entity was not found.",
            code: "NOT_FOUND",
            retryable: true,
            threadDisposition: "broken",
            promptDropped: true,
          }),
        ),
        Story.runs(partialParent, ["completed", "failed"]),
        Story.projection(partialParent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
          assert.equal(p.subagents[0]?.completionDelivery?.deferredAfterFailure, true);
          const activeProviderThread = p.providerThreads.find(
            (candidate) => candidate.id === p.thread.activeProviderThreadId,
          );
          assert.notInclude(activeProviderThread?.nativeThreadRef?.nativeId ?? "", "native:fresh:");
        }),

        Story.runningTurn(noticeParent, "delegate notice check"),
        Story.when(
          Thread.delegate(noticeParent, "check banner", {
            as: noticeChild,
            completionWake: "always",
          }),
        ),
        Story.turnStarts(noticeChild, /check banner/),
        Story.emit(Provider.turnCompleted(noticeParent)),

        Story.emit(Provider.assistantMessage(noticeChild, "BANNER_CASE_DONE")),
        Story.emit(Provider.turnCompleted(noticeChild)),

        Story.turnStarts(noticeParent, /BANNER_CASE_DONE/),
        // Stream a pure provider error notice across chunks on the same message id.
        Story.emit(
          Provider.assistantSnapshot(noticeParent, {
            id: "error-banner-stream",
            text: "Agent",
            streaming: true,
          }),
        ),
        Story.emit(
          Provider.assistantSnapshot(noticeParent, {
            id: "error-banner-stream",
            text: "Agent execution terminated due to error: NOT_FOUND (code 404): Requested entity was not found.",
            streaming: false,
          }),
        ),
        Story.emit(
          Provider.turnFailed(noticeParent, {
            message: "Requested entity was not found.",
            code: "NOT_FOUND",
            retryable: true,
            threadDisposition: "broken",
            promptDropped: true,
            waitForSettle: false,
          }),
        ),
        Story.turnStarts(noticeParent, /BANNER_CASE_DONE/),
        Story.emit(Provider.turnCompleted(noticeParent)),
        Story.runs(noticeParent, ["completed", "completed"]),
        Story.projection(noticeParent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect("does not treat a 404 after switching models as stale-session recovery", () => {
    const parent = Thread.ref("model-switch-404-parent");
    const child = Thread.ref("model-switch-404-child");
    return story(
      Story.runningTurn(parent, "delegate before model switch"),
      Story.when(Thread.delegate(parent, "run audit", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /run audit/),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(
        Thread.setModel(parent, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "unknown-entitlement-model",
        }),
      ),
      Story.emit(Provider.assistantMessage(child, "AUDIT_RESULT")),
      Story.emit(Provider.turnCompleted(child)),

      Story.turnStarts(parent, /AUDIT_RESULT/),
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
        const activeProviderThread = p.providerThreads.find(
          (candidate) => candidate.id === p.thread.activeProviderThreadId,
        );
        assert.notInclude(activeProviderThread?.nativeThreadRef?.nativeId ?? "", "native:fresh:");
      }),
    );
  });

  it.effect(
    "persists the real recovery error when fresh-session turn start fails during stale-session recovery",
    () => {
      const parent = Thread.ref("recovery-error-parent");
      const child = Thread.ref("recovery-error-child");
      return story(
        Story.runningTurn(parent, "delegate recovery error"),
        Story.when(Thread.delegate(parent, "check patch", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /check patch/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "RECOVERY_ERR_RESULT")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /RECOVERY_ERR_RESULT/),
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

        Story.call(Provider.startTurn, { threadId: parent, text: /RECOVERY_ERR_RESULT/ }),
        Story.fail(
          Provider.startTurn,
          (call) =>
            new ProviderAdapter.ProviderAdapterTurnStartError({
              driver: call.driver,
              threadId: call.threadId,
              providerThreadId: call.providerThreadId,
              runId: call.runId,
              cause: "Fresh session bootstrap rejected",
            }),
        ),

        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          const wakeRun = p.runs[1];
          assert.isDefined(wakeRun);
          const errorItem = p.turnItems.findLast(
            (item) => item.runId === wakeRun.id && item.type === "error",
          );
          const errorMessage =
            errorItem?.type === "error" ? (errorItem.failure?.message ?? "") : "";
          assert.include(errorMessage, "The provider could not start this turn");
          assert.notInclude(errorMessage, "Requested entity was not found.");
          const attempt = p.attempts.find((candidate) => candidate.id === wakeRun.activeAttemptId);
          const activeProviderThread = p.providerThreads.find(
            (candidate) => candidate.id === p.thread.activeProviderThreadId,
          );
          assert.equal(attempt?.providerThreadId, activeProviderThread?.id);
          assert.include(attempt?.nativeThreadId ?? "", "native:fresh:");
          assert.isNull(attempt?.providerTurnId);
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
          assert.equal(p.subagents[0]?.completionDelivery?.deferredAfterFailure, true);
        }),
      );
    },
  );

  it.effect(
    "honors Stop during stale-session recovery without starting a rogue replacement turn",
    () => {
      const parent = Thread.ref("stop-during-recovery-parent");
      const child = Thread.ref("stop-during-recovery-child");
      const scriptedStory = Story.make({
        name: "stop-during-recovery",
        providers: { codex: { scriptFreshEnsureThread: true } },
      });
      return scriptedStory(
        Story.runningTurn(parent, "delegate stop race"),
        Story.when(
          Thread.delegate(parent, "inspect race", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /inspect race/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "RACE_PAYLOAD")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /RACE_PAYLOAD/),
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

        // Stop arrives while recovery is opening the replacement native thread.
        Story.call(Provider.ensureThread, { threadId: parent, forceNewNativeThread: true }),
        Story.when(Thread.stop(parent)),
        Story.call(Provider.interruptTurn, { threadId: parent }),
        Story.succeed(Provider.interruptTurn),
        Story.succeed(Provider.ensureThread),

        // Recovery must see the interrupt gate, settle interrupted, and never start a fresh turn.
        Story.runs(parent, ["completed", "interrupted"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
          assert.equal(p.runs[0]?.delegatedCompletion?.disposition, "stopped");
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),
      );
    },
  );

  it.effect(
    "interrupts a replacement turn if Stop arrives in the window while replacement startTurn is in flight",
    () => {
      const parent = Thread.ref("stop-in-flight-recovery-parent");
      const child = Thread.ref("stop-in-flight-recovery-child");
      return story(
        Story.runningTurn(parent, "delegate in-flight stop race"),
        Story.when(
          Thread.delegate(parent, "inspect in-flight race", {
            as: child,
            completionWake: "always",
          }),
        ),
        Story.turnStarts(child, /inspect in-flight race/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "IN_FLIGHT_STOP_PAYLOAD")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /IN_FLIGHT_STOP_PAYLOAD/),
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

        // Stop arrives while replacement startTurn is already in flight on the fresh session.
        Story.call(Provider.startTurn, { threadId: parent, text: /IN_FLIGHT_STOP_PAYLOAD/ }),
        Story.when(Thread.stop(parent)),
        Story.call(Provider.interruptTurn, { threadId: parent }),
        Story.succeed(Provider.interruptTurn),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.noWait(Provider.turnRunning(parent))),

        // RunExecutionService must detect the pending Stop under the thread lock and interrupt the NEW turn too.
        Story.call(Provider.interruptTurn, { threadId: parent }),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(parent)),

        Story.runs(parent, ["completed", "interrupted"]),
        Story.projection(parent, (p) => {
          const wakeRun = p.runs[1];
          assert.isDefined(wakeRun);
          const attempt = p.attempts.find((candidate) => candidate.id === wakeRun.activeAttemptId);
          assert.include(attempt?.nativeThreadId ?? "", "native:fresh:");
          const turns = p.providerTurns.filter(
            (turn) => turn.runAttemptId === wakeRun.activeAttemptId,
          );
          assert.equal(turns.length, 2);
          assert.equal(attempt?.providerTurnId, turns[1]?.id);
          assert.notEqual(attempt?.providerTurnId, turns[0]?.id);
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect(
    "exits cleanly on ownership loss during stale-session recovery without swallowing undelivered delegated tasks",
    () => {
      const parent = Thread.ref("ownership-lost-recovery-parent");
      const child = Thread.ref("ownership-lost-recovery-child");
      const scriptedStory = Story.make({
        name: "ownership-lost-recovery",
        providers: { codex: { scriptFreshEnsureThread: true } },
      });
      return scriptedStory(
        Story.runningTurn(parent, "delegate ownership race"),
        Story.when(
          Thread.delegate(parent, "inspect ownership", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /inspect ownership/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "OWNERSHIP_PAYLOAD")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /OWNERSHIP_PAYLOAD/),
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

        // While attempt 1 is suspended opening a fresh thread, a steering restart replaces ownership.
        Story.call(Provider.ensureThread, { threadId: parent, forceNewNativeThread: true }),
        Story.when(Thread.restart(parent, "new steering instruction")),
        Story.call(Provider.interruptTurn, { threadId: parent }),
        Story.succeed(Provider.interruptTurn),
        Story.succeed(Provider.ensureThread),

        // Attempt 2 runs the steering instruction cleanly while attempt 1 exits on ownership_lost.
        // Because attempt 1's wake was promptDropped (undelivered), the restart must NOT mark it delivered.
        Story.turnStarts(parent, "new steering instruction"),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
          assert.equal(p.subagents[0]?.completionDelivery?.deferredAfterFailure, true);
        }),
        Story.emit(Provider.turnCompleted(parent)),

        // Once the steering turn completes, the undelivered task is redelivered and settled.
        Story.turnStarts(parent, /OWNERSHIP_PAYLOAD/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "completed", "completed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect.each([false, true])(
    "real manual Continue inherits delegated completion ownership without duplicate wake (nativeAccepted=%s)",
    (nativeAccepted) => {
      const parent = Thread.ref(`manual-continue-parent-${nativeAccepted}`);
      const child = Thread.ref(`manual-continue-child-${nativeAccepted}`);
      const continueStory = Story.make({
        name: `manual-continue-${nativeAccepted}`,
        providers: { codex: { supportsResumeTurn: true } },
      });
      return continueStory(
        Story.runningTurn(parent, "delegate manual continue"),
        Story.when(
          Thread.delegate(parent, "prepare report", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /prepare report/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "MANUAL_CONTINUE_REPORT")),
        Story.emit(Provider.turnCompleted(child)),

        // Wake run is unexpectedly interrupted without a user Stop.
        Story.turnStarts(parent, /MANUAL_CONTINUE_REPORT/),
        Story.emit(Provider.turnInterrupted(parent, nativeAccepted ? {} : { promptDropped: true })),
        Story.runs(parent, ["completed", "interrupted"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
          assert.equal(p.subagents[0]?.completionDelivery?.deferredAfterFailure, true);
        }),

        // User clicks real Continue -> inherits delivery ownership and settles once with no second wake.
        Story.when(Thread.continue(parent)),
        nativeAccepted
          ? [
              Story.call(Provider.resumeTurn, { threadId: parent }),
              Story.succeed(Provider.resumeTurn),
              Story.emit(Provider.turnRunning(parent)),
            ]
          : Story.turnStarts(parent, /MANUAL_CONTINUE_REPORT/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "interrupted", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
          assert.isUndefined(task.completionDelivery?.deferredAfterFailure);
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
          const continuedRun = p.runs[2];
          assert.isDefined(continuedRun);
          const continuedMessage = p.messages.find(
            (message) => message.id === continuedRun.userMessageId,
          );
          assert.deepEqual(continuedMessage?.delegatedCompletion?.taskIds, [task.id]);
        }),
      );
    },
  );

  it.effect(
    "does not resurrect pending delegated tasks from a rolled-back parent run when a later turn completes",
    () => {
      const parent = Thread.ref("rollback-no-resurrect-parent");
      const child = Thread.ref("rollback-no-resurrect-child");
      return story(
        Story.runningTurn(parent, "delegate before rollback"),
        Story.when(Thread.delegate(parent, "gather data", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /gather data/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "OLD_TASK_DATA")),
        Story.emit(Provider.turnCompleted(child)),

        // Wake run fails -> task returns to pending on parent run 0.
        Story.turnStarts(parent, /OLD_TASK_DATA/),
        Story.emit(Provider.turnFailed(parent, { message: "Wake failed" })),
        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "pending");
        }),

        // Roll back past parent run 0, then complete a brand-new turn -> must NOT resurrect OLD_TASK_DATA.
        Story.when(Thread.rollback(parent, 0, { restoreFiles: false })),
        Story.call(Provider.rollbackThread, { threadId: parent }),
        Story.succeed(Provider.rollbackThread),

        Story.when(Thread.send(parent, "fresh unrelated turn")),
        Story.turnStarts(parent, "fresh unrelated turn"),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["rolled_back", "rolled_back", "completed"]),
      );
    },
  );

  it.effect(
    "disposes late child completion and never wakes parent when the parent run rolled back before the child finished",
    () => {
      const parent = Thread.ref("rollback-before-child-parent");
      const child = Thread.ref("rollback-before-child-child");
      return story(
        Story.runningTurn(parent, "delegate before early rollback"),
        Story.when(
          Thread.delegate(parent, "slow background task", { as: child, completionWake: "always" }),
        ),
        Story.turnStarts(child, /slow background task/),
        Story.emit(Provider.turnCompleted(parent)),

        // Roll back the parent run while the delegated child is still running.
        Story.when(Thread.rollback(parent, 0, { restoreFiles: false })),
        Story.call(Provider.rollbackThread, { threadId: parent }),
        Story.succeed(Provider.rollbackThread),

        // Child finishes after rollback -> must be disposed and must NOT wake the parent.
        Story.emit(Provider.assistantMessage(child, "LATE_AFTER_ROLLBACK")),
        Story.emit(Provider.turnCompleted(child)),

        Story.runs(parent, ["rolled_back"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "completed");
          assert.equal(task.completionDelivery?.state, "disposed");
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),
      );
    },
  );

  it.effect(
    "does not deadlock outer delegator A when middle child B's wake from C fails, while preserving B's later redelivery",
    () => {
      const threadA = Thread.ref("nested-a");
      const threadB = Thread.ref("nested-b");
      const threadC = Thread.ref("nested-c");
      return story(
        // A delegates to B.
        Story.runningTurn(threadA, "coordinate nested task"),
        Story.when(
          Thread.delegate(threadA, "run stage B", { as: threadB, completionWake: "always" }),
        ),
        Story.turnStarts(threadB, /run stage B/),
        Story.emit(Provider.turnCompleted(threadA)),

        // B delegates to C and finishes its initial turn.
        Story.when(
          Thread.delegate(threadB, "run leaf C", { as: threadC, completionWake: "always" }),
        ),
        Story.turnStarts(threadC, /run leaf C/),
        Story.emit(Provider.turnCompleted(threadB)),

        // C finishes and wakes B.
        Story.emit(Provider.assistantMessage(threadC, "LEAF_C_RESULT")),
        Story.emit(Provider.turnCompleted(threadC)),

        // B's wake fails -> C is deferred (pending + deferredAfterFailure), so A MUST receive B's
        // failure immediately instead of waiting forever on C.
        Story.turnStarts(threadB, /LEAF_C_RESULT/),
        Story.emit(
          Provider.turnFailed(threadB, {
            message: "Middle worker wake failed",
            code: "INTERNAL",
          }),
        ),

        Story.turnStarts(threadA, /Middle worker wake failed/),
        Story.emit(Provider.turnCompleted(threadA)),

        Story.runs(threadA, ["completed", "completed"]),
        Story.runs(threadB, ["completed", "failed"]),
        Story.projection(threadA, (p) => {
          const taskB = p.subagents[0];
          assert.isDefined(taskB);
          assert.equal(taskB.status, "failed");
          assert.equal(taskB.completionDelivery?.state, "delivered");
        }),
        Story.projection(threadB, (p) => {
          const taskC = p.subagents[0];
          assert.isDefined(taskC);
          assert.equal(taskC.status, "completed");
          assert.equal(taskC.completionDelivery?.state, "pending");
          assert.equal(taskC.completionDelivery?.deferredAfterFailure, true);
        }),

        // If B is later woken externally and completes a turn, C is still reliably redelivered to B.
        Story.when(Thread.send(threadB, "recover middle thread")),
        Story.call(Provider.interruptTurn, { threadId: threadB }),
        Story.succeed(Provider.interruptTurn),
        Story.turnStarts(threadB, /Note: T3 Code stopped your prev[\s\S]*recover middle thread/),
        Story.emit(Provider.turnCompleted(threadB)),
        Story.turnStarts(threadB, /LEAF_C_RESULT/),
        Story.emit(Provider.assistantMessage(threadB, "B_RECOVERED_WITH_C")),
        Story.emit(Provider.turnCompleted(threadB)),

        Story.turnStarts(threadA, /Delegated task/),
        Story.emit(Provider.turnCompleted(threadA)),

        Story.runs(threadB, ["completed", "failed", "completed", "completed"]),
        Story.projection(threadB, (p) => {
          const taskC = p.subagents[0];
          assert.isDefined(taskC);
          assert.equal(taskC.completionDelivery?.state, "delivered");
          assert.isUndefined(taskC.completionDelivery?.deferredAfterFailure);
        }),
      );
    },
  );
});
