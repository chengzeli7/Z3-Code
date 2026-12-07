import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../../session-logic";
import {
  createInitialBackgroundRelayState,
  deriveBackgroundRelayItems,
  dismissBackgroundRelay,
  markBackgroundRelayRead,
  reconcileBackgroundRelayState,
  releaseBackgroundScrollHold,
} from "./backgroundRelay.logic";

function userEntry(
  id: string,
  text: string,
  overrides: Partial<Extract<TimelineEntry, { kind: "message" }>["message"]> = {},
): TimelineEntry {
  const messageId = MessageId.make(id);
  return {
    id: messageId,
    kind: "message",
    createdAt: overrides.createdAt ?? "2026-12-07T10:00:00.000Z",
    message: {
      id: messageId,
      role: "user",
      text,
      runId: null,
      streaming: false,
      createdBy: "user",
      creationSource: "web",
      createdAt: overrides.createdAt ?? "2026-12-07T10:00:00.000Z",
      updatedAt: overrides.updatedAt ?? "2026-12-07T10:00:00.000Z",
      ...overrides,
    },
  };
}

function assistantEntry(
  id: string,
  text: string,
  overrides: Partial<Extract<TimelineEntry, { kind: "message" }>["message"]> = {},
): TimelineEntry {
  const messageId = MessageId.make(id);
  return {
    id: messageId,
    kind: "message",
    createdAt: overrides.createdAt ?? "2026-12-07T10:00:05.000Z",
    message: {
      id: messageId,
      role: "assistant",
      text,
      runId: null,
      streaming: false,
      createdAt: overrides.createdAt ?? "2026-12-07T10:00:05.000Z",
      updatedAt: overrides.updatedAt ?? "2026-12-07T10:00:05.000Z",
      ...overrides,
    },
  };
}

describe("backgroundRelay.logic", () => {
  it("ignores historical background messages on initial hydration and earlier-history paging", () => {
    const existingBg = userEntry("bg-old", "Old report", {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread-sub-1"),
      createdAt: "2026-12-07T09:00:00.000Z",
    });
    const human = userEntry("human-1", "Let's keep talking", {
      createdAt: "2026-12-07T10:00:00.000Z",
    });

    const initial = createInitialBackgroundRelayState("env:t1", true, [existingBg, human]);
    expect(initial.unreadIds).toEqual([]);
    expect(initial.holdScroll).toBe(false);

    // Prepending an older background message via "Load earlier turns" must not create unread items.
    const pagedBg = userEntry("bg-ancient", "Even older report", {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread-sub-0"),
      createdAt: "2026-12-07T08:00:00.000Z",
    });
    const afterPage = reconcileBackgroundRelayState(initial, {
      threadKey: "env:t1",
      hydrated: true,
      timelineEntries: [pagedBg, existingBg, human],
      isFollowingEnd: false,
      composerHasContent: false,
      composerFocused: false,
    });
    expect(afterPage.unreadIds).toEqual([]);
    expect(afterPage.holdScroll).toBe(false);
  });

  it("holds scroll and buffers unread background receipts during active human chat", () => {
    const human = userEntry("human-1", "How should we structure this?", {
      createdAt: "2026-12-07T10:00:00.000Z",
    });
    const reply = assistantEntry("asst-1", "Here is the plan.", {
      createdAt: "2026-12-07T10:00:05.000Z",
    });
    const initial = createInitialBackgroundRelayState("env:t1", true, [human, reply]);

    const bgRunId = RunId.make("run-bg-1");
    const bgMsg = userEntry("bg-live-1", "CI green on PR #42\n\nAll checks passed.", {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread-ci"),
      runId: bgRunId,
      createdAt: "2026-12-07T10:01:00.000Z",
    });
    const bgReply = assistantEntry("asst-bg-1", "Noted — PR #42 is green.", {
      runId: bgRunId,
      createdAt: "2026-12-07T10:01:05.000Z",
    });

    const next = reconcileBackgroundRelayState(initial, {
      threadKey: "env:t1",
      hydrated: true,
      timelineEntries: [human, reply, bgMsg, bgReply],
      isFollowingEnd: true,
      composerHasContent: false,
      composerFocused: false,
    });

    expect(next.unreadIds).toEqual([MessageId.make("bg-live-1")]);
    expect(next.holdScroll).toBe(true);

    const items = deriveBackgroundRelayItems(next.unreadIds, [human, reply, bgMsg, bgReply]);
    expect(items).toEqual([
      {
        messageId: MessageId.make("bg-live-1"),
        runId: bgRunId,
        createdAt: "2026-12-07T10:01:00.000Z",
        attribution: "agent",
        senderThreadId: ThreadId.make("thread-ci"),
        summary: "CI green on PR #42",
        replyPreview: "Noted — PR #42 is green.",
        replyStreaming: false,
      },
    ]);

    const afterSingleRead = markBackgroundRelayRead(next, MessageId.make("bg-live-1"));
    expect(afterSingleRead.unreadIds).toEqual([]);
    expect(afterSingleRead.holdScroll).toBe(false);
  });

  it("does not hold scroll in an autonomous background-only thread with an empty unfocused composer", () => {
    const initial = createInitialBackgroundRelayState("env:auto", true, []);
    const bgMsg = userEntry("bg-auto-1", "Worker started", {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread-worker"),
    });
    const next = reconcileBackgroundRelayState(initial, {
      threadKey: "env:auto",
      hydrated: true,
      timelineEntries: [bgMsg],
      isFollowingEnd: true,
      composerHasContent: false,
      composerFocused: false,
    });
    expect(next.unreadIds).toEqual([]);
    expect(next.holdScroll).toBe(false);
  });

  it("resets cleanly on thread switch, dismiss, and manual scroll-hold release", () => {
    const human = userEntry("human-1", "Hi", { createdAt: "2026-12-07T10:00:00.000Z" });
    const bg1 = userEntry("bg-1", "Update 1", {
      createdBy: "agent",
      creationSource: "mcp",
      linkedSender: {
        environmentId: EnvironmentId.make("env-remote"),
        threadId: ThreadId.make("thread-r1"),
        title: "Remote runner",
      },
      createdAt: "2026-12-07T10:01:00.000Z",
    });

    const base = createInitialBackgroundRelayState("env:t1", true, [human]);
    const held = reconcileBackgroundRelayState(base, {
      threadKey: "env:t1",
      hydrated: true,
      timelineEntries: [human, bg1],
      isFollowingEnd: true,
      composerHasContent: true,
      composerFocused: true,
    });
    expect(held.holdScroll).toBe(true);
    expect(held.unreadIds).toHaveLength(1);

    const released = releaseBackgroundScrollHold(held);
    expect(released.holdScroll).toBe(false);
    expect(released.unreadIds).toHaveLength(1);

    const dismissed = dismissBackgroundRelay(held);
    expect(dismissed.holdScroll).toBe(false);
    expect(dismissed.unreadIds).toEqual([]);

    const switched = reconcileBackgroundRelayState(held, {
      threadKey: "env:t2",
      hydrated: true,
      timelineEntries: [bg1],
      isFollowingEnd: true,
      composerHasContent: false,
      composerFocused: false,
    });
    expect(switched.threadKey).toBe("env:t2");
    expect(switched.unreadIds).toEqual([]);
    expect(switched.holdScroll).toBe(false);
  });
});
