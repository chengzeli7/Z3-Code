import { describe, expect, it } from "vite-plus/test";
import { managerSteerTarget, nextManagerQueueDelivery } from "./useManagerQueueDelivery";

interface Scene {
  readonly active?: "running" | "starting" | "failed" | "cancelled";
  readonly interruptOnly?: boolean;
  readonly held?: boolean;
  readonly stopped?: boolean;
  readonly compacting?: boolean;
  readonly sender?: "user" | "agent";
  readonly parked?: boolean;
  readonly slash?: boolean;
  readonly ended?: boolean;
  readonly switched?: boolean;
}

/** One message waiting behind a turn that is running, or that has just ended. */
function sceneProjection(scene: Scene) {
  return {
    thread: { id: "thread", activeProviderThreadId: "provider-thread" },
    runs: [
      {
        id: "ahead",
        ordinal: 1,
        status: scene.active ?? "completed",
        userMessageId: "first",
        providerThreadId: "provider-thread",
        activeAttemptId: "attempt",
        startedAt: 1,
      },
      {
        id: "queued",
        ordinal: 2,
        status: "queued",
        userMessageId: "second",
        providerThreadId: scene.switched ? "other" : "provider-thread",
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
        text: scene.slash ? "/review staged" : "2",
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
        capabilities: {
          turns: {
            supportsActiveSteering: !scene.interruptOnly,
            supportsInterrupt: true,
            supportsSteeringByInterruptRestart: true,
          },
        },
      },
    ],
    providerTurns: scene.active
      ? [{ runAttemptId: "attempt", status: scene.ended ? "completed" : "running" }]
      : [],
    turnItems: scene.stopped ? [{ runId: "ahead", type: "run_interrupt_request" }] : [],
  } as never;
}

function delivery(scene: Scene) {
  return nextManagerQueueDelivery(sceneProjection(scene));
}

describe("passing on a manager message the server queued", () => {
  it("never interrupts a running turn, even when it takes input", () => {
    expect(delivery({ active: "running" })).toBeNull();

    expect(delivery({ active: "running", compacting: true })).toBeNull();
    expect(delivery({ active: "starting" })).toBeNull();
  });

  it("only offers explicit steering for a steerable turn and an eligible message", () => {
    const target = (scene: Scene) =>
      managerSteerTarget(sceneProjection({ active: "running", ...scene }), "queued" as never);
    expect(target({})).toBe("ahead");
    expect(target({ stopped: true })).toBeNull();
    expect(target({ interruptOnly: true })).toBeNull();
    expect(target({ compacting: true })).toBeNull();
    expect(target({ parked: true })).toBeNull();
    expect(target({ switched: true })).toBeNull();
    expect(target({ sender: "agent" })).toBeNull();
  });

  it.each([{ slash: true }, { ended: true }] as const)("hides priority send for %j", (scene) => {
    expect(
      managerSteerTarget(sceneProjection({ active: "running", ...scene }), "queued" as never),
    ).toBeNull();
  });

  it("starts a held message once nothing is running, but not against a stop", () => {
    expect(delivery({ held: true })).toEqual({ type: "start", runId: "queued" });
    expect(delivery({ held: true, stopped: true })).toBeNull();
    expect(delivery({ held: true, active: "failed" })).toBeNull();
    expect(delivery({ held: true, active: "cancelled" })).toBeNull();
    expect(delivery({ active: "running", stopped: true })).toBeNull();
  });

  it("leaves alone what the server already delivers and what you did not send", () => {
    expect(delivery({})).toBeNull();
    expect(delivery({ active: "running", parked: true })).toBeNull();
    expect(delivery({ held: true, sender: "agent" })).toBeNull();
  });
});
