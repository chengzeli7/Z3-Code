import { assert, describe, it } from "@effect/vitest";
import { ScheduledTaskId } from "@t3tools/contracts";

import { Provider, Story, Thread } from "../Story.ts";

describe("Spec: Runtime Auto Recovery (P0)", () => {
  const story = Story.make({ name: "runtime-auto-recovery" });

  it.effect(
    "retries transient 503 with backoff inside the same run without injecting fake user messages",
    () => {
      const t1 = Thread.ref("transient-503");
      return story(
        Story.runningTurn(t1, "analyze build logs"),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Service Unavailable (503)",
            code: "503",
            retryable: true,
            waitForSettle: false,
          }),
        ),
        Story.advance("10 millis"),
        Story.advance("3 seconds"),
        Story.turnStarts(t1, /analyze build logs/),
        Story.emit(Provider.assistantMessage(t1, "Recovered cleanly.")),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed"]),
        Story.projection(t1, (p) => {
          const userMessages = p.messages.filter((m) => m.role === "user");
          assert.equal(userMessages.length, 1, "no fake user continuation message created");
          const retryItem = p.turnItems.find(
            (item) => item.type === "error" && item.retry !== undefined,
          );
          assert.isDefined(retryItem);
          assert.equal(retryItem.status, "completed");
          assert.equal(retryItem.title, "Provider recovered");
        }),
      );
    },
  );

  it.effect(
    "recovers mid-turn opaque 400 INVALID_ARGUMENT via light retry then clean-session resume while cleaning dirty streaming tail",
    () => {
      const t1 = Thread.ref("mid-turn-400");
      return story(
        Story.runningTurn(t1, "refactor provider loop"),
        Story.emit(
          Provider.commandItem(t1, {
            id: "cmd-inspect",
            command: "rg -n foo apps/server",
            status: "completed",
          }),
        ),
        Story.emit(
          Provider.assistantSnapshot(t1, {
            id: "dirty-draft",
            text: "Checking the provider loop now...",
            streaming: true,
          }),
        ),
        // 1st mid-turn 400 -> cleans dirty tail, does 1 internal light retry in place with hidden continuation signal.
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Request contains an invalid argument.",
            code: "INVALID_ARGUMENT",
            retryable: true,
            waitForSettle: false,
          }),
        ),
        Story.advance("10 millis"),
        Story.advance("3 seconds"),
        Story.turnStarts(t1, /Internal Runtime Recovery Signal/),
        Story.projection(t1, (p) => {
          const dirtyMsg = p.messages.find((m) => m.text.includes("Checking the provider loop"));
          if (dirtyMsg !== undefined) {
            assert.isFalse(dirtyMsg.streaming, "dirty streaming tail frame was closed");
          }
        }),
        // New progress lands on the light retry, then another opaque 400 escalates to clean-session resume!
        Story.emit(
          Provider.commandItem(t1, {
            id: "cmd-step2",
            command: "git diff --stat",
            status: "completed",
          }),
        ),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Request contains an invalid argument.",
            code: "INVALID_ARGUMENT",
            retryable: true,
            waitForSettle: false,
          }),
        ),
        Story.advance("10 millis"),
        Story.advance("3 seconds"),
        Story.turnStarts(t1, /reset to a clean session/),
        Story.emit(Provider.assistantMessage(t1, "Refactor complete.")),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["completed"]),
        Story.projection(t1, (p) => {
          assert.equal(
            p.messages.filter((m) => m.role === "user").length,
            1,
            "still only the single real user message",
          );
          const attempt = p.attempts.find(
            (candidate) => candidate.id === p.runs[0]?.activeAttemptId,
          );
          assert.include(attempt?.nativeThreadId ?? "", "native:fresh:");
        }),
      );
    },
  );

  it.effect(
    "recovers context overflow via native compaction then hidden resume, and handles HTTP 413 via clean-session handoff",
    () => {
      const compactThread = Thread.ref("context-overflow-compact");
      const http413Thread = Thread.ref("context-overflow-413");
      return story(
        // Case 1: Native compaction supported -> compacts first, then resumes from breakpoint.
        Story.runningTurn(compactThread, "summarize huge repository"),
        Story.emit(
          Provider.commandItem(compactThread, {
            id: "cmd-scan",
            command: "ls -la",
            status: "completed",
          }),
        ),
        Story.emit(
          Provider.turnFailed(compactThread, {
            message: "The input token count exceeds the maximum number of tokens allowed.",
            code: "CONTEXT_LENGTH_EXCEEDED",
            retryable: true,
            waitForSettle: false,
          }),
        ),
        Story.advance("10 millis"),
        Story.advance("2 seconds"),
        Story.call(Provider.compactThread, { threadId: compactThread }),
        Story.succeed(Provider.compactThread),
        Story.emit(Provider.turnRunning(compactThread)),
        Story.emit(Provider.noWait(Provider.turnCompleted(compactThread))),
        Story.turnStarts(compactThread, /Conversation history was compacted/),
        Story.emit(Provider.assistantMessage(compactThread, "Summary finished after compaction.")),
        Story.emit(Provider.turnCompleted(compactThread)),
        Story.runs(compactThread, ["completed"]),
        Story.projection(compactThread, (p) => {
          assert.equal(p.messages.filter((m) => m.role === "user").length, 1);
        }),

        // Case 2: HTTP 413 payload too large -> skips in-place compaction and rotates to clean native session.
        Story.runningTurn(http413Thread, "inspect massive diff"),
        Story.emit(
          Provider.turnFailed(http413Thread, {
            message: "This thread's request is too large for the provider (HTTP 413).",
            code: "413",
            retryable: false,
            waitForSettle: false,
          }),
        ),
        Story.advance("10 millis"),
        Story.advance("2 seconds"),
        Story.turnStarts(http413Thread, /Internal Runtime Recovery Signal/),
        Story.emit(Provider.assistantMessage(http413Thread, "Recovered via clean session.")),
        Story.emit(Provider.turnCompleted(http413Thread)),
        Story.runs(http413Thread, ["completed"]),
        Story.projection(http413Thread, (p) => {
          assert.equal(p.messages.filter((m) => m.role === "user").length, 1);
          const attempt = p.attempts.find(
            (candidate) => candidate.id === p.runs[0]?.activeAttemptId,
          );
          assert.include(attempt?.nativeThreadId ?? "", "native:fresh:");
        }),
      );
    },
  );

  it.effect(
    "guards in-progress non-idempotent external write with verify-first directive and pauses for manual confirmation if stuck",
    () => {
      const t1 = Thread.ref("external-write-guard");
      return story(
        Story.runningTurn(t1, "push branch and notify Feishu"),
        Story.emit(
          Provider.commandItem(t1, {
            id: "cmd-push",
            command: "git push origin feat/auto-recovery",
            status: "running",
          }),
        ),
        // 1st transient failure while git push is in_progress -> MUST inject verify-first directive, never blind replay.
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Service Unavailable (503)",
            code: "503",
            retryable: true,
            waitForSettle: false,
          }),
        ),
        Story.advance("10 millis"),
        Story.advance("3 seconds"),
        Story.turnStarts(t1, /MUST NOT blindly replay/),
        // 2nd failure with zero progress and same in_progress external write -> pause for manual confirmation!
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Service Unavailable (503)",
            code: "503",
            retryable: true,
          }),
        ),
        Story.runs(t1, ["failed"]),
        Story.projection(t1, (p) => {
          const errorItem = p.turnItems.findLast(
            (item): item is Extract<typeof item, { readonly type: "error" }> =>
              item.type === "error" && item.status === "failed",
          );
          assert.isDefined(errorItem);
          assert.include(errorItem.failure.message, "manual confirmation");
          assert.include(errorItem.failure.message, "git_remote_write");
        }),
      );
    },
  );

  it.effect(
    "trips zero-progress circuit breaker after 2 consecutive zero-progress failures",
    () => {
      const t1 = Thread.ref("zero-progress-breaker");
      return story(
        Story.runningTurn(t1, "run check"),
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Bad Gateway (502)",
            code: "502",
            retryable: true,
            waitForSettle: false,
          }),
        ),
        Story.advance("10 millis"),
        Story.advance("3 seconds"),
        Story.turnStarts(t1, /run check/),
        // Attempt 2: zero progress -> consecutiveZeroProgress = 1 (still gets 1 more shot)
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Bad Gateway (502)",
            code: "502",
            retryable: true,
            waitForSettle: false,
          }),
        ),
        Story.advance("10 millis"),
        Story.advance("7 seconds"),
        Story.turnStarts(t1, /run check/),
        // Attempt 3: still zero progress -> consecutiveZeroProgress = 2 -> hard circuit breaker stops immediately!
        Story.emit(
          Provider.turnFailed(t1, {
            message: "Bad Gateway (502)",
            code: "502",
            retryable: true,
          }),
        ),
        Story.runs(t1, ["failed"]),
      );
    },
  );

  it.effect("hard rejects 401/402/first-packet-400 and scheduled tasks with zero retries", () => {
    const authThread = Thread.ref("hard-reject-401");
    const billingThread = Thread.ref("hard-reject-402");
    const firstPacket400 = Thread.ref("hard-reject-first-400");
    const scheduledThread = Thread.ref("scheduled-no-retry");
    return story(
      Story.runningTurn(authThread, "check auth"),
      Story.emit(
        Provider.turnFailed(authThread, {
          message: "Unauthorized",
          class: "permission_error",
          code: "401",
          retryable: true,
        }),
      ),
      Story.runs(authThread, ["failed"]),

      Story.runningTurn(billingThread, "check billing"),
      Story.emit(
        Provider.turnFailed(billingThread, {
          message: "Payment Required: insufficient balance",
          code: "402",
          retryable: true,
        }),
      ),
      Story.runs(billingThread, ["failed"]),

      Story.runningTurn(firstPacket400, "check static 400"),
      Story.emit(
        Provider.turnFailed(firstPacket400, {
          message: "Request contains an invalid argument.",
          code: "INVALID_ARGUMENT",
          retryable: false,
        }),
      ),
      Story.runs(firstPacket400, ["failed"]),

      Story.when(Thread.create(scheduledThread)),
      Story.when(
        Thread.send(scheduledThread, "periodic patrol", {
          createdBy: "agent",
          creationSource: "server",
          scheduledTaskId: ScheduledTaskId.make("sched-patrol-1"),
        }),
      ),
      Story.turnStarts(scheduledThread, /periodic patrol/),
      Story.emit(
        Provider.turnFailed(scheduledThread, {
          message: "Service Unavailable (503)",
          code: "503",
          retryable: true,
        }),
      ),
      Story.runs(scheduledThread, ["failed"]),
    );
  });
});
