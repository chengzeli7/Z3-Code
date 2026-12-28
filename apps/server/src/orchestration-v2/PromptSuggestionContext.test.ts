import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { assert, describe, it } from "@effect/vitest";

import * as ProcessRunner from "../processRunner.ts";
import {
  buildPromptSuggestionConversation,
  buildPromptSuggestionTurnSummary,
  buildPromptSuggestionWorkspaceState,
  collectPromptSuggestionGitState,
  collectPromptSuggestionUserStyleSamples,
  condensePromptSuggestionMessages,
  extractPromptSuggestionThreadGoal,
  parseGitStatusPorcelainV2,
  PROMPT_SUGGESTION_GIT_STATUS_TIMEOUT_MS,
  PROMPT_SUGGESTION_RECENT_MESSAGE_LIMIT,
} from "./PromptSuggestionContext.ts";

const THREAD_ID = ThreadId.make("thread-prompt-ctx-unit");
const BASE_TIME = DateTime.makeUnsafe("2026-12-15T10:00:00.000Z");

function makeMessage(input: {
  readonly id: string;
  readonly runId: RunId | null;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly offsetSeconds?: number;
  readonly streaming?: boolean;
  readonly workflowScript?: boolean;
  readonly delegatedCompletion?: OrchestrationV2ConversationMessage["delegatedCompletion"];
}): OrchestrationV2ConversationMessage & { readonly role: "user" | "assistant" } {
  const createdAt = DateTime.add(BASE_TIME, { seconds: input.offsetSeconds ?? 0 });
  return {
    id: MessageId.make(input.id),
    threadId: THREAD_ID,
    runId: input.runId,
    nodeId: null,
    createdBy: input.role === "user" ? "user" : "agent",
    creationSource: input.role === "user" ? "web" : "provider",
    role: input.role,
    text: input.text,
    attachments: [],
    streaming: input.streaming ?? false,
    ...(input.workflowScript ? { workflowScript: true } : {}),
    ...(input.delegatedCompletion !== undefined
      ? { delegatedCompletion: input.delegatedCompletion }
      : {}),
    createdAt,
    updatedAt: createdAt,
  };
}

function makeFileChangeItem(runId: RunId, id: string, fileName: string): OrchestrationV2TurnItem {
  return {
    type: "file_change",
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: `Edit ${fileName}`,
    startedAt: BASE_TIME,
    completedAt: BASE_TIME,
    updatedAt: BASE_TIME,
    fileName,
    diffStr: "SECRET_DIFF_SHOULD_NOT_LEAK",
  };
}

function makeCommandItem(
  runId: RunId,
  id: string,
  options?: {
    readonly status?: "completed" | "failed";
    readonly exitCode?: number;
    readonly outputIndicatesFailure?: boolean;
  },
): OrchestrationV2TurnItem {
  return {
    type: "command_execution",
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 2,
    status: options?.status ?? "completed",
    title: "Run tests",
    startedAt: BASE_TIME,
    completedAt: BASE_TIME,
    updatedAt: BASE_TIME,
    input: "vp test run",
    output: "SECRET_STDOUT_SHOULD_NOT_LEAK",
    ...(options?.exitCode !== undefined ? { exitCode: options.exitCode } : {}),
    ...(options?.outputIndicatesFailure !== undefined
      ? { outputIndicatesFailure: options.outputIndicatesFailure }
      : {}),
  };
}

function makeSubagentItem(runId: RunId, id: string): OrchestrationV2TurnItem {
  return {
    type: "subagent",
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 3,
    status: "completed",
    title: "Research helper",
    startedAt: BASE_TIME,
    completedAt: BASE_TIME,
    updatedAt: BASE_TIME,
    subagentId: NodeId.make("subagent-node-1"),
    origin: "app_owned",
    driver: ProviderDriverKind.make("antigravity"),
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    childThreadId: null,
    prompt: "Check module usage",
    result: "done",
  };
}

describe("PromptSuggestionContext", () => {
  it("excludes automated turns from conversation, style and goal", () => {
    const runId = RunId.make("internal");
    const reply = makeMessage({ id: "a", runId, role: "assistant", text: "Received" });
    const human = makeMessage({
      id: "h",
      runId: RunId.make("human"),
      role: "user",
      text: "检查 T387 的进度",
    });
    for (const text of ["[台账提醒]\n用 ze-todo 更新台账", "[系统自动触发：定时检查]"]) {
      const reminder = makeMessage({ id: "u", runId, role: "user", text });
      const messages = [human, reminder, reply];
      assert.deepEqual(condensePromptSuggestionMessages(messages), [human]);
      assert.deepEqual(collectPromptSuggestionUserStyleSamples(messages), [human.text]);
      assert.equal(
        extractPromptSuggestionThreadGoal({
          earliestUserMessages: [reminder, human],
          recentMessages: [],
          historyExceedsWindow: true,
        }),
        human.text,
      );
    }
    assert.deepEqual(condensePromptSuggestionMessages([human, reply]), [human]);
  });

  it("does not fall back to progress when the final reply only acknowledges ledger work", () => {
    const runId = RunId.make("ledger");
    const user = makeMessage({ id: "u", runId, role: "user", text: "处理一下" });
    const progress = makeMessage({ id: "p", runId, role: "assistant", text: "Checking" });
    const receipt = {
      ...progress,
      id: MessageId.make("a"),
      text: "已同步通知 P0 修复线程，T387 已绑定执行中。",
    };
    assert.deepEqual(condensePromptSuggestionMessages([user, progress, receipt]), [user]);
    assert.deepEqual(condensePromptSuggestionMessages([user, { ...receipt, text: "NO_REPLY" }]), [
      user,
    ]);
    const question = { ...receipt, text: "T387 已绑定执行中。需要同步给谁？" };
    assert.deepEqual(condensePromptSuggestionMessages([user, question]), [user, question]);
  });

  it("applies 6-turn tiered char budgets for latest, recent (2-3), and older (4-6) turns", () => {
    const messages: Array<OrchestrationV2ConversationMessage> = [];
    const runIds = [1, 2, 3, 4, 5, 6].map((n) => RunId.make(`run-tier-${n}`));
    for (let index = 0; index < runIds.length; index += 1) {
      const turn = index + 1;
      const runId = runIds[index]!;
      messages.push(
        makeMessage({
          id: `u-${turn}`,
          runId,
          role: "user",
          text: `U${turn}_START_${"u".repeat(1_500)}_U${turn}_END`,
          offsetSeconds: turn * 10,
        }),
        makeMessage({
          id: `a-${turn}`,
          runId,
          role: "assistant",
          text: `A${turn}_START_${"a".repeat(3_000)}_A${turn}_END`,
          offsetSeconds: turn * 10 + 1,
        }),
      );
    }

    const condensed = condensePromptSuggestionMessages(messages);
    const recentMessages = condensed.slice(-PROMPT_SUGGESTION_RECENT_MESSAGE_LIMIT);
    const conversation = buildPromptSuggestionConversation({
      recentMessages,
      latestRunId: runIds.at(-1)!,
    });

    assert.equal(conversation.length, 12);
    // Earlier 4-6 turns (runs 1, 2, 3): user <= 240, assistant <= 360.
    for (const turnIndex of [0, 1, 2]) {
      const userEntry = conversation[turnIndex * 2]!;
      const assistantEntry = conversation[turnIndex * 2 + 1]!;
      assert.isAtMost(userEntry.text.length, 240);
      assert.isAtMost(assistantEntry.text.length, 360);
      assert.include(assistantEntry.text, `A${turnIndex + 1}_END`);
    }
    // Recent 2-3 turns (runs 4, 5): user <= 600, assistant <= 900.
    for (const turnIndex of [3, 4]) {
      const userEntry = conversation[turnIndex * 2]!;
      const assistantEntry = conversation[turnIndex * 2 + 1]!;
      assert.isAbove(userEntry.text.length, 240);
      assert.isAtMost(userEntry.text.length, 600);
      assert.isAbove(assistantEntry.text.length, 360);
      assert.isAtMost(assistantEntry.text.length, 900);
      assert.include(assistantEntry.text, `A${turnIndex + 1}_END`);
    }
    // Latest turn (run 6): user <= 1200, assistant <= 2500.
    const latestUser = conversation[10]!;
    const latestAssistant = conversation[11]!;
    assert.isAbove(latestUser.text.length, 600);
    assert.isAtMost(latestUser.text.length, 1_200);
    assert.isAbove(latestAssistant.text.length, 900);
    assert.isAtMost(latestAssistant.text.length, 2_500);
    assert.include(latestAssistant.text, "A6_END");
  });

  it("extracts earliest valid thread goal when history exceeds 6-turn window and deduplicates", () => {
    const run1 = RunId.make("run-g-1");
    const run2 = RunId.make("run-g-2");
    const run8 = RunId.make("run-g-8");

    const workflowMsg = makeMessage({
      id: "msg-workflow",
      runId: run1,
      role: "user",
      text: "workflow script payload",
      workflowScript: true,
    });
    const delegatedMsg = makeMessage({
      id: "msg-delegated",
      runId: run1,
      role: "user",
      text: "delegated completion wake",
      delegatedCompletion: {
        parentRunId: run1,
        generation: 1,
        taskIds: [NodeId.make("task-1")],
      },
    });
    const blankMsg = makeMessage({
      id: "msg-blank",
      runId: run1,
      role: "user",
      text: "   \n\t  ",
    });
    const longGoalMsg = makeMessage({
      id: "msg-goal",
      runId: run2,
      role: "user",
      text: `主目标：重构 prompt suggestion 上下文窗口并接入实时状态感知\n${"细节".repeat(200)}`,
    });
    const recentUser = makeMessage({
      id: "msg-recent-user",
      runId: run8,
      role: "user",
      text: "顺便解释一下这个报错",
    });

    // 1. Omitted when history does not exceed the 6-turn window.
    assert.isUndefined(
      extractPromptSuggestionThreadGoal({
        earliestUserMessages: [longGoalMsg],
        recentMessages: [recentUser],
        historyExceedsWindow: false,
      }),
    );

    // 2. Skips workflowScript, delegatedCompletion, and blank messages; clips to <= 260 chars.
    const extracted = extractPromptSuggestionThreadGoal({
      earliestUserMessages: [workflowMsg, delegatedMsg, blankMsg, longGoalMsg],
      recentMessages: [recentUser],
      historyExceedsWindow: true,
    });
    assert.isDefined(extracted);
    assert.isAtMost(extracted!.length, 260);
    assert.include(extracted!, "主目标：重构 prompt suggestion");
    assert.notInclude(extracted!, "\n");
    assert.isTrue(extracted!.endsWith("..."));

    // 3. Deduplicates when earliest valid user message is already in conversation by ID.
    assert.isUndefined(
      extractPromptSuggestionThreadGoal({
        earliestUserMessages: [workflowMsg, longGoalMsg],
        recentMessages: [longGoalMsg, recentUser],
        historyExceedsWindow: true,
      }),
    );

    // 4. Deduplicates when normalized text already appears in conversation.
    const shortGoal = makeMessage({
      id: "msg-short-goal",
      runId: run2,
      role: "user",
      text: "重构   认证模块",
    });
    const sameTextRecent = makeMessage({
      id: "msg-recent-same-text",
      runId: run8,
      role: "user",
      text: "重构 认证模块",
    });
    assert.isUndefined(
      extractPromptSuggestionThreadGoal({
        earliestUserMessages: [shortGoal],
        recentMessages: [sameTextRecent],
        historyExceedsWindow: true,
      }),
    );
  });

  it("summarizes turnItems across latest and prior recent completed runs within 420 chars", () => {
    const run7 = RunId.make("run-sum-7");
    const run8 = RunId.make("run-sum-8");
    const run9 = RunId.make("run-sum-9");
    const thread = {
      title: "Prompt suggestion context upgrade",
      pullRequests: [],
      linkedPullRequest: null,
      branchPullRequest: null,
    };

    // Case 1: Latest run is a pure Q&A (no tool items), prior 2 runs edited files and ran tests/subagent.
    const summaryAfterSideChat = buildPromptSuggestionTurnSummary({
      thread,
      latestRunId: run9,
      turnItems: [
        makeFileChangeItem(run7, "item-f1", "a.ts"),
        makeFileChangeItem(run8, "item-f2", "b.ts"),
        makeCommandItem(run8, "item-c1", { status: "completed", exitCode: 0 }),
        makeSubagentItem(run8, "item-s1"),
      ],
    });
    assert.isDefined(summaryAfterSideChat);
    assert.notInclude(summaryAfterSideChat!, "Latest run:");
    assert.include(
      summaryAfterSideChat!,
      "Prior recent: edited 2 files, ran 1 cmd (ok), 1 subagent",
    );
    assert.notInclude(summaryAfterSideChat!, "SECRET_DIFF_SHOULD_NOT_LEAK");
    assert.notInclude(summaryAfterSideChat!, "SECRET_STDOUT_SHOULD_NOT_LEAK");
    assert.isAtMost(summaryAfterSideChat!.length, 420);

    // Case 2: Both latest run and prior runs have tool activity.
    const summaryBoth = buildPromptSuggestionTurnSummary({
      thread,
      latestRunId: run9,
      turnItems: [
        makeFileChangeItem(run7, "item-f1", "a.ts"),
        makeCommandItem(run9, "item-c2", { status: "failed", exitCode: 1 }),
      ],
    });
    assert.isDefined(summaryBoth);
    assert.include(summaryBoth!, "Latest run: ran 1 cmd (1 failed)");
    assert.include(summaryBoth!, "Prior recent: edited 1 file");
    assert.isAtMost(summaryBoth!.length, 420);
  });

  it("parses git status --porcelain=v2 --branch, sanitizes sensitive paths, and caps at 5 sample paths", () => {
    const porcelain = [
      "# branch.oid 0123456789abcdef0123456789abcdef01234567",
      "# branch.head lichengze/feat-prompt-suggestion-context",
      "# branch.upstream origin/lichengze/feat-prompt-suggestion-context",
      "# branch.ab +3 -1",
      "1 M. N... 100644 100644 100644 h1 h2 apps/server/src/orchestration-v2/ProviderSessionManager.ts",
      "1 MM N... 100644 100644 100644 h1 h2 packages/provider-core/src/server/textGeneration.ts",
      "2 R. N... 100644 100644 100644 h1 h2 R100 apps/server/src/new name.ts\tapps/server/src/old name.ts",
      "u UU N... 100644 100644 100644 100644 h1 h2 h3 docs/conflict.md",
      "? .env.local",
      "? secrets.json",
      "? id_rsa",
      "? src/file-4.ts",
      "? src/file-5.ts",
      "? src/file-6.ts",
      "? /etc/passwd",
      "? ../outside.txt",
    ].join("\n");

    const parsed = parseGitStatusPorcelainV2(porcelain);
    assert.isNotNull(parsed);
    assert.equal(parsed!.branch, "lichengze/feat-prompt-suggestion-context");
    assert.isFalse(parsed!.detached);
    assert.equal(parsed!.ahead, 3);
    assert.equal(parsed!.behind, 1);
    assert.equal(parsed!.stagedCount, 3);
    assert.equal(parsed!.unstagedCount, 1);
    assert.equal(parsed!.unmergedCount, 1);
    assert.equal(parsed!.untrackedCount, 8);
    assert.equal(parsed!.samplePaths.length, 5);
    assert.isFalse(parsed!.samplePaths.some((p) => p.includes(".env")));
    assert.isFalse(parsed!.samplePaths.some((p) => p.includes("secrets.json")));
    assert.isFalse(parsed!.samplePaths.some((p) => p.includes("id_rsa")));
    assert.isFalse(parsed!.samplePaths.some((p) => p.includes("/etc/passwd")));
    assert.isFalse(
      parsed!.samplePaths.some((p) => p.includes("outside.txt") || /(?:^|\/)\.\.(?:\/|$)/.test(p)),
    );

    const state = buildPromptSuggestionWorkspaceState({
      gitState: parsed,
      latestTurnItems: [makeCommandItem(RunId.make("run-fail"), "cmd-fail", { exitCode: 2 })],
    });
    assert.isDefined(state);
    assert.isAtMost(state!.length, 320);
    assert.notInclude(state!, "\n");
    assert.include(state!, "branch lichengze/feat-prompt-suggestion-context (+3/-1)");
    assert.include(state!, "1 conflicted");
    assert.include(state!, "3 staged");
    assert.include(state!, "1 unstaged");
    assert.include(state!, "8 untracked");
    assert.include(state!, "last command failed");
    assert.notInclude(state!, ".env.local");
    assert.notInclude(state!, "secrets.json");
  });

  it("handles detached HEAD, clean repos, truncated output, and non-git failed-command fallback", () => {
    const detachedClean = parseGitStatusPorcelainV2(
      ["# branch.oid 0123456789abcdef0123456789abcdef01234567", "# branch.head (detached)"].join(
        "\n",
      ),
    );
    assert.isNotNull(detachedClean);
    assert.isTrue(detachedClean!.detached);
    assert.equal(
      buildPromptSuggestionWorkspaceState({ gitState: detachedClean, latestTurnItems: [] }),
      "Git: detached HEAD (clean)",
    );

    const truncated = parseGitStatusPorcelainV2(
      ["# branch.head main", "? ok.ts", "? partial-cut-line"].join("\n"),
      { truncated: true },
    );
    assert.isNotNull(truncated);
    assert.equal(truncated!.untrackedCount, 1);
    assert.deepEqual(truncated!.samplePaths, ["ok.ts"]);

    assert.isUndefined(
      buildPromptSuggestionWorkspaceState({ gitState: null, latestTurnItems: [] }),
    );
    assert.equal(
      buildPromptSuggestionWorkspaceState({
        gitState: null,
        latestTurnItems: [
          makeCommandItem(RunId.make("run-out-fail"), "cmd-out-fail", {
            status: "completed",
            exitCode: 0,
            outputIndicatesFailure: true,
          }),
        ],
      }),
      "last command failed",
    );
  });

  it.effect(
    "collectPromptSuggestionGitState reads real git repos and degrades silently for non-git dirs and timeouts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const runner = yield* ProcessRunner.ProcessRunner;

        // 1. Non-Git directory silently returns null.
        const nonGitDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-non-git-" });
        const nonGitState = yield* collectPromptSuggestionGitState({
          cwd: nonGitDir,
          processRunner: runner,
        });
        assert.isNull(nonGitState);

        // 2. Real Git directory returns branch and change counts without shell injection.
        const gitDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-real-git-" });
        const runGit = (args: ReadonlyArray<string>) =>
          runner.run({ command: "git", args, cwd: gitDir });
        yield* runGit(["init", "-b", "feat/live-state"]);
        yield* runGit(["config", "user.email", "test@example.com"]);
        yield* runGit(["config", "user.name", "Test User"]);
        yield* fs.writeFileString(path.join(gitDir, "tracked.ts"), "export const a = 1;\n");
        yield* runGit(["add", "tracked.ts"]);
        yield* runGit(["commit", "-m", "init"]);
        yield* fs.writeFileString(path.join(gitDir, "tracked.ts"), "export const a = 2;\n");
        yield* fs.writeFileString(path.join(gitDir, "new-file.ts"), "export const b = 3;\n");
        yield* fs.writeFileString(path.join(gitDir, ".env"), "API_KEY=super_secret_value\n");

        const realGitState = yield* collectPromptSuggestionGitState({
          cwd: gitDir,
          processRunner: runner,
        });
        assert.isNotNull(realGitState);
        assert.equal(realGitState!.branch, "feat/live-state");
        assert.equal(realGitState!.unstagedCount, 1);
        assert.equal(realGitState!.untrackedCount, 2);
        assert.include(realGitState!.samplePaths, "tracked.ts");
        assert.include(realGitState!.samplePaths, "new-file.ts");
        assert.isFalse(realGitState!.samplePaths.some((p) => p.includes(".env")));

        // 3. Timeout silently degrades to null and enforces <= 1500ms timeout + --no-optional-locks.
        const observedInputs: Array<ProcessRunner.ProcessRunInput> = [];
        const timeoutRunner = ProcessRunner.ProcessRunner.of({
          run: (input) => {
            observedInputs.push(input);
            return Effect.succeed({
              stdout: "",
              stderr: "",
              code: null,
              timedOut: true,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            });
          },
        });
        const timedOutState = yield* collectPromptSuggestionGitState({
          cwd: gitDir,
          processRunner: timeoutRunner,
          timeoutMs: 9_999,
        });
        assert.isNull(timedOutState);
        assert.equal(observedInputs.length, 1);
        assert.equal(observedInputs[0]!.command, "git");
        assert.include(observedInputs[0]!.args, "--no-optional-locks");
        assert.include(observedInputs[0]!.args, "--porcelain=v2");
        assert.include(observedInputs[0]!.args, "--branch");
        assert.isAtMost(
          Duration.toMillis(Duration.fromInputUnsafe(observedInputs[0]!.timeout!)),
          PROMPT_SUGGESTION_GIT_STATUS_TIMEOUT_MS,
        );

        // 4. Spawn error silently degrades to null.
        const failingRunner = ProcessRunner.ProcessRunner.of({
          run: () =>
            Effect.fail(
              new ProcessRunner.ProcessSpawnError({
                command: "git",
                argumentCount: 1,
                cause: new Error("ENOENT"),
              }),
            ),
        });
        const erroredState = yield* collectPromptSuggestionGitState({
          cwd: gitDir,
          processRunner: failingRunner,
        });
        assert.isNull(erroredState);

        // 5. Non-zero exit code silently degrades to null.
        const exitErrRunner = ProcessRunner.ProcessRunner.of({
          run: () =>
            Effect.succeed({
              stdout: "",
              stderr: "fatal: not a git repository",
              code: ChildProcessSpawner.ExitCode(128),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            }),
        });
        const exitErrState = yield* collectPromptSuggestionGitState({
          cwd: gitDir,
          processRunner: exitErrRunner,
        });
        assert.isNull(exitErrState);
      }).pipe(
        Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
        Effect.scoped,
      ),
  );
});
