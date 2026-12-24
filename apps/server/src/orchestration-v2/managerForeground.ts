import type {
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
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

// Only standalone investigations and explicit long-running checks can run without
// the native conversation. Keep edits, control messages and workspace choices on
// the normal planning path so their scope is never inferred from a keyword.
export function backgroundInvestigation(input: Send) {
  if (
    input.context?.guest ||
    input.context?.records.some((record) => record.kind !== "image" && record.kind !== "file") ||
    input.dispatchMode.type === "defer_start" ||
    input.deliveryIntent === "restart"
  )
    return false;
  const text = input.text.trim();
  if (
    /工作树|独立分支|worktree|不要后台|不要派|别派|前台|上面|刚才|上述|这个|那个|继续|修复|改代码|发布|部署|提交|推送|\b(?:fix|edit|deploy|commit|push)\b/iu.test(
      text,
    )
  )
    return false;
  const evidence = input.attachments.some((file) => file.type === "image" || file.type === "file");
  return (
    /^(?:请|帮我|请帮我)?(?:后台)?(?:排查|调查|诊断).{4,}/u.test(text) ||
    /^(?:请|帮我|请帮我)?(?:后台)?(?:跑一下|跑一遍|运行|执行).*(?:测试|构建|编译|打包|benchmark|gradle|lint)/iu.test(
      text,
    ) ||
    (evidence && /^.{3,}(?:没反应|无响应|超时|连不上|崩溃|报错了)[。！!]?$/u.test(text)) ||
    /^(?:please )?(?:investigate|diagnose|run (?:the )?(?:tests?|build|benchmarks?))\s+\S/iu.test(
      text,
    )
  );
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

function launchNotice(message: OrchestrationV2ConversationMessage) {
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
  if (!launchNotice(first)) return;
  const messages = new Map(projection.messages.map((m) => [m.id, m]));
  const consumed: OrchestrationV2Run[] = [];
  let text = first.text;
  for (const run of queuedRunsInDeliveryOrder(projection)) {
    if (run.queueHeld || run.userMessageId === first.id) continue;
    const next = messages.get(run.userMessageId);
    if (!next || !launchNotice(next)) continue;
    if (text.length + next.text.length > 16000) break;
    text += "\n" + next.text;
    consumed.push(run);
  }
  return consumed.length ? { text, consumed } : undefined;
}
