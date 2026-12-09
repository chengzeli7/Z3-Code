import { describe, expect, it } from "vite-plus/test";

import { ComposerContextId, EnvironmentId, GuestMessageId, ThreadId } from "@t3tools/contracts";

import {
  isBackgroundInboundMessage,
  resolveUserMessageFileCards,
  resolveUserMessagePresentation,
} from "./userMessage.ts";

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](t3-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](t3-context://v1/file/missing)",
      "[report.pdf](t3-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });

  it("treats cross-thread sender messages as agent inbound even without agent createdBy", () => {
    const senderThreadId = ThreadId.make("thread-child");
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        senderThreadId,
        text: "Build finished",
      }),
    ).toEqual({
      text: "Build finished",
      attribution: "agent",
      scheduledTaskId: undefined,
    });
    expect(
      isBackgroundInboundMessage({
        id: "msg-1",
        role: "user",
        createdBy: "user",
        senderThreadId,
        text: "Build finished",
      }),
    ).toBe(true);
    expect(
      isBackgroundInboundMessage({
        id: "thread:import:deadbeef:continue",
        role: "user",
        createdBy: "agent",
        linkedSender: {
          environmentId: EnvironmentId.make("env-remote"),
          threadId: senderThreadId,
          title: "Moved",
        },
        text: "Continue",
      }),
    ).toBe(false);
    expect(
      isBackgroundInboundMessage({
        id: "msg-human",
        role: "user",
        createdBy: "user",
        creationSource: "web",
        text: "Hey there",
      }),
    ).toBe(false);
  });
});
