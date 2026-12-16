import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  ExternalWriteLedger,
  buildInternalContinuationPrompt,
  classifyDynamicToolExternalWrite,
  classifyShellCommandExternalWrite,
  sanitizeTextForRecovery,
} from "./ExternalWriteLedger.ts";

const at = DateTime.makeUnsafe("2026-12-16T10:00:00.000Z");

const commandItem = (
  id: string,
  input: string,
  status: OrchestrationV2TurnItem["status"],
): OrchestrationV2TurnItem => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread-ledger"),
  runId: RunId.make("run-ledger"),
  nodeId: NodeId.make("node-ledger"),
  providerThreadId: ProviderThreadId.make("pt-ledger"),
  providerTurnId: ProviderTurnId.make("turn-ledger"),
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status,
  title: null,
  startedAt: at,
  completedAt: status === "completed" ? at : null,
  updatedAt: at,
  type: "command_execution",
  input,
});

const dynamicToolItem = (
  id: string,
  toolName: string,
  input: unknown,
  status: OrchestrationV2TurnItem["status"],
): OrchestrationV2TurnItem => ({
  id: TurnItemId.make(id),
  threadId: ThreadId.make("thread-ledger"),
  runId: RunId.make("run-ledger"),
  nodeId: NodeId.make("node-ledger"),
  providerThreadId: ProviderThreadId.make("pt-ledger"),
  providerTurnId: ProviderTurnId.make("turn-ledger"),
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 2,
  status,
  title: null,
  startedAt: at,
  completedAt: status === "completed" ? at : null,
  updatedAt: at,
  type: "dynamic_tool",
  toolName,
  input,
});

describe("ExternalWriteLedger", () => {
  it("classifies Feishu, Linear, Git push/PR, and external HTTP mutations while ignoring read-only commands", () => {
    assert.equal(
      classifyShellCommandExternalWrite("lark-cli im +messages send --receive-id oc_123 --text hi")
        ?.kind,
      "feishu_write",
    );
    assert.equal(
      classifyShellCommandExternalWrite("git push origin main")?.kind,
      "git_remote_write",
    );
    assert.isNull(classifyShellCommandExternalWrite("git push --dry-run origin main"));
    assert.isNull(classifyShellCommandExternalWrite("git status -sb"));
    assert.equal(
      classifyShellCommandExternalWrite('curl -X POST https://api.example.com/hooks -d "{}"')?.kind,
      "external_http_write",
    );
    assert.isNull(
      classifyShellCommandExternalWrite('curl -X POST http://127.0.0.1:4473/api/ping -d "{}"'),
    );

    assert.equal(
      classifyDynamicToolExternalWrite("save_issue", { title: "Bug" })?.kind,
      "linear_write",
    );
    assert.equal(
      classifyDynamicToolExternalWrite("call_mcp_tool", {
        ServerName: "linear",
        ToolName: "save_comment",
        Arguments: {},
      })?.kind,
      "linear_write",
    );
    assert.isNull(classifyDynamicToolExternalWrite("list_issues", {}));
    assert.equal(
      classifyDynamicToolExternalWrite("tool_call", {
        name: "t3_thread_send",
        arguments: { threadId: "t1" },
      })?.kind,
      "agent_outbound_write",
    );
  });

  it("tracks pending -> in_progress -> completed transitions and preserves unknown outcome on interruption", () => {
    const ledger = new ExternalWriteLedger();
    const pushId = "item-push";
    const linearId = "item-linear";

    ledger.observeTurnItem(
      commandItem(pushId, "git push origin feat", "pending"),
      "2026-12-16T10:00:00Z",
    );
    assert.equal(ledger.snapshot()[0]?.state, "pending");

    ledger.observeTurnItem(
      commandItem(pushId, "git push origin feat", "running"),
      "2026-12-16T10:00:01Z",
    );
    assert.isTrue(ledger.hasInProgressWrites());

    // Interrupted while in_progress keeps state = in_progress (outcome unknown!).
    ledger.observeTurnItem(
      commandItem(pushId, "git push origin feat", "interrupted"),
      "2026-12-16T10:00:02Z",
    );
    assert.isTrue(ledger.hasInProgressWrites());
    assert.equal(ledger.inProgressEntries().length, 1);

    ledger.observeTurnItem(
      dynamicToolItem(linearId, "save_issue", { title: "Create ticket" }, "completed"),
      "2026-12-16T10:00:03Z",
    );
    assert.equal(ledger.completedCount(), 1);

    const prompt = buildInternalContinuationPrompt({
      mode: "clean_session_resume",
      originalUserPrompt: "Push the branch and file a Linear issue",
      completedStepSummaries: ["tool completed: save_issue"],
      externalWrites: ledger.snapshot(),
      failureReason: "Request contains an invalid argument.",
    });
    assert.include(prompt, "Internal Runtime Recovery Signal");
    assert.include(prompt, "STRICTLY DO NOT repeat these");
    assert.include(prompt, "CRITICAL SAFETY GUARD");
    assert.include(prompt, "MUST NOT blindly replay");
  });

  it("redacts tokens, cookies, API keys, JWTs, and URL query strings", () => {
    const raw =
      'curl -H "Authorization: Bearer secret_token_123" -H "Cookie: sid=abc123; csrf=xyz" https://open.feishu.cn/hook?token=supersecret {"api_key":"sk-abcdefghijklmnop12345","jwt":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123456"}';
    const sanitized = sanitizeTextForRecovery(raw, 500);
    assert.notInclude(sanitized, "secret_token_123");
    assert.notInclude(sanitized, "sid=abc123");
    assert.notInclude(sanitized, "supersecret");
    assert.notInclude(sanitized, "sk-abcdefghijklmnop12345");
    assert.notInclude(sanitized, "signature123456");
    assert.include(sanitized, "[REDACTED]");
  });
});
