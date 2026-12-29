import type { AgentFeedbackMode } from "@t3tools/contracts";

import type {
  AssistantDisplayNameContext,
  ProviderAdapterRuntimePolicy,
} from "./ProviderAdapter.ts";

/** None while agent feedback is off, so users who never opt in pay no context for it. */
const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when a T3 tool or `t3` command fails or gives a wrong result, the user corrects how you use T3 Code, or a T3 capability you looked for is missing. Once per problem; also when the user asks. Only about T3 Code, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.
If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

/** Concise runtime hint so the manager assistant and its delegated children adopt renamed display names immediately. */
export function buildAssistantDisplayNameInstruction(
  context: AssistantDisplayNameContext | undefined,
): string {
  if (context === undefined) return "";
  const safeName = toSingleLine(context.name.replaceAll(/[<>"]/g, "")).trim();
  if (safeName.length === 0) return "";
  return context.role === "manager"
    ? `The user has set your assistant display name to "${safeName}". Refer to yourself as "${safeName}" in replies and status updates; underlying routing IDs remain unchanged.`
    : `The user has set the manager assistant's display name to "${safeName}". When referring to the manager assistant in replies or reports, use "${safeName}"; underlying routing IDs remain unchanged.`;
}

export const usesConciseManagerReplies = (
  context: AssistantDisplayNameContext | undefined,
): boolean => context?.role === "manager" && context.conciseReplies === true;

/** The manager's early reply uses the existing mid-turn delivery tool when available. */
function buildManagerBehaviorInstructions(
  context: AssistantDisplayNameContext | undefined,
): string {
  return usesConciseManagerReplies(context)
    ? "Slow direct user requests only: send_to_user once before tools if available and not already acknowledged; received is not started. Simple questions: answer directly. Result first, details on request. No extra summary round. This grants no memory or persona writes."
    : "";
}

/** Omit model and effort when the harness manages them dynamically. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly assistantDisplayName?: AssistantDisplayNameContext | undefined;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** Adds the folder list of a multi-folder thread. */
  readonly runtimePolicy?: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace"> | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && model !== "auto" && model !== "default" ? `, as ${modelLabel}` : "";
  const effortInfo = effort ? ` with ${effort} reasoning effort` : "";
  const assistantDisplayNameLine = buildAssistantDisplayNameInstruction(
    runtime.assistantDisplayName,
  );
  const assistantDisplayNameNote = assistantDisplayNameLine ? ` ${assistantDisplayNameLine}` : "";
  const fileLinks =
    "Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in T3 Code's files viewer.";
  const fileGuidance = usesConciseManagerReplies(runtime.assistantDisplayName)
    ? `In everyday replies and progress updates, omit file paths and source symbols by default, even when local rules request file links. Only for technical reports and deliverables: ${fileLinks}`
    : fileLinks;
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in T3 Code through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. ${fileGuidance}${assistantDisplayNameNote}</runtime_info>`;
  const feedbackLine = AGENT_FEEDBACK_INSTRUCTIONS[runtime.agentFeedback ?? "off"];
  const feedback = feedbackLine ? `\n${feedbackLine}` : "";
  const taskChecklist = [
    "When a task has multiple meaningful stages, use the native task checklist if available. Create it before starting implementation, without waiting for the user to ask. For example, a bug fix that requires diagnosis, a change, and verification should have a checklist.",
    "Skip the checklist for simple questions, small edits, or when the user asks to skip it.",
    "Write each step title as a concrete action in at most 10 characters in the conversation language. Mark the current step as in progress, and update the checklist as steps start or complete.",
  ].join(" ");
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const linking = runtime.pullRequestLinking === false ? "" : PULL_REQUEST_LINKING_INSTRUCTIONS;
  const coordinator =
    runtime.assistantDisplayName?.role === "manager" &&
    runtime.assistantDisplayName.backgroundCoordinator
      ? usesConciseManagerReplies(runtime.assistantDisplayName)
        ? "Autonomous multi-stage work: ONE local async delegate_task (general, allowFallback false). Set title to a short user-facing task name without IDs. Start task with a standalone header: @pipeline implement,verify for low-risk copy/style/mechanical work (targeted self-tests, no extra review); ordinary 0–1 independent review; high-risk independent cross-vendor review (≤2 rounds). Honor requested reviews and gates; timeout is not pass. Avoid duplicate review of same revision/purpose. Choose 2–8 stages: research, implement, review, review+fix (authorized fixes only), verify, push (authorized only), work. Include full brief, permissions and limits. Separate independent goals. Stages depend on prefix; verify@1,review@1 need only first stage, when safe despite intervening failure. Keep taskId; server advances; don't wait or relay intermediate results."
        : "For autonomous multi-stage work, start ONE local async delegate_task (general role, allowFallback false). Set title to a short user-facing task name without IDs. Start task with @pipeline implement,review+fix on its own line, then the full original brief, explicit permissions and limits. Choose 2-8 ordered stages from research, implement, review, review+fix (only if fixes authorized), verify, push (only if authorized), work. For independent goals start separate delegates. Within one goal stages depend on all prior stages unless a read-only check explicitly needs just the first N stages (e.g. implement,work,verify@1,review@1). Use this only when safe even if the intervening work fails. The server advances them in the background. Do not wait or relay intermediate results. Keep the taskId for cancellation."
      : "";
  const managerBehavior = buildManagerBehaviorInstructions(runtime.assistantDisplayName);
  const guidance = [runtimeInfo, managerBehavior, coordinator, taskChecklist, linking]
    .filter(Boolean)
    .join("\n\n");
  return [guidance + feedback, workspace].filter(Boolean).join("\n\n");
}

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}
