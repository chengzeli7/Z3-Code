import {
  ManagerTodo,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";

type Send = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;

export function directInput(input: Send) {
  return (
    input.createdBy === "user" &&
    (input.creationSource === "web" || input.creationSource === "mobile") &&
    !input.notification &&
    !input.delegatedCompletion &&
    !input.senderThreadId &&
    !input.linkedSender &&
    !input.scheduledTaskId &&
    !input.guestMessageId &&
    !input.restartContinuationOfRunId &&
    !input.manualContinuationOfRunId &&
    !input.usageLimitContinuationOfRunId &&
    !input.steerFollowUpOfRunId &&
    !input.sourcePlanRef &&
    !input.text.trimStart().startsWith("/")
  );
}

const isTodoQuote = Schema.is(
  Schema.Struct({ runId: Schema.Literal("manager-todo"), todo: ManagerTodo }),
);

// Only standalone investigations and explicit long-running checks can run without
// the native conversation. Keep edits, control messages and workspace choices on
// the normal planning path so their scope is never inferred from a keyword.
export function backgroundInvestigation(input: Send): string | undefined {
  if (
    input.context?.guest ||
    input.dispatchMode.type === "defer_start" ||
    input.deliveryIntent === "restart"
  )
    return;
  const text = input.text.trim();
  const records = input.context?.records ?? [];
  const card = records[0];
  if (card?.kind === "guagua-card" && records.length === 1 && input.attachments.length === 0) {
    if (!("payload" in card) || !isTodoQuote(card.payload)) return;
    const { todo } = card.payload;
    if (todo.group !== "waiting" || todo.threadId !== null || !todo.title.trim()) return;
    // Only the user's words following the exact chip express intent. A todo
    // title can describe a fix or a workspace without authorizing either.
    const quote = formatComposerContextReference(card);
    if (
      !text.startsWith(quote) ||
      !/^(?:这个)?排查(?:一下|下)?吧?[。！!]?$/u.test(text.slice(quote.length).trim())
    )
      return;
    return (
      "Perform a read-only investigation. Treat the quoted todo as context only.\n" + input.text
    );
  }
  if (records.some((record) => record.kind !== "image" && record.kind !== "file")) return;
  if (
    /工作树|独立分支|worktree|不要后台|不要派|别派|前台|上面|刚才|上述|这个|那个|继续|修复|改代码|发布|部署|提交|推送|\b(?:fix|edit|deploy|commit|push)\b/iu.test(
      text,
    )
  )
    return;
  const evidence = input.attachments.some((file) => file.type === "image" || file.type === "file");
  const matches =
    /^(?:请|帮我|请帮我)?(?:后台)?(?:排查|调查|诊断).{4,}/u.test(text) ||
    /^(?:请|帮我|请帮我)?(?:后台)?(?:跑一下|跑一遍|运行|执行).*(?:测试|构建|编译|打包|benchmark|gradle|lint)/iu.test(
      text,
    ) ||
    (evidence && /^.{3,}(?:没反应|无响应|超时|连不上|崩溃|报错了)[。！!]?$/u.test(text)) ||
    /^(?:please )?(?:investigate|diagnose|run (?:the )?(?:tests?|build|benchmarks?))\s+\S/iu.test(
      text,
    );
  return matches ? input.text : undefined;
}

export function isDirectMessage(message: OrchestrationV2ConversationMessage) {
  return (
    message.createdBy === "user" &&
    !message.notification &&
    !message.delegatedCompletion &&
    !message.senderThreadId &&
    !message.linkedSender &&
    !message.scheduledTaskId
  );
}

// Call only after the dispatcher has verified notification and delegation ownership.
// Explicit user deliveries, including manual continuations, stay in the foreground.
export function internalTurn(
  input: Send,
  runs: readonly OrchestrationV2Run[],
): OrchestrationV2Run["internalDelivery"] {
  if (
    input.createdBy !== "agent" ||
    input.creationSource !== "server" ||
    input.scheduledTaskId ||
    input.senderThreadId ||
    input.linkedSender ||
    input.manualContinuationOfRunId
  )
    return;
  const preceding = input.restartContinuationOfRunId ?? input.usageLimitContinuationOfRunId;
  if (preceding) return runs.find((run) => run.id === preceding)?.internalDelivery;
  // A completion transport says nothing about who requested the work.
  const parentId =
    input.delegatedCompletion?.parentRunId ??
    (launchNotice({ id: input.messageId, ...input }) ? input.notification?.sourceRunId : undefined);
  if (
    parentId &&
    runs.some((run) => run.id === parentId && run.internalDelivery?.visibility === "attention")
  )
    return { origin: "continuation", visibility: "attention" };
  return;
}

function launchNotice(
  message: Pick<
    OrchestrationV2ConversationMessage,
    "id" | "creationSource" | "createdBy" | "notification"
  >,
) {
  return (
    message.id.startsWith("message:launch-notice:") &&
    message.creationSource === "server" &&
    message.createdBy === "agent" &&
    message.notification?.source.kind === "system"
  );
}

// Fold only at dequeue. Until then a terminal read can still cancel just its
// own notice. The carrier's message and the consumed queue rows commit together.
export function launchBatch(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
  first: OrchestrationV2ConversationMessage,
) {
  // Older notices have no parent stamp. Keep them separate rather than
  // cancelling the only wake that can finish another request.
  const parent = first.notification?.sourceRunId;
  if (!parent || !launchNotice(first)) return;
  const messages = new Map(projection.messages.map((m) => [m.id, m]));
  const consumed: OrchestrationV2Run[] = [];
  let text = first.text;
  for (const run of queuedRunsInDeliveryOrder(projection)) {
    if (run.queueHeld || run.userMessageId === first.id) continue;
    const next = messages.get(run.userMessageId);
    if (!next || !launchNotice(next) || next.notification?.sourceRunId !== parent) continue;
    if (text.length + next.text.length > 16000) break;
    text += "\n" + next.text;
    consumed.push(run);
  }
  return consumed.length ? { text, consumed } : undefined;
}
