import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  antigravitySubagentLaunches,
  describeAntigravitySubagentLaunches,
  readAntigravityChildrenAtWork,
  readAntigravityChildWork,
  readAntigravityDetachedChildrenAtWork,
  readAntigravityLiveBackgroundTasks,
  readAntigravityPendingReply,
  readAntigravityPromptBackgroundActivity,
  readAntigravitySubagentTranscript,
  transcriptToSubagentEntries,
} from "./AntigravityChildWork.ts";
import { sanitizeAntigravityToolPayload } from "./AntigravityProtocol.ts";
import {
  autoApproved,
  CHILD,
  invokeStep,
  LAUNCH,
  makeProfile,
  ROOT,
  transcriptLines,
} from "./AntigravityChildWork.testkit.ts";

const read = (
  profileDirectory: string,
  nativeTaskId: string,
  launch: { readonly title: string | null; readonly prompt: string } = {
    title: null,
    prompt: "Readme check",
  },
  siblings: ReadonlyArray<{
    readonly nativeTaskId: string;
    readonly title: string | null;
    readonly prompt: string;
  }> = [],
) =>
  readAntigravityChildWork({
    profileDirectory,
    rootSessionId: ROOT,
    nativeTaskId,
    launch,
    siblings,
  });

// Shapes as agy 1.5.25 writes them when a server restart or the user's Stop ends a detached child.
const STOPPED_AT = "2026-12-06T23:14:17.452478Z";
const BEFORE_STOP = "2026-12-06T23:14:10Z";
const stopNotice = (reason: string) => ({
  id: "stop-notice",
  recipient: ROOT,
  sender: "system",
  priority: "MESSAGE_PRIORITY_LOW",
  timestamp: STOPPED_AT,
  content: `[Notice] All your subagents and background tasks have been stopped due to ${reason}. If you want a subagent to continue working, it needs to be revived by sending it a new message. If resuming work, please check on status and restart as needed.`,
});
const launchStep = {
  step_index: 0,
  source: "SYSTEM",
  type: "SYSTEM_MESSAGE",
  status: "DONE",
  created_at: "2026-12-06T23:13:53Z",
  content: "Run the task in the background and wait for it.",
};
const taskWake = {
  id: "task-wake",
  sender: `${CHILD}/task-2`,
  recipient: CHILD,
  priority: "MESSAGE_PRIORITY_HIGH",
  timestamp: "2026-12-06T23:14:10.120Z",
  content: "Background task task-2 finished.",
};
type StoppedCase = {
  readonly name: string;
  readonly reason: string;
  readonly lastStep: Readonly<Record<string, unknown>>;
  readonly childMessages?: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly unread?: ReadonlyArray<string>;
};
// One row per stopped child seen live; per-shape checks missed each of them.
const STOPPED_CASES: ReadonlyArray<StoppedCase> = [
  {
    name: "a response waiting on the background task the stop killed",
    reason: "user force cancellation",
    lastStep: { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: BEFORE_STOP },
    // agy reports the killed task after the notice, at low priority, without waking the child.
    childMessages: [
      {
        id: "task-killed",
        sender: `${CHILD}/task-2`,
        recipient: CHILD,
        priority: "MESSAGE_PRIORITY_LOW",
        timestamp: "2026-12-06T23:14:17.467040Z",
        content: "Background task task-2 was stopped.",
      },
    ],
    unread: ["task-killed"],
  },
  {
    name: "a tool call the stop cut off",
    reason: "user force cancellation",
    lastStep: { step_index: 1, type: "GENERIC", status: "CANCELED", created_at: BEFORE_STOP },
  },
  {
    name: "a response the stop cut off",
    reason: "user force cancellation",
    lastStep: {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      status: "CANCELED",
      created_at: BEFORE_STOP,
    },
  },
  {
    name: "a dequeued wake it never answered",
    reason: "server restart",
    lastStep: {
      step_index: 1,
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      status: "DONE",
      created_at: BEFORE_STOP,
      content: `<SYSTEM_MESSAGE>[Message] sender=${CHILD}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Background task task-2 finished.</SYSTEM_MESSAGE>`,
    },
    childMessages: [taskWake],
  },
];

/** A detached child launched by ROOT as `call_child`, with the given transcript tail and inboxes. */
const detachedChildProfile = (input: {
  readonly swarm?: boolean;
  readonly lastStep: Readonly<Record<string, unknown>>;
  readonly childMessages?: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly unread?: ReadonlyArray<string>;
  readonly parentMessages?: ReadonlyArray<Readonly<Record<string, unknown>>>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-stopped-" });
    const write = (segments: ReadonlyArray<string>, body: string) => {
      const file = path.join(profile, "antigravity-acp", "brain", ...segments);
      return fs
        .makeDirectory(path.dirname(file), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(file, body)));
    };
    yield* write(
      [ROOT, ".system_generated", "subagents", `${CHILD}.json`],
      JSON.stringify({
        conversationId: CHILD,
        subagentDescriptor: { typeName: "self", role: "self" },
        state: "SUBAGENT_STATE_ALIVE",
      }),
    );
    if (input.swarm) {
      yield* write(
        [ROOT, ".system_generated", "swarm", "members.json"],
        JSON.stringify({
          members: { monitor: { conversation_id: CHILD, phase: "RUNNING", wake_mode: "working" } },
        }),
      );
    }
    const childMessages = [
      {
        id: "launch",
        sender: ROOT,
        recipient: CHILD,
        priority: "MESSAGE_PRIORITY_HIGH",
        timestamp: "2026-12-06T23:13:53.264Z",
        content: launchStep.content,
        sourceMetadata: {
          tool: {
            conversationId: ROOT,
            toolCall: {
              id: "call_child",
              name: input.swarm ? "swarm" : "invoke_subagent",
              argumentsJson: JSON.stringify(
                input.swarm
                  ? { action: "add", name: "monitor", brief: launchStep.content }
                  : { Role: "self", Prompt: launchStep.content },
              ),
            },
          },
        },
      },
      ...(input.childMessages ?? []),
    ];
    for (const message of childMessages) {
      yield* write(
        [CHILD, ".system_generated", "messages", `${String(message.id)}.json`],
        JSON.stringify(message),
      );
    }
    const unread = new Set(input.unread ?? []);
    yield* write(
      [CHILD, ".system_generated", "messages", "read.json"],
      JSON.stringify(
        Object.fromEntries(
          childMessages.map((message) => [String(message.id), !unread.has(String(message.id))]),
        ),
      ),
    );
    yield* write(
      [CHILD, ".system_generated", "logs", "transcript.jsonl"],
      [launchStep, input.lastStep].map((step) => `${JSON.stringify(step)}\n`).join(""),
    );
    for (const message of input.parentMessages ?? []) {
      yield* write(
        [ROOT, ".system_generated", "messages", `${String(message.id)}.json`],
        JSON.stringify(message),
      );
    }
    return profile;
  });

/** The child's launch call ids each reader still counts as at work. */
const childAtWork = (profileDirectory: string) =>
  Effect.all([
    readAntigravityChildrenAtWork({
      profileDirectory,
      rootSessionId: ROOT,
      toolCallIds: ["call_child"],
    }).pipe(Effect.map((report) => report.atWork)),
    readAntigravityDetachedChildrenAtWork({ profileDirectory, rootSessionId: ROOT }).pipe(
      Effect.map((children) => children.map((child) => child.nativeTaskId)),
    ),
  ]);
const AT_WORK = [["call_child"], ["call_child"]];
const STOPPED = [[], []];

it.layer(NodeServices.layer)("readAntigravityChildWork", (it) => {
  it.effect("follows an auto-approved call id through its planner step to the record", () =>
    Effect.gen(function* () {
      const { profile } = yield* makeProfile({ steps: autoApproved });
      const [child, ...rest] = yield* read(profile, `${ROOT}:1`);
      expect(rest).toEqual([]);
      expect(child).toMatchObject({
        conversationId: CHILD,
        role: LAUNCH.role,
        prompt: LAUNCH.prompt,
        truncated: false,
      });
      // The launch envelope repeats the prompt shown above, so the steps start with the child's work.
      expect(child?.steps?.map((step) => step.text ?? step.toolCalls[0]?.name)).toEqual([
        "view_file",
        "2: child read marker 4242",
        "marker 4242 found",
      ]);
      expect(child?.steps?.[0]?.toolCalls[0]?.input).toBe('{"AbsolutePath":"/project/README.md"}');
    }),
  );

  it.effect("matches a permission-prompt call by its launch text, only when unique", () =>
    Effect.gen(function* () {
      const other = { role: "Test Runner", prompt: "Run the tests" };
      const long = { role: "Long Reader", prompt: `Read this:\n🚀${"x".repeat(7_999)}` };
      // A role's leading byte order mark is part of its text.
      const marked = { role: "\uFEFFMarked", prompt: "Check the mark" };
      const { profile } = yield* makeProfile({
        steps: (logUri) => [
          [
            2,
            127,
            invokeStep({ callId: "x", launches: [LAUNCH], children: [{ id: CHILD, logUri }] }),
          ],
          [
            8,
            127,
            invokeStep({ callId: "w", launches: [long], children: [{ id: CHILD, logUri }] }),
          ],
          [
            10,
            127,
            invokeStep({ callId: "v", launches: [marked], children: [{ id: CHILD, logUri }] }),
          ],
          [
            4,
            127,
            invokeStep({ callId: "y", launches: [other], children: [{ id: CHILD, logUri }] }),
          ],
          [
            6,
            127,
            invokeStep({ callId: "z", launches: [other], children: [{ id: CHILD, logUri }] }),
          ],
        ],
      });
      const opaque = "35bea692fa95447fbdae6333fec5515f";
      const matched = yield* read(profile, opaque, describeAntigravitySubagentLaunches([LAUNCH]));
      expect(matched.map((child) => child.role)).toEqual([LAUNCH.role]);
      // T3 knows a second batch with this text that the agent has not recorded yet.
      const twin = { nativeTaskId: "f00d", ...describeAntigravitySubagentLaunches([LAUNCH]) };
      expect(
        yield* read(profile, opaque, describeAntigravitySubagentLaunches([LAUNCH]), [twin]),
      ).toEqual([]);
      // T3 stores the launch from the bounded tool payload, which keeps only a long prompt's tail.
      const stored = antigravitySubagentLaunches(
        sanitizeAntigravityToolPayload({ Subagents: [{ Role: long.role, Prompt: long.prompt }] }),
      );
      const longMatch = yield* read(profile, opaque, describeAntigravitySubagentLaunches(stored!));
      expect(longMatch.map((child) => child.prompt)).toEqual([long.prompt]);
      const savedLaunch = {
        title: long.role,
        prompt: `[Earlier output truncated]\n\n\uDE80${"x".repeat(7_999)}`,
      };
      expect((yield* read(profile, opaque, savedLaunch)).map((child) => child.prompt)).toEqual([
        long.prompt,
      ]);
      expect(
        yield* read(profile, opaque, describeAntigravitySubagentLaunches([marked])),
      ).toHaveLength(1);
      expect(yield* read(profile, opaque, { title: "Marked", prompt: marked.prompt })).toEqual([]);
      expect(yield* read(profile, opaque, describeAntigravitySubagentLaunches([other]))).toEqual(
        [],
      );
      expect(yield* read(profile, opaque, { title: null, prompt: "Readme check" })).toEqual([]);
    }),
  );

  it.effect("reads no transcript outside the child's own profile path", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-outside-" });
      const secret = path.join(outside, "transcript.jsonl");
      yield* fs.writeFileString(secret, JSON.stringify(transcriptLines[3]) + "\n");
      const named = yield* makeProfile({
        steps: () => autoApproved(NodeURL.pathToFileURL(secret).href),
      });
      const [namedChild] = yield* read(named.profile, `${ROOT}:1`);
      expect(namedChild?.role).toBe(LAUNCH.role);
      expect(namedChild?.steps).toBeNull();

      const linked = yield* makeProfile({ steps: autoApproved });
      yield* fs.remove(linked.transcriptPath);
      yield* fs.symlink(secret, linked.transcriptPath);
      const [linkedChild] = yield* read(linked.profile, `${ROOT}:1`);
      expect(linkedChild?.steps).toBeNull();
    }),
  );

  it.effect("reads only the tail of a large transcript", () =>
    Effect.gen(function* () {
      const filler = JSON.stringify({
        step_index: 0,
        type: "VIEW_FILE",
        status: "DONE",
        content: "x".repeat(10_000),
      });
      const { profile } = yield* makeProfile({
        steps: autoApproved,
        transcript: `${Array.from({ length: 40 }, () => filler).join("\n")}\n${JSON.stringify(transcriptLines[3])}\n`,
      });
      const [child] = yield* read(profile, `${ROOT}:1`);
      expect(child?.truncated).toBe(true);
      expect(child?.steps?.length).toBeLessThan(40);
      expect(child?.steps?.at(-1)?.text).toBe("marker 4242 found");
      expect(child?.steps?.[0]?.text?.length).toBeLessThanOrEqual(4_001);

      const lastLine = JSON.stringify(transcriptLines[3]) + "\n";
      const step = { step_index: 2, type: "VIEW_FILE", content: "" };
      const remaining = 256 * 1024 - Buffer.byteLength(JSON.stringify(step) + "\n" + lastLine);
      const firstLine = JSON.stringify({
        ...step,
        content: "é".repeat(Math.floor(remaining / 2)) + "x".repeat(remaining % 2),
      });
      const aligned = yield* makeProfile({
        steps: autoApproved,
        transcript: `${filler}\n${firstLine}\n${lastLine}`,
      });
      const [alignedChild] = yield* read(aligned.profile, `${ROOT}:1`);
      expect(alignedChild).toMatchObject({
        truncated: true,
        steps: [{ index: 2 }, { index: 3 }],
      });

      const paddedLine = firstLine.padEnd(firstLine.length + Buffer.byteLength(lastLine) + 1);
      const undelimited = yield* makeProfile({
        steps: autoApproved,
        transcript: filler + paddedLine,
      });
      const [undelimitedChild] = yield* read(undelimited.profile, `${ROOT}:1`);
      expect(undelimitedChild).toMatchObject({ truncated: true, steps: [] });
    }),
  );

  it.effect("follows a detached 1.5 launch id through the child's inbox to its transcript", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-detached-" });
      const sibling = "b468c0e1-d2f3-4a5b-6c7d-8e9f0a1b2c3d";
      const writeJson = (segments: ReadonlyArray<string>, value: unknown) => {
        const file = path.join(profile, "antigravity-acp", "brain", ...segments);
        return fs
          .makeDirectory(path.dirname(file), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(file, JSON.stringify(value))));
      };
      const writeTranscript = (
        conversationId: string,
        lines: ReadonlyArray<Record<string, unknown>>,
      ) => {
        const file = path.join(
          profile,
          "antigravity-acp",
          "brain",
          conversationId,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        return fs
          .makeDirectory(path.dirname(file), { recursive: true })
          .pipe(
            Effect.andThen(
              fs.writeFileString(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n"),
            ),
          );
      };

      // Matches real agy 1.5.12 records (no legacy step_type=127 database row).
      yield* writeJson([ROOT, ".system_generated", "subagents", `${CHILD}.json`], {
        conversationId: CHILD,
        subagentDescriptor: { typeName: "research", role: LAUNCH.role },
        state: "SUBAGENT_STATE_ALIVE",
      });
      yield* writeJson([CHILD, ".system_generated", "messages", "launch.json"], {
        sender: ROOT,
        content: LAUNCH.prompt,
        sourceMetadata: {
          tool: {
            conversationId: ROOT,
            stepIndex: 2,
            toolCall: {
              id: "call_11340266277043349041",
              name: "invoke_subagent",
              argumentsJson: JSON.stringify({
                TypeName: "research",
                Role: LAUNCH.role,
                Prompt: LAUNCH.prompt,
              }),
            },
          },
        },
      });
      yield* writeJson([CHILD, ".system_generated", "messages", "read.json"], { launch: true });
      yield* writeTranscript(CHILD, [
        {
          step_index: 0,
          type: "SYSTEM_MESSAGE",
          status: "DONE",
          content: `<SYSTEM_MESSAGE>\n[Message] sender=${ROOT} content=${LAUNCH.prompt}\n</SYSTEM_MESSAGE>`,
        },
        {
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          tool_calls: [{ name: "read_file", args: { Path: '"/project/README.md"' } }],
        },
        {
          step_index: 2,
          type: "GENERIC",
          status: "DONE",
          content: "2: MAGIC_TOKEN=probe-38478-ok",
        },
      ]);

      // A second detached child without argumentsJson falls back to descriptor role + message content.
      yield* writeJson([ROOT, ".system_generated", "subagents", `${sibling}.json`], {
        conversationId: sibling,
        subagentDescriptor: { typeName: "research", role: "Line Counter" },
      });
      yield* writeJson([sibling, ".system_generated", "messages", "launch.json"], {
        sender: ROOT,
        content: "Count lines in README.md",
        sourceMetadata: {
          tool: {
            toolCall: { id: "call_22340266277043349042", name: "invoke_subagent" },
          },
        },
      });
      // A follow-up send_message must not be treated as a launch.
      yield* writeJson([sibling, ".system_generated", "messages", "followup.json"], {
        sender: ROOT,
        content: "Also check LICENSE",
        sourceMetadata: {
          tool: {
            toolCall: { id: "call_followup", name: "send_message" },
          },
        },
      });

      const [first, ...firstRest] = yield* read(profile, "call_11340266277043349041", {
        title: LAUNCH.role,
        prompt: LAUNCH.prompt,
      });
      expect(firstRest).toEqual([]);
      expect(first).toMatchObject({
        conversationId: CHILD,
        role: LAUNCH.role,
        prompt: LAUNCH.prompt,
        truncated: false,
      });
      expect(first?.steps?.map((step) => step.text ?? step.toolCalls[0]?.name)).toEqual([
        "read_file",
        "2: MAGIC_TOKEN=probe-38478-ok",
      ]);
      expect(first?.steps?.[0]?.toolCalls[0]?.input).toBe('{"Path":"/project/README.md"}');

      // Missing transcript still returns the proven child with steps: null.
      const [second] = yield* read(profile, "call_22340266277043349042", {
        title: "Line Counter",
        prompt: "Count lines in README.md",
      });
      expect(second).toEqual({
        conversationId: sibling,
        role: "Line Counter",
        prompt: "Count lines in README.md",
        steps: null,
        truncated: false,
      });

      // Unknown id and send_message id return nothing.
      expect(yield* read(profile, "call_unknown")).toEqual([]);
      expect(yield* read(profile, "call_followup")).toEqual([]);

      // Another child claiming the same toolCall id makes ownership ambiguous.
      yield* writeJson([sibling, ".system_generated", "messages", "dup.json"], {
        sender: ROOT,
        content: LAUNCH.prompt,
        sourceMetadata: {
          tool: {
            toolCall: { id: "call_11340266277043349041", name: "invoke_subagent" },
          },
        },
      });
      expect(yield* read(profile, "call_11340266277043349041")).toEqual([]);
    }),
  );

  it.effect("counts a detached child killed before it reported as no longer at work", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-killed-" });
      const killed = "0a591388-d9d9-439d-a2a0-90932fd25b39";
      const writeJson = (segments: ReadonlyArray<string>, value: unknown) => {
        const file = path.join(profile, "antigravity-acp", "brain", ...segments);
        return fs
          .makeDirectory(path.dirname(file), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(file, JSON.stringify(value))));
      };
      const child = (conversationId: string, state: string, callId: string) =>
        Effect.all([
          writeJson([ROOT, ".system_generated", "subagents", `${conversationId}.json`], {
            conversationId,
            subagentDescriptor: { typeName: "research", role: LAUNCH.role },
            state,
          }),
          writeJson([conversationId, ".system_generated", "messages", "launch.json"], {
            sender: ROOT,
            content: LAUNCH.prompt,
            sourceMetadata: {
              tool: { conversationId: ROOT, toolCall: { id: callId, name: "invoke_subagent" } },
            },
          }),
        ]);

      // agy 1.5.13 `manage_subagents(kill)` only rewrites the record's state; nothing reaches the parent's inbox.
      yield* child(CHILD, "SUBAGENT_STATE_ALIVE", "call_alive");
      yield* child(killed, "SUBAGENT_STATE_KILLED", "call_killed");

      expect(
        yield* readAntigravityChildrenAtWork({
          profileDirectory: profile,
          rootSessionId: ROOT,
          toolCallIds: ["call_alive", "call_killed"],
        }),
      ).toEqual({ atWork: ["call_alive"], parked: [], ended: ["call_killed"] });
    }),
  );

  it.effect("counts a detached child the runtime reported idle as no longer at work", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-idle-" });
      const writeJson = (segments: ReadonlyArray<string>, value: unknown) => {
        const file = path.join(profile, "antigravity-acp", "brain", ...segments);
        return fs
          .makeDirectory(path.dirname(file), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(file, JSON.stringify(value))));
      };

      // Shapes as agy 1.5.19 writes them when a `self` child ends its turn without send_message:
      // the record stays ALIVE and the parent's inbox gets a `system` notice naming the child.
      yield* writeJson([ROOT, ".system_generated", "subagents", `${CHILD}.json`], {
        conversationId: CHILD,
        subagentDescriptor: { typeName: "self", role: "self" },
        state: "SUBAGENT_STATE_ALIVE",
      });
      yield* writeJson([CHILD, ".system_generated", "messages", "launch.json"], {
        sender: ROOT,
        content: "Reply directly with PONG. Do not call send_message.",
        sourceMetadata: {
          tool: { conversationId: ROOT, toolCall: { id: "call_idle", name: "invoke_subagent" } },
        },
      });
      yield* writeJson([ROOT, ".system_generated", "messages", "idle.json"], {
        id: "idle",
        recipient: ROOT,
        sender: "system",
        priority: "MESSAGE_PRIORITY_HIGH",
        content: `Subagent ${CHILD} has gone idle. This was the subagent's most recent response: PONG`,
        sourceMetadata: {
          conversationId: CHILD,
          stepIndex: 1,
          rootConversationId: ROOT,
          contentKind: "CONTENT_KIND_CONVERSATION",
        },
      });

      expect(
        yield* readAntigravityChildrenAtWork({
          profileDirectory: profile,
          rootSessionId: ROOT,
          toolCallIds: ["call_idle"],
        }),
      ).toEqual({ atWork: [], parked: [], ended: [] });
    }),
  );

  it.effect(
    "keeps tracking detached children and unread wakes past 256 inbox messages and 64 killed records",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-long-session-" });
        const writeJson = (segments: ReadonlyArray<string>, value: unknown) => {
          const file = path.join(profile, "antigravity-acp", "brain", ...segments);
          return fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(file, JSON.stringify(value))));
        };

        yield* writeJson([ROOT, ".system_generated", "subagents", `${CHILD}.json`], {
          conversationId: CHILD,
          subagentDescriptor: { typeName: "research", role: LAUNCH.role },
          state: "SUBAGENT_STATE_ALIVE",
        });
        yield* writeJson([CHILD, ".system_generated", "messages", "launch.json"], {
          sender: ROOT,
          timestamp: "2026-12-08T16:35:29.000Z",
          content: LAUNCH.prompt,
          sourceMetadata: {
            tool: {
              conversationId: ROOT,
              toolCall: {
                id: "call_alive",
                name: "invoke_subagent",
                argumentsJson: JSON.stringify({ Role: LAUNCH.role, Prompt: LAUNCH.prompt }),
              },
            },
          },
        });
        const transcriptFile = path.join(
          profile,
          "antigravity-acp",
          "brain",
          CHILD,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        yield* fs.makeDirectory(path.dirname(transcriptFile), { recursive: true });
        yield* fs.writeFileString(
          transcriptFile,
          `${JSON.stringify({
            step_index: 1,
            type: "PLANNER_RESPONSE",
            status: "DONE",
            content: "Audit complete.",
          })}\n`,
        );

        // 65 historical killed subagent records exceed the legacy 64-record ceiling.
        yield* Effect.forEach(
          Array.from({ length: 65 }, (_, index) => index),
          (index) => {
            const killedId = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
            return writeJson([ROOT, ".system_generated", "subagents", `${killedId}.json`], {
              conversationId: killedId,
              subagentDescriptor: { typeName: "research", role: `Old ${index}` },
              state: "SUBAGENT_STATE_KILLED",
            });
          },
          { concurrency: 16 },
        );

        // 260 historical read root inbox messages exceed the legacy 256-message ceiling.
        const readReceipts: Record<string, boolean> = {};
        yield* Effect.forEach(
          Array.from({ length: 260 }, (_, index) => index),
          (index) => {
            const id = `msg-${index}`;
            readReceipts[id] = true;
            return writeJson([ROOT, ".system_generated", "messages", `${id}.json`], {
              id,
              sender: `${ROOT}/task-${index}`,
              priority: "MESSAGE_PRIORITY_LOW",
              timestamp: "2026-12-08T16:00:00.000Z",
            });
          },
          { concurrency: 16 },
        );
        yield* writeJson([ROOT, ".system_generated", "messages", "read.json"], readReceipts);

        expect(
          yield* readAntigravityChildrenAtWork({
            profileDirectory: profile,
            rootSessionId: ROOT,
            toolCallIds: ["call_alive"],
          }),
        ).toEqual({ atWork: ["call_alive"], parked: [], ended: [] });
        expect(
          yield* readAntigravityDetachedChildrenAtWork({
            profileDirectory: profile,
            rootSessionId: ROOT,
          }),
        ).toEqual([
          {
            nativeTaskId: "call_alive",
            childSessionId: CHILD,
            title: LAUNCH.role,
            prompt: LAUNCH.prompt,
            parked: false,
          },
        ]);
        const transcript = yield* readAntigravitySubagentTranscript({
          profileDirectory: profile,
          rootSessionId: ROOT,
          nativeTaskId: "call_alive",
          launch: { title: LAUNCH.role, prompt: LAUNCH.prompt },
          siblings: [],
        });
        expect(transcript.entries.map((entry) => entry.kind)).toEqual(["assistant_message"]);

        // An unread high-priority wake past 260 read messages still holds the turn open.
        yield* writeJson([ROOT, ".system_generated", "messages", "wake-high.json"], {
          id: "wake-high",
          sender: `${ROOT}/task-wake`,
          priority: "MESSAGE_PRIORITY_HIGH",
          timestamp: "2026-12-08T16:36:00.000Z",
        });
        expect(
          yield* readAntigravityPendingReply({ profileDirectory: profile, sessionId: ROOT }),
        ).toBe(true);

        // Once the child reports and the wake is marked read, neither remains active.
        yield* writeJson([ROOT, ".system_generated", "messages", "child-report.json"], {
          id: "child-report",
          sender: CHILD,
          priority: "MESSAGE_PRIORITY_HIGH",
          timestamp: "2026-12-08T16:39:44.000Z",
          content: "Final report",
        });
        readReceipts["wake-high"] = true;
        readReceipts["child-report"] = true;
        yield* writeJson([ROOT, ".system_generated", "messages", "read.json"], readReceipts);

        expect(
          yield* readAntigravityChildrenAtWork({
            profileDirectory: profile,
            rootSessionId: ROOT,
            toolCallIds: ["call_alive"],
          }),
        ).toEqual({ atWork: [], parked: [], ended: [] });
        expect(
          yield* readAntigravityDetachedChildrenAtWork({
            profileDirectory: profile,
            rootSessionId: ROOT,
          }),
        ).toEqual([]);
        expect(
          yield* readAntigravityPendingReply({ profileDirectory: profile, sessionId: ROOT }),
        ).toBe(false);
      }),
  );

  it.effect(
    "detects unread high-priority inbox wakes and trailing waking SYSTEM_MESSAGE steps",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-pending-reply-" });
        const write = (segments: ReadonlyArray<string>, body: string) => {
          const file = path.join(
            profile,
            "antigravity-acp",
            "brain",
            ROOT,
            ".system_generated",
            ...segments,
          );
          return fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(file, body)));
        };
        const pending = () =>
          readAntigravityPendingReply({ profileDirectory: profile, sessionId: ROOT });

        // Empty profile or invalid session id fails closed.
        expect(yield* pending()).toBe(false);
        expect(
          yield* readAntigravityPendingReply({ profileDirectory: profile, sessionId: "../escape" }),
        ).toBe(false);

        // Low-priority unread notices (e.g. cancelled task / server restart) do not wake the agent.
        yield* write(
          ["messages", "low-1.json"],
          JSON.stringify({ id: "low-1", priority: "MESSAGE_PRIORITY_LOW", sender: "system" }),
        );
        expect(yield* pending()).toBe(false);

        // An unread high-priority message indicates a queued wake.
        yield* write(
          ["messages", "high-1.json"],
          JSON.stringify({
            id: "high-1",
            priority: "MESSAGE_PRIORITY_HIGH",
            sender: `${ROOT}/task-1`,
          }),
        );
        expect(yield* pending()).toBe(true);

        // Once marked read in read.json and followed by a completed PLANNER_RESPONSE, nothing is pending.
        yield* write(["messages", "read.json"], JSON.stringify({ "high-1": true }));
        yield* write(
          ["logs", "transcript.jsonl"],
          `${JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", content: "Done." })}\n`,
        );
        expect(yield* pending()).toBe(false);

        // A trailing waking SYSTEM_MESSAGE (even past a >64 KiB prefix) means the reply is in flight.
        const filler = JSON.stringify({
          step_index: 0,
          type: "GENERIC",
          status: "DONE",
          content: "x".repeat(8_000),
        });
        yield* write(
          ["logs", "transcript.jsonl"],
          `${Array.from({ length: 12 }, () => filler).join("\n")}\n${JSON.stringify({
            step_index: 2,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: "priority=MESSAGE_PRIORITY_HIGH task-2 finished",
          })}\n`,
        );
        expect(yield* pending()).toBe(true);

        // A low-priority-only trailing SYSTEM_MESSAGE does not hold the turn open.
        yield* write(
          ["logs", "transcript.jsonl"],
          `${JSON.stringify({
            step_index: 3,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: "priority=MESSAGE_PRIORITY_LOW server restart notice",
          })}\n`,
        );
        expect(yield* pending()).toBe(false);

        // Corrupt read.json fails closed rather than treating messages as unread.
        yield* write(["messages", "read.json"], "{not json");
        expect(yield* pending()).toBe(false);

        // Symlinked transcript fails closed.
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-pending-outside-" });
        const external = path.join(outside, "transcript.jsonl");
        yield* fs.writeFileString(
          external,
          `${JSON.stringify({ step_index: 4, type: "SYSTEM_MESSAGE", status: "DONE", content: "priority=MESSAGE_PRIORITY_HIGH" })}\n`,
        );
        const transcriptPath = path.join(
          profile,
          "antigravity-acp",
          "brain",
          ROOT,
          ".system_generated",
          "logs",
          "transcript.jsonl",
        );
        yield* fs.remove(transcriptPath);
        yield* fs.symlink(external, transcriptPath);
        expect(yield* pending()).toBe(false);
      }),
  );

  it("maps Antigravity child transcript steps into standard thinking, tool, user, assistant, and error entries", () => {
    const transcript = [
      // Step 0 launch envelope is skipped (already projected as the child thread prompt).
      {
        step_index: 0,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-11-26T01:33:44Z",
        content:
          "The following is a <SYSTEM_MESSAGE>...\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-26T01:33:44Z sender=root priority=MESSAGE_PRIORITY_HIGH content=Read README.md and fix the typo\n</SYSTEM_MESSAGE>",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-26T01:33:45Z",
        thinking: "Inspect README.md first and check lines.",
        tool_calls: [
          { name: "read_file", args: { Path: '"/project/README.md"' } },
          {
            name: "edit_file",
            args: {
              Path: '"/project/README.md"',
              Target: '"teh"',
              Replacement: '"the"',
            },
          },
          {
            name: "run_command",
            args: {
              CommandLine: '"npm test"',
              Cwd: '"/project"',
              toolSummary: '"Run tests"',
            },
          },
          {
            name: "grep_search",
            args: { Query: '"marker"', SearchPath: '"/project/src"' },
          },
          {
            name: "search_web",
            args: { query: '"antigravity acp"' },
          },
          {
            name: "read_url_content",
            args: { Url: '"https://example.com/docs"' },
          },
        ],
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-11-26T01:33:46Z",
        content:
          "Created At: 2026-11-26T02:33:46+01:00\nCompleted At: 2026-11-26T02:33:47+01:00\n1: teh readme",
      },
      {
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-11-26T01:33:47Z",
        content: "Edited README.md",
      },
      {
        step_index: 4,
        source: "MODEL",
        type: "GENERIC",
        status: "ERROR",
        created_at: "2026-11-26T01:33:48Z",
        error: "Command exited with code 1",
        content:
          "Created At: 2026-11-26T02:33:48+01:00\nEncountered error in step execution: Command exited with code 1",
      },
      {
        step_index: 5,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-11-26T01:33:49Z",
        content: "src/index.ts:10:marker",
      },
      {
        step_index: 6,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-11-26T01:33:50Z",
        content: "See https://example.com/acp",
      },
      // Step 7 intentionally omitted for read_url_content to verify live in_progress vs finalized interrupted.
      // Internal harness reminders are skipped; inter-agent [Message] updates become user_message.
      {
        step_index: 8,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        content:
          "The following is a <SYSTEM_MESSAGE>...\n\n<SYSTEM_MESSAGE>\nReminder: work efficiently.\n</SYSTEM_MESSAGE>",
      },
      {
        step_index: 9,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-11-26T01:33:52Z",
        content:
          "The following is a <SYSTEM_MESSAGE>...\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-26T01:33:52Z sender=root priority=MESSAGE_PRIORITY_HIGH content=Also check CHANGELOG.md\n</SYSTEM_MESSAGE>",
      },
      { step_index: 10, source: "SYSTEM", type: "CHECKPOINT", status: "DONE" },
      {
        step_index: 11,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-26T01:33:55Z",
        content: "Fixed the typo in README.md and checked CHANGELOG.md.",
      },
      {
        step_index: 12,
        source: "SYSTEM",
        type: "ERROR_MESSAGE",
        status: "ERROR",
        error: "Transient warning",
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");

    const live = transcriptToSubagentEntries(transcript, {
      prompt: "Read README.md and fix the typo",
      finalize: false,
    });
    expect(live.map((entry) => entry.kind)).toEqual([
      "reasoning",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "tool",
      "user_message",
      "assistant_message",
      "error",
    ]);

    const reasoning = live[0];
    expect(reasoning?.kind === "reasoning" && reasoning.text).toBe(
      "Inspect README.md first and check lines.",
    );
    const readTool = live[1];
    expect(readTool?.kind === "tool" && readTool.toolCall).toMatchObject({
      kind: "read",
      status: "completed",
      data: {
        locations: [{ path: "/project/README.md" }],
        rawOutput: "1: teh readme",
      },
    });
    const editTool = live[2];
    expect(editTool?.kind === "tool" && editTool.toolCall).toMatchObject({
      kind: "edit",
      status: "completed",
      data: {
        locations: [{ path: "/project/README.md" }],
        content: [{ type: "diff", path: "/project/README.md", oldText: "teh", newText: "the" }],
      },
    });
    const execTool = live[3];
    expect(execTool?.kind === "tool" && execTool.toolCall).toMatchObject({
      kind: "execute",
      status: "failed",
      command: "npm test",
      title: "Run tests",
      data: { rawOutput: "Command exited with code 1" },
    });
    const grepTool = live[4];
    expect(grepTool?.kind === "tool" && grepTool.toolCall).toMatchObject({
      kind: "search",
      status: "completed",
      data: {
        rawInput: { query: "marker", pattern: "marker", path: "/project/src" },
        locations: [{ path: "/project/src" }],
      },
    });
    const webSearchTool = live[5];
    expect(webSearchTool?.kind === "tool" && webSearchTool.toolCall).toMatchObject({
      kind: "search",
      title: "Web search",
      status: "completed",
    });
    const pendingFetchLive = live[6];
    expect(pendingFetchLive?.kind === "tool" && pendingFetchLive.toolCall.status).toBe(
      "inProgress",
    );
    const followUpUser = live[7];
    expect(followUpUser?.kind === "user_message" && followUpUser.text).toBe(
      "Also check CHANGELOG.md",
    );
    const assistant = live[8];
    expect(assistant?.kind === "assistant_message" && assistant.text).toBe(
      "Fixed the typo in README.md and checked CHANGELOG.md.",
    );

    const finalized = transcriptToSubagentEntries(transcript, {
      prompt: "Read README.md and fix the typo",
      finalize: true,
    });
    const pendingFetchFinal = finalized[6];
    expect(pendingFetchFinal?.kind === "tool" && pendingFetchFinal.projectedStatus).toBe(
      "interrupted",
    );

    const checkpointMidToolTranscript = [
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        tool_calls: [{ name: "read_file", args: { Path: JSON.stringify("/project/a.ts") } }],
      },
      { step_index: 2, source: "SYSTEM", type: "CHECKPOINT", status: "DONE" },
      {
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        content: "export const a = 1;",
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");
    const checkpointEntries = transcriptToSubagentEntries(checkpointMidToolTranscript, {
      prompt: "Read a.ts",
    });
    expect(checkpointEntries).toHaveLength(1);
    expect(checkpointEntries[0]?.kind === "tool" && checkpointEntries[0].toolCall).toMatchObject({
      kind: "read",
      status: "completed",
      data: { rawOutput: "export const a = 1;" },
    });
  });

  it("does not project a swarm worker's opening board wake and assignment as follow-up user messages", () => {
    const brief = "Assigned slice: files 1-10. Fix the lint errors.";
    const transcript = [
      {
        step_index: 0,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-15T03:14:10Z",
        content:
          "The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-15T03:14:10Z sender=system priority=MESSAGE_PRIORITY_HIGH content=[swarm] new board message #1\n</SYSTEM_MESSAGE>",
      },
      {
        step_index: 1,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        created_at: "2026-12-15T03:14:10Z",
        content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-15T03:14:10Z sender=${ROOT} priority=MESSAGE_PRIORITY_HIGH content=You have just started. Your assignment (recorded on the board as #1 for @worker-1):\n\n${brief}\n</SYSTEM_MESSAGE>`,
      },
      {
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-15T03:14:11Z",
        content: "Done.",
      },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");

    const entries = transcriptToSubagentEntries(transcript, { prompt: brief, finalize: true });
    expect(entries.filter((entry) => entry.kind === "user_message")).toEqual([]);
  });

  it("skips a swarm worker's assignment that orders the task before the brief", () => {
    const brief = "Do not read or modify any files.";
    const task = "Reply ONE.";
    const envelope = (sender: string, body: string) =>
      `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-15T04:02:35Z sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${body}\n</SYSTEM_MESSAGE>`;
    const transcript = [
      {
        step_index: 0,
        type: "SYSTEM_MESSAGE",
        content: envelope("system", "[swarm] new board message #1"),
      },
      {
        step_index: 1,
        type: "SYSTEM_MESSAGE",
        content: envelope(
          ROOT,
          `You have just started. Your assignment (recorded on the board as #1 for @worker-1):\n\nAssigned slice: ${task}\n\n${brief}`,
        ),
      },
      { step_index: 2, type: "PLANNER_RESPONSE", status: "DONE", content: "ONE" },
    ]
      .map((line) => JSON.stringify(line))
      .join("\n");

    const [launch] =
      antigravitySubagentLaunches({ action: "add", brief, tasks: [task, "Reply TWO."] }) ?? [];
    const entries = transcriptToSubagentEntries(transcript, {
      prompt: launch?.prompt ?? "",
      finalize: true,
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["assistant_message"]);
  });

  it.effect(
    "reads detached agy 1.5 and direct childSessionId transcripts via readAntigravitySubagentTranscript",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-transcript-" });
        const write = (segments: ReadonlyArray<string>, body: string) => {
          const file = path.join(profile, "antigravity-acp", "brain", ...segments);
          return fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(file, body)));
        };

        yield* write(
          [ROOT, ".system_generated", "subagents", `${CHILD}.json`],
          JSON.stringify({ conversationId: CHILD, subagentDescriptor: { role: "Researcher" } }),
        );
        yield* write(
          [CHILD, ".system_generated", "messages", "launch.json"],
          JSON.stringify({
            sender: ROOT,
            content: "Check package.json",
            sourceMetadata: {
              tool: {
                toolCall: {
                  id: "call_sub_1",
                  name: "invoke_subagent",
                  argumentsJson: JSON.stringify({
                    Role: "Researcher",
                    Prompt: "Check package.json",
                  }),
                },
              },
            },
          }),
        );
        yield* write(
          [CHILD, ".system_generated", "logs", "transcript.jsonl"],
          [
            {
              step_index: 0,
              type: "SYSTEM_MESSAGE",
              status: "DONE",
              content: "Check package.json",
            },
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              status: "DONE",
              thinking: "Reading package.json now.",
              tool_calls: [{ name: "read_file", args: { Path: '"/project/package.json"' } }],
            },
            { step_index: 2, type: "GENERIC", status: "DONE", content: '{"name":"demo"}' },
            {
              step_index: 3,
              type: "PLANNER_RESPONSE",
              status: "DONE",
              content: "Package name is demo.",
            },
          ]
            .map((line) => JSON.stringify(line))
            .join("\n") + "\n",
        );

        const { entries: detached } = yield* readAntigravitySubagentTranscript({
          profileDirectory: profile,
          rootSessionId: ROOT,
          nativeTaskId: "call_sub_1",
          launch: { title: "Researcher", prompt: "Check package.json" },
          siblings: [],
          finalize: false,
        });
        expect(detached.map((entry) => entry.kind)).toEqual([
          "reasoning",
          "tool",
          "assistant_message",
        ]);
        // A lone child's ids and key already name it, so a sibling appearing later renames nothing.
        expect(detached.every((entry) => entry.childKey === CHILD)).toBe(true);
        expect(detached.every((entry) => entry.itemId.startsWith(`${CHILD}:`))).toBe(true);

        // Direct childSessionId fallback works even when no subagents/ inbox record exists (e.g. swarm worker).
        const { entries: direct } = yield* readAntigravitySubagentTranscript({
          profileDirectory: profile,
          rootSessionId: ROOT,
          nativeTaskId: "call_swarm_unknown",
          childSessionId: CHILD,
          launch: { title: "@worker", prompt: "Check package.json" },
          siblings: [],
          finalize: true,
        });
        expect(direct.map((entry) => entry.kind)).toEqual([
          "reasoning",
          "tool",
          "assistant_message",
        ]);

        // A failed result is an error only when the transcript's head was not cut off before it.
        const tail = [
          { step_index: 2, type: "GENERIC", status: "ERROR", error: "Command exited with code 1" },
          { step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", content: "Tests fail." },
        ];
        const cutOffPlanner = {
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          thinking: "x".repeat(300_000),
          tool_calls: [{ name: "run_command", args: { CommandLine: '"npm test"' } }],
        };
        for (const [steps, kinds] of [
          [tail, ["error", "assistant_message"]],
          [[cutOffPlanner, ...tail], ["assistant_message"]],
        ] as const) {
          yield* write(
            [CHILD, ".system_generated", "logs", "transcript.jsonl"],
            steps.map((line) => JSON.stringify(line)).join("\n") + "\n",
          );
          const { entries } = yield* readAntigravitySubagentTranscript({
            profileDirectory: profile,
            rootSessionId: ROOT,
            nativeTaskId: "call_sub_1",
            launch: { title: "Researcher", prompt: "Check package.json" },
            siblings: [],
          });
          expect(entries.map((entry) => entry.kind)).toEqual(kinds);
        }
      }),
  );

  it.effect(
    "counts a detached child a stop notice ended as no longer at work, whatever its last step",
    () =>
      Effect.gen(function* () {
        for (const stopped of STOPPED_CASES) {
          const profile = yield* detachedChildProfile({
            lastStep: stopped.lastStep,
            childMessages: stopped.childMessages ?? [],
            unread: stopped.unread ?? [],
            parentMessages: [stopNotice(stopped.reason)],
          });
          expect(yield* childAtWork(profile), stopped.name).toEqual(STOPPED);
        }
      }),
  );

  it.effect("does not wait on a canceled swarm worker still marked working after restart", () =>
    Effect.gen(function* () {
      const canceled = {
        swarm: true,
        lastStep: {
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "CANCELED",
          created_at: BEFORE_STOP,
        },
      };
      const unconfirmed = yield* detachedChildProfile(canceled);
      expect(yield* childAtWork(unconfirmed)).toEqual(AT_WORK);

      const stopped = { ...canceled, parentMessages: [stopNotice("server restart")] };
      const stale = yield* detachedChildProfile(stopped);
      expect(yield* childAtWork(stale)).toEqual(STOPPED);

      const woken = yield* detachedChildProfile({
        ...stopped,
        childMessages: [{ ...taskWake, timestamp: "2026-12-06T23:15:02Z" }],
      });
      expect(yield* childAtWork(woken)).toEqual(AT_WORK);
    }),
  );

  it.effect("keeps a detached child the parent revived after the stop notice at work", () =>
    Effect.gen(function* () {
      const revived = yield* detachedChildProfile({
        lastStep: {
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: BEFORE_STOP,
        },
        childMessages: [
          {
            id: "revive",
            sender: ROOT,
            recipient: CHILD,
            priority: "MESSAGE_PRIORITY_HIGH",
            timestamp: "2026-12-06T23:15:02.004Z",
            content: "Pick the task up again.",
          },
        ],
        parentMessages: [stopNotice("user force cancellation")],
      });
      expect(yield* childAtWork(revived)).toEqual(AT_WORK);
    }),
  );

  it.effect(
    "keeps a coordinator that sent an interim status at work while its own subagent still runs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const grandchild = "6bed82cd-b742-4d7b-9bfd-128918c4aa93";
        // Shapes as agy 1.5.30 writes them (e.g. /teamwork): the coordinator posts a progress
        // update to the root, then waits on a Worker it launched, which is still running a command.
        const profile = yield* detachedChildProfile({
          lastStep: {
            step_index: 1,
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            status: "DONE",
            created_at: "2026-12-06T23:14:00Z",
            content: "Waiting for the Worker subagent to report.",
          },
          parentMessages: [
            {
              id: "status",
              recipient: ROOT,
              sender: CHILD,
              priority: "MESSAGE_PRIORITY_HIGH",
              timestamp: "2026-12-06T23:13:59.665Z",
              content: "STATUS: coordinator started, worker running",
              sourceMetadata: {
                tool: {
                  conversationId: CHILD,
                  toolCall: { id: "call_status", name: "send_message" },
                },
              },
            },
          ],
        });
        const write = (segments: ReadonlyArray<string>, body: string) => {
          const file = path.join(profile, "antigravity-acp", "brain", ...segments);
          return fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(file, body)));
        };
        yield* write(
          [CHILD, ".system_generated", "subagents", `${grandchild}.json`],
          JSON.stringify({
            conversationId: grandchild,
            subagentDescriptor: { typeName: "self", role: "Worker" },
            state: "SUBAGENT_STATE_ALIVE",
          }),
        );
        yield* write(
          [grandchild, ".system_generated", "messages", "launch.json"],
          JSON.stringify({
            id: "launch",
            sender: CHILD,
            recipient: grandchild,
            timestamp: "2026-12-06T23:13:58Z",
            content: "Run `sleep 150` and report back.",
            sourceMetadata: {
              tool: {
                conversationId: CHILD,
                toolCall: { id: "call_worker", name: "invoke_subagent" },
              },
            },
          }),
        );
        yield* write(
          [grandchild, ".system_generated", "logs", "transcript.jsonl"],
          [
            {
              step_index: 1,
              source: "MODEL",
              type: "PLANNER_RESPONSE",
              status: "DONE",
              created_at: "2026-12-06T23:13:58Z",
              tool_calls: [{ name: "run_command", args: { CommandLine: '"sleep 150"' } }],
            },
            {
              step_index: 2,
              source: "MODEL",
              type: "GENERIC",
              status: "RUNNING",
              created_at: "2026-12-06T23:13:58Z",
              content: `Tool is running as a background task with task id: ${grandchild}/task-2`,
            },
          ]
            .map((step) => `${JSON.stringify(step)}\n`)
            .join(""),
        );
        expect(yield* childAtWork(profile)).toEqual(AT_WORK);
        // Once the Worker reports to the coordinator, the coordinator's earlier status is final.
        yield* write(
          [CHILD, ".system_generated", "messages", "worker-report.json"],
          JSON.stringify({
            id: "worker-report",
            sender: grandchild,
            recipient: CHILD,
            timestamp: "2026-12-06T23:16:30Z",
            content: "Done.",
          }),
        );
        expect(yield* childAtWork(profile)).toEqual([[], []]);
      }),
  );

  it.effect(
    "keeps a coordinator at work while a grandchild the root woke directly after its idle notice still runs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const grandchild = "7c1e93de-c853-4e8c-8c0f-239a29e5bb04";
        // /teamwork interview: the Interviewer asks the root directly and goes idle (agy reports
        // that to the coordinator), then the root answers the Interviewer with send_message.
        const profile = yield* detachedChildProfile({
          lastStep: {
            step_index: 1,
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            status: "DONE",
            created_at: "2026-12-06T23:14:00Z",
            content: "Waiting for the Interviewer.",
          },
          parentMessages: [
            {
              id: "status",
              recipient: ROOT,
              sender: CHILD,
              priority: "MESSAGE_PRIORITY_HIGH",
              timestamp: "2026-12-06T23:13:59.665Z",
              content: "STATUS: interview started",
              sourceMetadata: {
                tool: {
                  conversationId: CHILD,
                  toolCall: { id: "call_status", name: "send_message" },
                },
              },
            },
          ],
        });
        const write = (segments: ReadonlyArray<string>, body: string) => {
          const file = path.join(profile, "antigravity-acp", "brain", ...segments);
          return fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(file, body)));
        };
        const idleNotice = (id: string, timestamp: string) =>
          write(
            [CHILD, ".system_generated", "messages", `${id}.json`],
            JSON.stringify({
              id,
              sender: "system",
              recipient: CHILD,
              timestamp,
              content: "Subagent Interviewer has gone idle.",
              sourceMetadata: { conversationId: grandchild, rootConversationId: ROOT },
            }),
          );
        yield* write(
          [CHILD, ".system_generated", "subagents", `${grandchild}.json`],
          JSON.stringify({
            conversationId: grandchild,
            subagentDescriptor: { typeName: "self", role: "Interviewer" },
            state: "SUBAGENT_STATE_ALIVE",
          }),
        );
        yield* write(
          [grandchild, ".system_generated", "messages", "launch.json"],
          JSON.stringify({
            id: "launch",
            sender: CHILD,
            recipient: grandchild,
            timestamp: "2026-12-06T23:13:58Z",
            content: "Interview the user through the root agent.",
            sourceMetadata: {
              tool: {
                conversationId: CHILD,
                toolCall: { id: "call_interviewer", name: "invoke_subagent" },
              },
            },
          }),
        );
        yield* idleNotice("interviewer-idle", "2026-12-06T23:15:00Z");
        yield* write(
          [grandchild, ".system_generated", "messages", "answers.json"],
          JSON.stringify({
            id: "answers",
            sender: ROOT,
            recipient: grandchild,
            priority: "MESSAGE_PRIORITY_HIGH",
            timestamp: "2026-12-06T23:16:00Z",
            content: "Answers: 1) yes 2) no",
            sourceMetadata: {
              tool: {
                conversationId: ROOT,
                toolCall: { id: "call_answers", name: "send_message" },
              },
              rootConversationId: ROOT,
            },
          }),
        );
        expect(yield* childAtWork(profile)).toEqual(AT_WORK);
        // The Interviewer's next idle notice settles the tree again.
        yield* idleNotice("interviewer-idle-2", "2026-12-06T23:17:00Z");
        expect(yield* childAtWork(profile)).toEqual(STOPPED);
      }),
  );

  it.effect(
    "reports active swarm worker transcript progress and open tools, ignoring parked, killed, and coordinator members",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-swarm-activity-" });
        const workerOne = "11111111-1111-4000-8000-111111111111";
        const workerTwo = "22222222-2222-4000-8000-222222222222";
        const brainFile = (segments: ReadonlyArray<string>) =>
          path.join(profile, "antigravity-acp", "brain", ...segments);
        const writeFile = (segments: ReadonlyArray<string>, body: string) => {
          const file = brainFile(segments);
          return fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(file, body)));
        };
        const writeMembers = (members: Record<string, unknown>) =>
          writeFile(
            [ROOT, ".system_generated", "swarm", "members.json"],
            JSON.stringify({ title: "Swarm", members }),
          );
        const writeTranscript = (convId: string, steps: ReadonlyArray<Record<string, unknown>>) =>
          writeFile(
            [convId, ".system_generated", "logs", "transcript.jsonl"],
            `${steps.map((step) => JSON.stringify(step)).join("\n")}\n`,
          );
        const agentStartedAt = Date.parse("2026-12-06T05:00:00Z");
        const plannedAt = "2026-12-06T05:10:00Z";
        const activity = (rootSessionId = ROOT) =>
          readAntigravityPromptBackgroundActivity({
            profileDirectory: profile,
            rootSessionId,
            agentStartedAt,
          });

        // Missing roster or invalid session id fails closed.
        expect(yield* activity()).toBeUndefined();
        expect(yield* activity("../escape")).toBeUndefined();

        // Coordinator, self conversation_id, parked, killed, and stopped members do not count as working.
        yield* writeMembers({
          coordinator: { conversation_id: ROOT, role: "coordinator", wake_mode: "working" },
          selfImpostor: { conversation_id: ROOT, role: "worker", wake_mode: "working" },
          parkedMentions: {
            conversation_id: workerOne,
            role: "worker",
            desired_state: "RUNNING",
            phase: "RUNNING",
            wake_mode: "mentions",
          },
          parkedAnything: {
            conversation_id: workerTwo,
            role: "worker",
            desired_state: "RUNNING",
            phase: "RUNNING",
            wake_mode: "anything",
          },
          killedFlag: {
            conversation_id: "33333333-3333-4000-8000-333333333333",
            role: "worker",
            killed: true,
            wake_mode: "working",
          },
          killedPhase: {
            conversation_id: "44444444-4444-4000-8000-444444444444",
            role: "worker",
            desired_state: "KILLED",
            phase: "KILLED",
            wake_mode: "working",
          },
          stopped: {
            conversation_id: "55555555-5555-4000-8000-555555555555",
            role: "worker",
            desired_state: "STOPPED",
            phase: "STOPPED",
            wake_mode: "working",
          },
        });
        expect(yield* activity()).toBeUndefined();

        // A working worker without a transcript yet reports a deterministic baseline token.
        yield* writeMembers({
          coordinator: { conversation_id: ROOT, role: "coordinator", wake_mode: "mentions" },
          worker: {
            conversation_id: workerOne,
            role: "worker",
            desired_state: "RUNNING",
            phase: "RUNNING",
            wake_mode: "working",
          },
        });
        const initial = yield* activity();
        expect(initial).toEqual({
          holdsDeadline: false,
          progressTokens: [`${workerOne}:0:-1`],
        });

        // A worker marked SUBAGENT_STATE_KILLED in subagents/ is excluded even if members.json lags.
        yield* writeFile(
          [ROOT, ".system_generated", "subagents", `${workerOne}.json`],
          JSON.stringify({ conversationId: workerOne, state: "SUBAGENT_STATE_KILLED" }),
        );
        expect(yield* activity()).toBeUndefined();

        // Mark worker alive again and verify transcript growth updates progressToken.
        yield* writeFile(
          [ROOT, ".system_generated", "subagents", `${workerOne}.json`],
          JSON.stringify({ conversationId: workerOne, state: "SUBAGENT_STATE_ALIVE" }),
        );
        yield* writeTranscript(workerOne, [
          { step_index: 0, type: "PLANNER_RESPONSE", status: "DONE", content: "Investigating" },
        ]);
        const afterStep0 = yield* activity();
        expect(afterStep0?.holdsDeadline).toBe(false);
        expect(afterStep0?.progressTokens).not.toEqual(initial?.progressTokens);

        // Single open tool call sets holdsDeadline: true.
        yield* writeTranscript(workerOne, [
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            tool_calls: [{ name: "run_command", args: { CommandLine: '"vp test"' } }],
          },
        ]);
        const withOpenTool = yield* activity();
        expect(withOpenTool?.holdsDeadline).toBe(true);
        expect(withOpenTool?.progressTokens).not.toEqual(afterStep0?.progressTokens);

        // Parallel [read_file, run_command] with one GENERIC DONE still has run_command open.
        yield* writeTranscript(workerOne, [
          {
            step_index: 2,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            tool_calls: [
              { name: "read_file", args: { Path: '"/project/a.ts"' } },
              { name: "run_command", args: { CommandLine: '"vp test"' } },
            ],
          },
          { step_index: 3, type: "GENERIC", status: "DONE", content: "file contents" },
        ]);
        expect((yield* activity())?.holdsDeadline).toBe(true);

        // A RUNNING tool result step also holds the deadline.
        yield* writeTranscript(workerOne, [
          {
            step_index: 2,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            tool_calls: [{ name: "run_command", args: { CommandLine: '"vp test"' } }],
          },
          { step_index: 3, type: "GENERIC", status: "RUNNING", content: "running..." },
        ]);
        expect((yield* activity())?.holdsDeadline).toBe(true);

        // Completed tool calls and swarm_wait do not hold the deadline indefinitely.
        yield* writeTranscript(workerOne, [
          {
            step_index: 2,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            tool_calls: [
              { name: "post_message", args: { text: '"@coordinator done"' } },
              { name: "swarm_wait", args: { since: 5 } },
            ],
          },
          { step_index: 3, type: "GENERIC", status: "DONE", content: "posted #6" },
        ]);
        expect((yield* activity())?.holdsDeadline).toBe(false);

        // A running swarm_wait result pairs with the swarm_wait call and does not hold.
        yield* writeTranscript(workerOne, [
          {
            step_index: 4,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            tool_calls: [{ name: "swarm_wait", args: { since: 6 } }],
          },
          { step_index: 5, type: "GENERIC", status: "RUNNING" },
        ]);
        expect((yield* activity())?.holdsDeadline).toBe(false);

        // A running result whose planner is beyond the read tail is not known to be an open tool.
        yield* writeTranscript(workerOne, [
          {
            step_index: 4,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            content: "x".repeat(300 * 1024),
            tool_calls: [{ name: "swarm_wait", args: { since: 6 } }],
          },
          { step_index: 5, type: "GENERIC", status: "RUNNING" },
        ]);
        expect((yield* activity())?.holdsDeadline).toBe(false);

        // A finished swarm_wait does not stand in for the run_command still open beside it.
        yield* writeTranscript(workerOne, [
          {
            step_index: 6,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            tool_calls: [
              { name: "swarm_wait", args: { since: 6 } },
              { name: "run_command", args: { CommandLine: '"vp test"' } },
            ],
          },
          { step_index: 7, type: "GENERIC", status: "DONE", content: "board quiet" },
        ]);
        expect((yield* activity())?.holdsDeadline).toBe(true);

        // regression: #45844 a worker parked on a backgrounded render, as agy 1.5.20 records it.
        const taskId = `${workerOne}/task-9`;
        const render = (createdAt: string) => [
          {
            step_index: 8,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            tool_calls: [
              { name: "run_command", args: { CommandLine: '"blender -b scene.blend"' } },
            ],
          },
          {
            step_index: 9,
            type: "RUN_COMMAND",
            status: "RUNNING",
            created_at: createdAt,
            content: `Created At: ${createdAt}\nTool is running as a background task with task id: ${taskId}\nTask Description: blender -b scene.blend`,
          },
          {
            step_index: 10,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            content: `Rendering as ${taskId}.`,
            tool_calls: [{ name: "swarm_wait", args: { since: 7 } }],
          },
        ];
        const parked = (wakeMode: string) =>
          writeMembers({
            coordinator: { conversation_id: ROOT, role: "coordinator", wake_mode: "mentions" },
            worker: {
              conversation_id: workerOne,
              role: "worker",
              desired_state: "RUNNING",
              phase: "RUNNING",
              wake_mode: wakeMode,
            },
          });
        yield* parked("mentions");
        yield* writeTranscript(workerOne, render("2026-12-06T05:13:40Z"));
        expect(yield* activity()).toEqual({ holdsDeadline: true, progressTokens: [] });

        // A finish notice from the task itself, or a manage_task cancel result, ends the task.
        const notice = (sender: string, body: string) => ({
          step_index: 11,
          type: "SYSTEM_MESSAGE",
          status: "DONE",
          content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n\n[Message] timestamp=2026-12-06T06:00:00Z sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${body}`,
        });
        const finished = `Task id "${taskId}" finished with result:\n\nThe command exited with code 0.`;
        const afterCall = (name: string, content: string) => [
          {
            step_index: 11,
            type: "PLANNER_RESPONSE",
            created_at: plannedAt,
            status: "DONE",
            tool_calls: [{ name, args: {} }],
          },
          { step_index: 12, type: "GENERIC", status: "DONE", content },
        ];
        const cancelled = `Created At: 2026-12-06T06:00:00Z\nCompleted At: 2026-12-06T06:00:00Z\nTask "${taskId}" cancelled.`;
        yield* writeTranscript(workerOne, [
          ...render("2026-12-06T05:13:40Z"),
          notice(taskId, finished),
        ]);
        expect(yield* activity()).toBeUndefined();
        yield* writeTranscript(workerOne, [
          ...render("2026-12-06T05:13:40Z"),
          ...afterCall("manage_task", cancelled),
        ]);
        expect(yield* activity()).toBeUndefined();

        // The same text quoted by another task's notice or by other tool output ends nothing.
        for (const quoted of [
          [
            notice(
              `${workerTwo}/task-1`,
              `Task id "${workerTwo}/task-1" finished with result:\n[Message] sender=${taskId} content=${finished}`,
            ),
          ],
          afterCall("view_file", `Task "${taskId}" cancelled.`),
          [
            {
              step_index: 11,
              type: "VIEW_FILE",
              status: "DONE",
              content: notice(taskId, finished).content,
            },
          ],
        ]) {
          yield* writeTranscript(workerOne, [...render("2026-12-06T05:13:40Z"), ...quoted]);
          expect((yield* activity())?.holdsDeadline).toBe(true);
        }

        // A parked worker's run_command still running holds, even without a background task id.
        yield* writeTranscript(workerOne, [
          ...render("2026-12-06T05:13:40Z").slice(0, 1),
          { step_index: 9, type: "GENERIC", status: "RUNNING", content: "rendering..." },
        ]);
        expect((yield* activity())?.holdsDeadline).toBe(true);

        // A task or call from before the current agent process died with that process.
        yield* writeTranscript(workerOne, render("2026-12-06T04:59:00Z"));
        expect(yield* activity()).toBeUndefined();
        yield* parked("working");
        yield* writeTranscript(workerOne, [
          { ...render("2026-12-06T04:59:00Z")[0], created_at: "2026-12-06T04:59:00Z" },
          { step_index: 9, type: "RUN_COMMAND", status: "RUNNING", content: "rendering..." },
        ]);
        expect((yield* activity())?.holdsDeadline).toBe(false);
      }),
  );

  it.effect(
    "readAntigravityLiveBackgroundTasks tracks non-daemon root tasks and clears on finish, cancel, stop notice, or restart",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-live-bg-" });
        const writeFile = (segments: ReadonlyArray<string>, body: string) => {
          const target = path.join(profile, "antigravity-acp", "brain", ...segments);
          return fs
            .makeDirectory(path.dirname(target), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(target, body)));
        };
        const writeTranscript = (steps: ReadonlyArray<Record<string, unknown>>) =>
          writeFile(
            [ROOT, ".system_generated", "logs", "transcript.jsonl"],
            `${steps.map((step) => JSON.stringify(step)).join("\n")}\n`,
          );
        const writeInboxMessage = (name: string, payload: Record<string, unknown>) =>
          writeFile(
            [ROOT, ".system_generated", "messages", `${name}.json`],
            JSON.stringify(payload),
          );

        const agentStartedAt = Date.parse("2026-12-15T14:40:00Z");
        const gradleTaskId = `${ROOT}/task-747`;
        const daemonTaskId = `${ROOT}/task-748`;
        const timerTaskId = `${ROOT}/task-749`;
        const oldTaskId = `${ROOT}/task-700`;
        const readLive = () =>
          readAntigravityLiveBackgroundTasks({
            profileDirectory: profile,
            sessionId: ROOT,
            agentStartedAt,
          });

        const baseSteps: Array<Record<string, unknown>> = [
          // Task from an earlier agy process before agentStartedAt must be ignored.
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-15T14:30:00Z",
            status: "DONE",
            tool_calls: [{ name: "run_command", args: { CommandLine: "old-build" } }],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-15T14:30:05Z",
            content: `Created At: 2026-12-15T22:30:05+08:00\nTool is running as a background task with task id: ${oldTaskId}\nTask Description: old-build`,
          },
          // Current process launches a gradle command, a daemon dev server, a schedule timer, and a subagent.
          {
            step_index: 3,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-15T14:42:09Z",
            status: "DONE",
            tool_calls: [
              {
                name: "run_command",
                args: { CommandLine: "~/.local/bin/android-gradle :app:testDebugUnitTest" },
              },
              {
                name: "run_command",
                args: { CommandLine: "vp run dev", IsDaemon: true },
              },
              {
                name: "schedule",
                args: { DurationSeconds: 60 },
              },
              {
                name: "invoke_subagent",
                args: { Role: "Reviewer", Prompt: "Review patch" },
              },
            ],
          },
          {
            step_index: 4,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-15T14:42:10Z",
            content: `Created At: 2026-12-15T22:42:10+08:00\nTool is running as a background task with task id: ${gradleTaskId}\nTask Description: ~/.local/bin/android-gradle :app:testDebugUnitTest`,
          },
          {
            step_index: 5,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-15T14:42:10Z",
            content: `Created At: 2026-12-15T22:42:10+08:00\nTool is running as a background task with task id: ${daemonTaskId}\nTask Description: vp run dev`,
          },
          {
            step_index: 6,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-15T14:42:11Z",
            content: `Created At: 2026-12-15T22:42:11+08:00\nTool is running as a background task with task id: ${timerTaskId}\nTask Description: Timer: 60s`,
          },
          {
            step_index: 7,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-15T14:42:11Z",
            content: `Created At: 2026-12-15T22:42:11+08:00\nTool is running as a background task with task id: ${ROOT}/task-750`,
          },
        ];

        yield* writeTranscript(baseSteps);
        expect(yield* readLive()).toEqual([
          {
            taskId: gradleTaskId,
            kind: "command",
            description: "~/.local/bin/android-gradle :app:testDebugUnitTest",
            awaited: true,
            startedAtMillis: Date.parse("2026-12-15T14:42:10Z"),
          },
          {
            taskId: timerTaskId,
            kind: "background_task",
            description: "Timer: 60s",
            awaited: true,
            startedAtMillis: Date.parse("2026-12-15T14:42:11Z"),
          },
        ]);

        // Quoted cancel/finish text from an unrelated tool does not clear live tasks.
        yield* writeTranscript([
          ...baseSteps,
          {
            step_index: 8,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-15T14:42:20Z",
            status: "DONE",
            tool_calls: [{ name: "view_file", args: {} }],
          },
          {
            step_index: 9,
            type: "GENERIC",
            status: "DONE",
            content: `Task "${gradleTaskId}" cancelled.\nTask "${timerTaskId}" killed.`,
          },
        ]);
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([
          gradleTaskId,
          timerTaskId,
        ]);

        // manage_task kill clears the timer; inbox finish notice clears gradle before transcript catches up.
        yield* writeTranscript([
          ...baseSteps,
          {
            step_index: 8,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-15T14:42:20Z",
            status: "DONE",
            tool_calls: [{ name: "manage_task", args: { Action: "kill", TaskId: timerTaskId } }],
          },
          {
            step_index: 9,
            type: "GENERIC",
            status: "DONE",
            content: `Created At: 2026-12-15T22:42:20+08:00\nCompleted At: 2026-12-15T22:42:20+08:00\nTask "${timerTaskId}" killed.`,
          },
        ]);
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([gradleTaskId]);

        yield* writeInboxMessage("msg-gradle-done", {
          id: "msg-gradle-done",
          sender: gradleTaskId,
          priority: "MESSAGE_PRIORITY_HIGH",
          timestamp: "2026-12-15T14:43:23Z",
          content: `Task id "${gradleTaskId}" finished with result:\nDuration: 1m12s\nCommand exited with code 1.`,
        });
        expect(yield* readLive()).toEqual([]);

        // Stop-all system notice in inbox clears tasks started at or before the stop notice.
        yield* fs.remove(
          path.join(
            profile,
            "antigravity-acp",
            "brain",
            ROOT,
            ".system_generated",
            "messages",
            "msg-gradle-done.json",
          ),
        );
        yield* writeTranscript(baseSteps);
        expect((yield* readLive())?.length).toBe(2);
        yield* writeInboxMessage("msg-stop-all", {
          id: "msg-stop-all",
          sender: "system",
          priority: "MESSAGE_PRIORITY_LOW",
          timestamp: "2026-12-15T14:42:30Z",
          content:
            "[Notice] All your subagents and background tasks have been stopped due to user force cancellation.",
        });
        expect(yield* readLive()).toEqual([]);
      }),
  );

  it.effect(
    "readAntigravityLiveBackgroundTasks guards against same-second drops, stale notices, large logs, missing planner calls, and transient inbox corruption",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-live-bg-edge-" });
        const writeFile = (segments: ReadonlyArray<string>, body: string) => {
          const target = path.join(profile, "antigravity-acp", "brain", ...segments);
          return fs
            .makeDirectory(path.dirname(target), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(target, body)));
        };
        const writeTranscript = (steps: ReadonlyArray<Record<string, unknown>>) =>
          writeFile(
            [ROOT, ".system_generated", "logs", "transcript.jsonl"],
            `${steps.map((step) => JSON.stringify(step)).join("\n")}\n`,
          );
        const writeInboxRaw = (name: string, body: string) =>
          writeFile([ROOT, ".system_generated", "messages", `${name}.json`], body);
        const removeInbox = (name: string) =>
          fs.remove(
            path.join(
              profile,
              "antigravity-acp",
              "brain",
              ROOT,
              ".system_generated",
              "messages",
              `${name}.json`,
            ),
          );

        const taskId = `${ROOT}/task-801`;
        const olderTaskId = `${ROOT}/task-800`;
        const orphanTaskId = `${ROOT}/task-802`;
        // Runtime starts mid-second; transcript created_at has whole-second precision.
        const agentStartedAt = Date.parse("2026-12-15T14:42:10.650Z");
        const readLive = (startedAt = agentStartedAt) =>
          readAntigravityLiveBackgroundTasks({
            profileDirectory: profile,
            sessionId: ROOT,
            agentStartedAt: startedAt,
          });

        // 1. Same-second start is preserved; orphaned RUNNING step without PLANNER_RESPONSE is ignored.
        const sameSecondSteps: Array<Record<string, unknown>> = [
          {
            step_index: 1,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-15T14:42:10Z",
            content: `Created At: 2026-12-15T22:42:10+08:00\nTool is running as a background task with task id: ${orphanTaskId}\nTask Description: dev-server`,
          },
          {
            step_index: 2,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-15T14:42:10Z",
            status: "DONE",
            tool_calls: [{ name: "run_command", args: { CommandLine: "android-gradle build" } }],
          },
          {
            step_index: 3,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-15T14:42:10Z",
            content: `Created At: 2026-12-15T22:42:10+08:00\nTool is running as a background task with task id: ${taskId}\nTask Description: android-gradle build`,
          },
        ];
        yield* writeTranscript(sameSecondSteps);
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([taskId]);

        // 2. Historical finish message predating the task and non-stop system notices do not clear it.
        yield* writeInboxRaw(
          "msg-old-finish",
          JSON.stringify({
            id: "msg-old-finish",
            sender: taskId,
            priority: "MESSAGE_PRIORITY_HIGH",
            timestamp: "2026-12-15T14:41:59Z",
            content: `Task id "${taskId}" finished with result:\nOld run.`,
          }),
        );
        yield* writeInboxRaw(
          "msg-unrelated-notice",
          JSON.stringify({
            id: "msg-unrelated-notice",
            sender: "system",
            priority: "MESSAGE_PRIORITY_LOW",
            timestamp: "2026-12-15T14:42:20Z",
            content:
              "[Notice] Audit log: previous tasks stopped due to user force cancellation were archived.",
          }),
        );
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([taskId]);

        // 3. Same-second inbox stop notice clears strictly older tasks without dropping a same-second relaunch.
        yield* writeTranscript([
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-15T14:42:09Z",
            status: "DONE",
            tool_calls: [{ name: "run_command", args: { CommandLine: "old-task" } }],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-15T14:42:09Z",
            content: `Created At: 2026-12-15T22:42:09+08:00\nTool is running as a background task with task id: ${olderTaskId}\nTask Description: old-task`,
          },
          ...sameSecondSteps.slice(1),
        ]);
        yield* writeInboxRaw(
          "msg-stop-same-sec",
          JSON.stringify({
            id: "msg-stop-same-sec",
            sender: "system",
            priority: "MESSAGE_PRIORITY_LOW",
            timestamp: "2026-12-15T14:42:10.100Z",
            content:
              "[Notice] All your subagents and background tasks have been stopped due to user force cancellation.",
          }),
        );
        expect((yield* readLive(Date.parse("2026-12-15T14:42:08Z")))?.map((t) => t.taskId)).toEqual(
          [taskId],
        );
        yield* removeInbox("msg-stop-same-sec");

        // 4. Transcript exceeding 8 MiB after task launch still retains the live task via streaming.
        const chunkLine = JSON.stringify({
          step_index: 4,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-15T14:42:15Z",
          status: "DONE",
          content: "x".repeat(256 * 1024),
        });
        const paddingLines = Array.from({ length: 36 }, () => chunkLine).join("\n");
        yield* writeFile(
          [ROOT, ".system_generated", "logs", "transcript.jsonl"],
          `${sameSecondSteps
            .slice(1)
            .map((step) => JSON.stringify(step))
            .join("\n")}\n${paddingLines}\n`,
        );
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([taskId]);

        // 5. Partial/corrupt JSON line in transcript.jsonl returns `undefined` instead of `[]`.
        yield* writeFile(
          [ROOT, ".system_generated", "logs", "transcript.jsonl"],
          `${sameSecondSteps
            .slice(1)
            .map((step) => JSON.stringify(step))
            .join("\n")}\n{"step_index":9,"type":"PLANNER_RESPONSE","content":"half-written`,
        );
        expect(yield* readLive()).toBeUndefined();

        // 6. Transient partial/corrupt JSON in inbox returns `undefined` instead of empty `[]`.
        yield* writeTranscript(sameSecondSteps.slice(1));
        yield* writeInboxRaw("msg-partial", '{"id":"msg-partial","content":');
        expect(yield* readLive()).toBeUndefined();
      }),
  );

  it.effect(
    "readAntigravityLiveBackgroundTasks clears one-shot timers on wake or TimerCondition, keeps periodic cron alive, and reconciles empty manage_task list",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-live-timer-" });
        const writeFile = (segments: ReadonlyArray<string>, body: string) => {
          const target = path.join(profile, "antigravity-acp", "brain", ...segments);
          return fs
            .makeDirectory(path.dirname(target), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(target, body)));
        };
        const writeTranscript = (steps: ReadonlyArray<Record<string, unknown>>) =>
          writeFile(
            [ROOT, ".system_generated", "logs", "transcript.jsonl"],
            `${steps.map((step) => JSON.stringify(step)).join("\n")}\n`,
          );
        const writeInbox = (name: string, payload: Record<string, unknown>) =>
          writeFile(
            [ROOT, ".system_generated", "messages", `${name}.json`],
            JSON.stringify(payload),
          );
        const removeInbox = (name: string) =>
          fs.remove(
            path.join(
              profile,
              "antigravity-acp",
              "brain",
              ROOT,
              ".system_generated",
              "messages",
              `${name}.json`,
            ),
          );

        const agentStartedAt = Date.parse("2026-12-17T06:00:00Z");
        const readLive = () =>
          readAntigravityLiveBackgroundTasks({
            profileDirectory: profile,
            sessionId: ROOT,
            agentStartedAt,
          });

        const timerTaskId = `${ROOT}/task-682`;
        const cronTaskId = `${ROOT}/task-683`;
        const limitedCronTaskId = `${ROOT}/task-684`;
        const otherTaskId = `${ROOT}/task-685`;

        const timerAndCronSteps: Array<Record<string, unknown>> = [
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-17T06:11:18Z",
            status: "DONE",
            tool_calls: [
              {
                name: "schedule",
                args: { DurationSeconds: "420", Prompt: '"Check Android build status"' },
              },
              {
                name: "schedule",
                args: { CronExpression: '"*/5 * * * *"', Prompt: '"Poll deployment health"' },
              },
              {
                name: "schedule",
                args: {
                  cron_expression: '"*/2 * * * *"',
                  max_iterations: "2",
                  Prompt: '"Check twice"',
                },
              },
            ],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-17T06:11:35Z",
            content: `Created At: 2026-12-17T14:11:35+08:00\nTool is running as a background task with task id: ${timerTaskId}\nTask Description: Timer: 7m, Prompt: Check Android build status`,
          },
          {
            step_index: 3,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-17T06:11:36Z",
            content: `Created At: 2026-12-17T14:11:36+08:00\nTool is running as a background task with task id: ${cronTaskId}\nTask Description: Cron: */5 * * * *, Prompt: Poll deployment health`,
          },
          {
            step_index: 4,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-17T06:11:37Z",
            content: `Created At: 2026-12-17T14:11:37+08:00\nTool is running as a background task with task id: ${limitedCronTaskId}\nTask Description: Cron: */2 * * * *, Prompt: Check twice`,
          },
        ];

        // 1. Quoted [Message] inside another sender's SYSTEM_MESSAGE must not clear the timer.
        yield* writeTranscript([
          ...timerAndCronSteps,
          {
            step_index: 5,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `The following is a <SYSTEM_MESSAGE>\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:12:00Z sender=${otherTaskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${otherTaskId}" finished with result:\n[Message] timestamp=2026-12-17T06:12:00Z sender=${timerTaskId} priority=MESSAGE_PRIORITY_HIGH content=Check Android build status`,
          },
        ]);
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([
          timerTaskId,
          cronTaskId,
          limitedCronTaskId,
        ]);

        // 2. One-shot timer wake SYSTEM_MESSAGE clears the timer immediately, while periodic cron
        //    stays live across triggers and MaxIterations cron clears on its final iteration.
        yield* writeTranscript([
          ...timerAndCronSteps,
          {
            step_index: 5,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:18:38Z sender=${timerTaskId} priority=MESSAGE_PRIORITY_HIGH content=Check Android build status`,
          },
          {
            step_index: 6,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:15:00Z sender=${cronTaskId} priority=MESSAGE_PRIORITY_HIGH content=Poll deployment health`,
          },
          {
            step_index: 7,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:13:37Z sender=${limitedCronTaskId} priority=MESSAGE_PRIORITY_HIGH content=Check twice`,
          },
        ]);
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([
          cronTaskId,
          limitedCronTaskId,
        ]);

        // Second trigger reaches MaxIterations=2 for limitedCronTaskId; unbounded cron stays live.
        yield* writeTranscript([
          ...timerAndCronSteps,
          {
            step_index: 5,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:18:38Z sender=${timerTaskId} priority=MESSAGE_PRIORITY_HIGH content=Check Android build status`,
          },
          {
            step_index: 6,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:15:00Z sender=${cronTaskId} priority=MESSAGE_PRIORITY_HIGH content=Poll deployment health`,
          },
          {
            step_index: 7,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:13:37Z sender=${limitedCronTaskId} priority=MESSAGE_PRIORITY_HIGH content=Check twice`,
          },
          {
            step_index: 8,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:15:37Z sender=${limitedCronTaskId} priority=MESSAGE_PRIORITY_HIGH content=Check twice`,
          },
        ]);
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([cronTaskId]);

        // 3. Inbox wake message clears a one-shot timer before transcript catches up, without
        //    clearing a periodic cron on its wake message.
        yield* writeTranscript(timerAndCronSteps.slice(0, 3));
        yield* writeInbox("msg-timer-wake", {
          id: "msg-timer-wake",
          sender: timerTaskId,
          priority: "MESSAGE_PRIORITY_HIGH",
          timestamp: "2026-12-17T06:18:38.603Z",
          content: "Check Android build status",
        });
        yield* writeInbox("msg-cron-tick", {
          id: "msg-cron-tick",
          sender: cronTaskId,
          priority: "MESSAGE_PRIORITY_HIGH",
          timestamp: "2026-12-17T06:15:00.000Z",
          content: "Poll deployment health",
        });
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([cronTaskId]);
        yield* removeInbox("msg-timer-wake");
        yield* removeInbox("msg-cron-tick");

        // 4. Unrelated tool text does not clear live tasks, whereas manage_task(list) returning
        //    "No background tasks are currently running." clears residual zombie tasks.
        yield* writeTranscript([
          ...timerAndCronSteps.slice(0, 3),
          {
            step_index: 5,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-17T06:20:00Z",
            status: "DONE",
            tool_calls: [{ name: "view_file", args: {} }],
          },
          {
            step_index: 6,
            type: "GENERIC",
            status: "DONE",
            content: "No background tasks are currently running.",
          },
        ]);
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([timerTaskId, cronTaskId]);

        yield* writeTranscript([
          ...timerAndCronSteps.slice(0, 3),
          {
            step_index: 5,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-17T06:27:11Z",
            status: "DONE",
            tool_calls: [{ name: "manage_task", args: { Action: '"list"' } }],
          },
          {
            step_index: 6,
            type: "GENERIC",
            status: "DONE",
            content:
              "Created At: 2026-12-17T14:27:11+08:00\nCompleted At: 2026-12-17T14:27:17+08:00\nNo background tasks are currently running.",
          },
        ]);
        expect(yield* readLive()).toEqual([]);

        // 5. TimerCondition: sender-specific and "any" cancel timers early on matching messages.
        const cmdTaskId = `${ROOT}/task-30`;
        const condSenderTimerId = `${ROOT}/task-32`;
        const condAnyTimerId = `${ROOT}/task-33`;
        const timerConditionSteps: Array<Record<string, unknown>> = [
          {
            step_index: 1,
            type: "PLANNER_RESPONSE",
            created_at: "2026-12-17T06:29:39Z",
            status: "DONE",
            tool_calls: [
              { name: "run_command", args: { CommandLine: '"node smoke.mjs"' } },
              {
                name: "schedule",
                args: {
                  DurationSeconds: "25",
                  Prompt: '"check smoke test"',
                  TimerCondition: JSON.stringify(cmdTaskId),
                },
              },
              {
                name: "schedule",
                args: {
                  duration_seconds: "30",
                  Prompt: '"check any message"',
                  timer_condition: '"any"',
                },
              },
            ],
          },
          {
            step_index: 2,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-17T06:29:39Z",
            content: `Created At: 2026-12-17T14:29:39+08:00\nTool is running as a background task with task id: ${cmdTaskId}\nTask Description: node smoke.mjs`,
          },
          {
            step_index: 3,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-17T06:29:52Z",
            content: `Created At: 2026-12-17T14:29:52+08:00\nTool is running as a background task with task id: ${condSenderTimerId}\nTask Description: Timer: 25s, Prompt: check smoke test`,
          },
          {
            step_index: 4,
            type: "GENERIC",
            status: "RUNNING",
            created_at: "2026-12-17T06:29:52Z",
            content: `Created At: 2026-12-17T14:29:52+08:00\nTool is running as a background task with task id: ${condAnyTimerId}\nTask Description: Timer: 30s, Prompt: check any message`,
          },
        ];

        // A low-priority system notice or a same-second pre-existing inbox message does not cancel them.
        yield* writeTranscript([
          ...timerConditionSteps,
          {
            step_index: 5,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:29:53Z sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] Audit log only.`,
          },
        ]);
        yield* writeInbox("msg-same-second", {
          id: "msg-same-second",
          sender: cmdTaskId,
          priority: "MESSAGE_PRIORITY_HIGH",
          timestamp: "2026-12-17T06:29:52.100Z",
          content: "Early progress",
        });
        expect((yield* readLive())?.map((task) => task.taskId)).toEqual([
          cmdTaskId,
          condSenderTimerId,
          condAnyTimerId,
        ]);
        yield* removeInbox("msg-same-second");

        // When cmdTaskId finishes via SYSTEM_MESSAGE, cmdTaskId and both conditional timers clear.
        yield* writeTranscript([
          ...timerConditionSteps,
          {
            step_index: 5,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:29:56Z sender=${cmdTaskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${cmdTaskId}" finished with result:\nCommand exited with code 0.`,
          },
        ]);
        expect(yield* readLive()).toEqual([]);

        // Inbox message in a strictly later second also clears conditional timers before transcript catches up.
        yield* writeTranscript(timerConditionSteps);
        yield* writeInbox("msg-cmd-done", {
          id: "msg-cmd-done",
          sender: cmdTaskId,
          priority: "MESSAGE_PRIORITY_HIGH",
          timestamp: "2026-12-17T06:29:56.217Z",
          content: `Task id "${cmdTaskId}" finished with result:\nCommand exited with code 0.`,
        });
        expect(yield* readLive()).toEqual([]);
      }),
  );

  it.effect(
    "readAntigravityPromptBackgroundActivity clears worker one-shot timers without planner calls while keeping cron tasks alive",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-worker-timer-" });
        const workerOne = "11111111-1111-1111-1111-111111111111";
        const agentStartedAt = Date.parse("2026-12-17T06:00:00Z");
        const writeFile = (segments: ReadonlyArray<string>, body: string) => {
          const target = path.join(profile, "antigravity-acp", "brain", ...segments);
          return fs
            .makeDirectory(path.dirname(target), { recursive: true })
            .pipe(Effect.andThen(fs.writeFileString(target, body)));
        };
        const writeTranscript = (steps: ReadonlyArray<Record<string, unknown>>) =>
          writeFile(
            [workerOne, ".system_generated", "logs", "transcript.jsonl"],
            `${steps.map((step) => JSON.stringify(step)).join("\n")}\n`,
          );
        yield* writeFile(
          [ROOT, ".system_generated", "swarm", "members.json"],
          JSON.stringify({
            members: {
              coordinator: { conversation_id: ROOT, role: "coordinator", wake_mode: "mentions" },
              worker: {
                conversation_id: workerOne,
                role: "worker",
                desired_state: "RUNNING",
                phase: "RUNNING",
                wake_mode: "mentions",
              },
            },
          }),
        );

        const activity = () =>
          readAntigravityPromptBackgroundActivity({
            profileDirectory: profile,
            rootSessionId: ROOT,
            agentStartedAt,
          });

        const timerId = `${workerOne}/task-10`;
        const cronId = `${workerOne}/task-11`;

        // Even without a preceding PLANNER_RESPONSE, "Task Description: Timer: ..." clears on wake.
        const timerOnlyStep = {
          step_index: 1,
          type: "GENERIC",
          status: "RUNNING",
          created_at: "2026-12-17T06:05:00Z",
          content: `Tool is running as a background task with task id: ${timerId}\nTask Description: Timer: 30s, Prompt: ping`,
        };
        yield* writeTranscript([timerOnlyStep]);
        expect(yield* activity()).toEqual({ holdsDeadline: true, progressTokens: [] });

        yield* writeTranscript([
          timerOnlyStep,
          {
            step_index: 2,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:05:30Z sender=${timerId} priority=MESSAGE_PRIORITY_HIGH content=ping`,
          },
        ]);
        expect(yield* activity()).toBeUndefined();

        // Without a preceding PLANNER_RESPONSE, "Task Description: Cron: ..." stays live after firing.
        const cronOnlyStep = {
          step_index: 1,
          type: "GENERIC",
          status: "RUNNING",
          created_at: "2026-12-17T06:05:00Z",
          content: `Tool is running as a background task with task id: ${cronId}\nTask Description: Cron: */5 * * * *, Prompt: poll`,
        };
        yield* writeTranscript([
          cronOnlyStep,
          {
            step_index: 2,
            type: "SYSTEM_MESSAGE",
            status: "DONE",
            content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-17T06:10:00Z sender=${cronId} priority=MESSAGE_PRIORITY_HIGH content=poll`,
          },
        ]);
        expect(yield* activity()).toEqual({ holdsDeadline: true, progressTokens: [] });
      }),
  );
});
