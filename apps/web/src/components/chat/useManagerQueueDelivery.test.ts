import { describe, expect, it } from "vite-plus/test";
import { nextManagerQueueDelivery } from "./useManagerQueueDelivery";

interface Scene {
  readonly active?: "running" | "starting";
  readonly held?: boolean;
  readonly stopped?: boolean;
  readonly compacting?: boolean;
  readonly sender?: "user" | "agent";
  readonly parked?: boolean;
}

/** One message waiting behind a turn that is running, or that has just ended. */
function delivery(scene: Scene, canSteer = true) {
  return nextManagerQueueDelivery(
    {
      thread: { id: "thread", activeProviderThreadId: "provider-thread" },
      runs: [
        {
          id: "ahead",
          ordinal: 1,
          status: scene.active ?? "completed",
          userMessageId: "first",
          activeAttemptId: "attempt",
          startedAt: 1,
        },
        {
          id: "queued",
          ordinal: 2,
          status: "queued",
          userMessageId: "second",
          startedAt: null,
          ...(scene.held ? { queueHeld: true } : {}),
          ...(scene.parked ? { steerWhenReadyRunId: "ahead" } : {}),
        },
      ],
      messages: [
        {
          id: "first",
          role: "user",
          createdBy: "user",
          text: scene.compacting ? "/compact" : "1",
          attachments: [],
        },
        {
          id: "second",
          role: "user",
          createdBy: scene.sender ?? "user",
          text: "2",
          attachments: [],
        },
      ],
      providerThreads: [
        { id: "provider-thread", appThreadId: "thread", providerSessionId: "session" },
      ],
      providerSessions: [
        {
          id: "session",
          status: "running",
          capabilities: { turns: { supportsActiveSteering: true } },
        },
      ],
      providerTurns: scene.active ? [{ runAttemptId: "attempt", status: "running" }] : [],
      turnItems: scene.stopped ? [{ runId: "ahead", type: "run_interrupt_request" }] : [],
    } as never,
    canSteer,
  );
}

describe("passing on a manager message the server queued", () => {
  it("joins the running turn as soon as it takes input", () => {
    expect(delivery({ active: "running" })).toEqual({
      type: "steer",
      runId: "queued",
      targetRunId: "ahead",
    });
    expect(delivery({ active: "running" }, false)).toBeNull();
    expect(delivery({ active: "running", compacting: true })).toBeNull();
    expect(delivery({ active: "starting" })).toBeNull();
  });

  it("starts a held message once nothing is running, but not against a stop", () => {
    expect(delivery({ held: true })).toEqual({ type: "start", runId: "queued" });
    expect(delivery({ held: true, stopped: true })).toBeNull();
    expect(delivery({ active: "running", stopped: true })).toBeNull();
  });

  it("leaves alone what the server already delivers and what you did not send", () => {
    expect(delivery({})).toBeNull();
    expect(delivery({ active: "running", parked: true })).toBeNull();
    expect(delivery({ held: true, sender: "agent" })).toBeNull();
  });
});
